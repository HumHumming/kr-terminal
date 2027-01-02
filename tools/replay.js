// Replays past sessions through a hook: what it saves, what it costs in time, and whether every fold was honest. Prints totals only.
// Samples are fixed, so two hooks compare. All take sessions from before the hook was switched on (their output is untrimmed), sorted by size,
// at most CAP terminal calls each, in 3 shards, about a minute:
//   spread (default)  every 4th session             laravel  every session with artisan or composer      remote  every 3rd with ssh, scp, rsync, gh or git push
// Usage: node replay.js [spread|laravel|remote] [--hook <another copy>/src/hook.js] [--types] [--cap 1500]
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), readline = require('readline'), cp = require('child_process');
const opt = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const SAMPLES = { spread: [4], laravel: [1, '\\b(artisan|composer) +[a-z]'], remote: [3, '\\b(ssh|scp|rsync|sftp|lftp|gh|git push) +[^ ]'] };
const NAME = SAMPLES[process.argv[2]] ? process.argv[2] : 'spread', [STEP, WITH] = SAMPLES[NAME];
const CAP = +opt('cap', 1500), BEFORE = new Date().toISOString(), HOOK = path.resolve(opt('hook', path.join(__dirname, '../src/hook.js'))), N = 3;
const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
function* files(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) yield* files(p); else if (e.name.endsWith('.jsonl')) yield p; } }
const text = (c) => typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x && x.type === 'text' ? x.text : '').join('') : '';
function sample() {
  let all = [...files(root)];
  if (WITH) { const r = cp.spawnSync('rg', ['-l', '-j', '3', `"type":"tool_use".{0,200}"command":"([^"\\\\]|\\\\.)*${WITH}`, root], { encoding: 'utf8', maxBuffer: 1e8 }); if (r.error) throw r.error; const hit = new Set(r.stdout.split(/\r?\n/).map((f) => path.resolve(f))); all = all.filter((f) => hit.has(path.resolve(f))); }
  all = all.map((f) => { const s = fs.statSync(f); return { f, size: s.size, t: s.mtimeMs }; }).filter((x) => x.t < Date.parse(BEFORE)).sort((a, b) => b.size - a.size || (a.f < b.f ? -1 : 1));
  return all.filter((_, i) => i % STEP === STEP >> 1).map((x) => x.f);
}

// What kind of command it was, for the table. The first word that does something decides.
function type(tool, cmd) {
  const php = cmd.match(/\bartisan\s+([a-z][\w:-]*)/) || cmd.match(/\b(phpunit|pest|pint|phpstan)\b/) || cmd.match(/(?:^|[;&|]\s*)(composer\s+[a-z-]+)/) || cmd.match(/\b(vite build|npm run build)\b/) || cmd.match(/\b(laravel[\w-]*\.log)\b/);
  if (php) return 'L: ' + (/artisan/.test(php[0]) ? 'artisan ' : '') + (/artisan/.test(php[0]) && !/^(test|migrate|route|config|cache|view|optimize|tinker|make|db|queue|schedule|storage|serve|list|about|key|vendor|package|event|install|up|down)\b/.test(php[1]) ? '(own command)' : php[1]).replace(/laravel.*/, 'laravel.log');
  const net = cmd.match(/(?:^|[;&|(]\s*)(ssh|scp|sftp|rsync|lftp|curl|gh\s+\w+)\s/) || cmd.match(/(?:^|[;&|(]\s*)(git)\s+(?:-C\s+\S+\s+)?(push|pull|fetch|clone|merge|rebase)\b/);
  if (net) return 'R: ' + net.slice(1).join(' ').trim();
  if (tool === 'PowerShell') return 'PowerShell';
  const c = cmd.replace(/^\s*((cd|export|set|source)\s[^;&|\n]*(;|&&|\n)\s*|#[^\n]*\n\s*|\w+=("[^"]*"|'[^']*'|\S*)\s*[;\n]?\s*)+/, '').trim();
  const w = (c.match(/^[\w./:~"-]+/) || ['?'])[0].replace(/"/g, '').split('/').pop().replace(/\.exe$/, '');
  if (w === 'git') return 'git ' + ((c.match(/^git\s+(?:-\S+\s+(?:\S+\s+)?)*([a-z-]+)/) || [])[1] || '?');
  if (/^(for|while|until|if)$/.test(w)) return 'loop';
  if (/^(node|python\d?|py|npm|npx|deno|bun)$/.test(w)) return /<<|\s-[ec]\s/.test(c.slice(0, 200)) ? w + ' inline' : /test|check|spec/i.test(c.slice(0, 200)) ? w + ' test' : w + ' script';
  return /^[a-z][a-z-]{0,12}$/.test(w) ? w : 'other';
}

// The judge. It keeps the plain lines each agent was shown since its last compact, apart from the hook's own memory, and checks every fold:
// wrong: a hidden line was never shown. stitched: all were shown, but not in this order in one place. number: shown, but with another number in
// front of it, and that number does not count lines (a size, a count).
const PRE = /^[\s>]*(\d+)(\t|→|: |[:-])/, strip = (l) => l.replace(PRE, '').trimEnd();
function makeJudge() {
  let at = new Map(), shown = [], raw = new Set();
  return {
    forget() { at = new Map(); shown = []; raw = new Set(); },
    see(lines) { shown.push(null); for (const l of lines) { const s = strip(l); let a = at.get(s); if (!a) at.set(s, a = []); a.push(shown.length); shown.push(s); raw.add(l.trimEnd()); } },
    check(orig, res) { // both are lists of lines
      const r = { folds: 0, wrong: 0, stitched: 0, number: 0, alike: 0, quiet: 0, long: 0, hid: 0, lost: 0, cut: 0 }; let p = 0, file = null;
      const same = (a, o) => o !== undefined && (a === o || o.startsWith(a.replace(/(\s*…\[\+\d+ chars\].*|\s+\[kr ×\d+\])+$/, '')));
      for (let l of res) {
        let m;
        if (/^\[kr\] Full text: kr show/.test(l)) continue;
        if ((m = l.match(/^\[kr\] \d+ lines in (.*):$/)) && l !== orig[p]) { file = m[1]; continue; } // the path said once: put it back and compare
        if (file && orig[p] !== l && orig[p] && orig[p].startsWith(file) && same(l, orig[p].slice(file.length + 1))) l = orig[p];
        if ((m = l.match(/^\[kr\] (\d+) lines? (here are the same|as before)/))) {
          r.folds++; const run = orig.slice(p, p + +m[1]), s = run.map(strip); p += +m[1]; if (run.length < +m[1]) { r.lost = 1; break; } r.hid += run.join('\n').length;
          if (!s.every((x) => at.has(x))) { r.wrong++; continue; }
          if (!at.get(s[0]).some((q) => s.every((x, k) => shown[q + k] === x))) r.stitched++;
          const num = run.map((x) => +(x.match(PRE) || [])[1]);
          if (run.some((x, k) => num[k] >= 0 && num[k - 1] !== num[k] - 1 && num[k + 1] !== num[k] + 1 && !raw.has(x.trimEnd()))) r.number++;
        } else if ((m = l.match(/^\[kr\] … (\d+) more like this/))) { r.alike += orig.slice(p, p + +m[1]).join('\n').length; p += +m[1]; }
        else if ((m = l.match(/^\[kr\] (\d+) lines left out/))) { r.quiet += orig.slice(p, p + +m[1]).join('\n').length; p += +m[1]; }
        else if (/^\[kr\] \d+ lines hidden/.test(l)) { r.cut = 1; break; } // folds after it are not checked
        else { const k = l !== orig[p] && l.match(/\[kr ×(\d+)\]$/); if (!same(l, orig[p])) { r.lost = 1; break; } const c = l.match(/…\[\+(\d+) chars\]/); if (c && l !== orig[p]) r.long += +c[1]; p += k ? +k[1] : 1; }
      }
      if (!r.cut && p !== orig.length) r.lost = 1; // every line is accounted for, or the count above means nothing
      return r;
    },
  };
}

async function shard(si) {
  process.env.KR_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-replay-'));
  const hook = require(HOOK), kr = require(path.join(path.dirname(HOOK), 'kr.js'));
  const S = { sessions: 0, capped: 0, calls: 0, failed: 0, failedChars: 0, persisted: 0, before: 0, after: 0, trimmed: 0, notes: 0, folds: 0, wrong: 0, stitched: 0, number: 0, alike: 0, quiet: 0, long: 0, hid: 0, lost: 0, cut: 0, ms: 0, slowest: 0, types: {} };
  for (const f of JSON.parse(fs.readFileSync(0, 'utf8')).filter((_, i) => i % N === si)) {
    const uses = new Map(), judge = makeJudge(), sid = path.basename(f, '.jsonl'); let last = 0, n = 0; S.sessions++;
    const input = fs.createReadStream(f, 'utf8'), rl = readline.createInterface({ input, crlfDelay: Infinity });
    for await (const line of rl) {
      if (line.includes('"compact_boundary"')) { hook.sessionStart({ session_id: sid, source: 'compact' }); judge.forget(); }
      if (!line.includes('tool_')) continue; let o; try { o = JSON.parse(line); } catch { continue; }
      const c = o.message && o.message.content; if (!Array.isArray(c)) continue;
      const ts = Date.parse(o.timestamp); if (!ts) continue; // a copy of an earlier record, not a call
      const took = ts - last; last = ts;
      for (const b of c) {
        if (b.type === 'tool_use') { uses.set(b.id, b); continue; }
        if (b.type !== 'tool_result' || !uses.has(b.tool_use_id)) continue;
        const u = uses.get(b.tool_use_id); uses.delete(b.tool_use_id);
        if (!['Bash', 'PowerShell', 'Read'].includes(u.name)) continue;
        const out = text(b.content), cmd = String(u.input && u.input.command || ''), real = o.toolUseResult;
        const plain = u.name === 'Read' ? out.split('\n').map((l) => l.replace(/^\s*\d+(\t|→)/, '')).join('\n') : '';
        const resp = u.name === 'Read' ? { type: 'text', file: { content: plain } }
          : real && typeof real.stdout === 'string' ? real : { stdout: out, stderr: '', interrupted: false, isImage: false };
        if (b.is_error && u.name !== 'Read') { // the hook never runs after a failed command, so nothing is saved there, or remembered
          n++; S.calls++; S.failed++; S.failedChars += out.length; S.before += out.length; S.after += out.length; const t = S.types[type(u.name, cmd)] ||= { calls: 0, chars: 0, saved: 0 }; t.calls++; t.chars += out.length; judge.see(out.split('\n')); continue;
        }
        const t0 = process.hrtime.bigint();
        const r = hook.postToolUse({ session_id: sid, agent_id: o.agentId, tool_name: u.name, tool_input: u.input || {}, tool_response: resp, duration_ms: took }, ts);
        const ms = Number(process.hrtime.bigint() - t0) / 1e6; S.ms += ms; S.slowest = Math.max(S.slowest, ms);
        if (u.name === 'Read') { judge.see(plain.split('\n')); judge.see(plain.split('\n').map((l) => kr.cut(l))); continue; }
        n++; S.calls++; S.before += out.length; if (resp.persistedOutputPath || out.startsWith('<persisted-output>')) S.persisted++; const h = r && r.hookSpecificOutput, upd = h && h.updatedToolOutput; if (h && h.additionalContext) S.notes++;
        const saved = upd ? Math.max(0, out.length - upd.stdout.length - (upd.stderr || '').length) : 0; S.after += out.length - saved;
        const t = S.types[type(u.name, cmd)] ||= { calls: 0, chars: 0, saved: 0 }; t.calls++; t.chars += out.length; t.saved += saved;
        const orig = kr.clean(resp.stdout || '').split('\n');
        const joined = [orig, ...(hook.group ? [hook.group(orig)] : [])].flatMap((o) => [(l) => kr.cut(l), (l) => l].flatMap((cut) => [false, true].map((shapes) => kr.collapse(o.map(cut), { shapes })))).flatMap((o) => [o, hook.quiet && hook.quiet(o, cmd)].filter(Boolean));
        if (!upd) { if (!resp.persistedOutputPath) { judge.see(orig); joined.forEach(judge.see); } continue; }
        S.trimmed++; const res = upd.stdout.split('\n');
        // A hook may count lines before or after repeats are joined: take the reading in which every line is accounted for.
        const [v, lines] = [orig, ...joined].map((o) => [judge.check(o, res), o]).sort((a, b) => a[0].lost - b[0].lost || a[0].wrong - b[0].wrong || b[0].hid - a[0].hid)[0]; for (const k in v) S[k] += v[k];
        if (!v.cut && !v.lost) { judge.see(lines); if (!v.quiet) joined.forEach((x) => judge.see(x)); }
        judge.see(res); // as it was printed, grouped by path
      }
      if (n >= CAP) { S.capped++; break; }
    }
    rl.close(); input.destroy();
    fs.rmSync(process.env.KR_STATE, { recursive: true, force: true }); // the next session starts clean, and the disk stays small
  }
  process.stdout.write(JSON.stringify(S), () => process.exit());
}

if (opt('shard')) shard(+opt('shard')); else if (!fs.existsSync(root)) console.log('no past sessions found in ' + root);
else {
  const sum = { types: {} }, t0 = Date.now(), list = JSON.stringify(sample());
  Promise.all(Array.from({ length: N }, (_, i) => new Promise((ok) => {
    let s = ''; const p = cp.spawn(process.execPath, [__filename, ...process.argv.slice(2), '--shard', String(i)], { stdio: ['pipe', 'pipe', 'inherit'] }); p.stdin.end(list);
    p.stdout.on('data', (d) => s += d); p.on('close', () => {
      const o = JSON.parse(s); for (const k in o) if (k === 'slowest') sum[k] = Math.max(sum[k] || 0, o[k]); else if (k !== 'types') sum[k] = (sum[k] || 0) + o[k];
      for (const k in o.types) { const t = sum.types[k] ||= { calls: 0, chars: 0, saved: 0 }; for (const x in t) t[x] += o.types[k][x]; } ok(); });
  }))).then(() => {
    const M = (x) => (x / 1e6).toFixed(2) + 'M', pc = (a, b) => (100 * a / (b || 1)).toFixed(2) + '%';
    console.log(`${HOOK}\nsample ${NAME}: ${sum.sessions} sessions from before ${BEFORE} (${sum.capped} stopped at ${CAP} calls), ${sum.calls} terminal calls, ${sum.before} chars`);
    console.log(`all terminal output ${M(sum.before)} -> ${M(sum.after)} chars: saved ${pc(sum.before - sum.after, sum.before)}; ${sum.trimmed} outputs trimmed, ${sum.notes} waiting notes. Out of the hook's reach: ${sum.failed} failed commands (${pc(sum.failedChars, sum.before)} of output), ${sum.persisted} outputs Claude Code put in a file`);
    console.log(`${sum.folds} folds. Hid an unseen line: ${sum.wrong}. Hid a changed number: ${sum.number}. Stitched from several places: ${sum.stitched}. Hidden: ${M(sum.hid)} folded, ${M(sum.long)} ends of long lines, ${M(sum.alike)} "more like this", ${M(sum.quiet)} tool chatter. Not fully checked: ${sum.cut} squeezed, ${sum.lost} not aligned`);
    console.log(`hook ${(sum.ms / sum.calls).toFixed(1)} ms per call without starting Node, slowest ${sum.slowest.toFixed(0)} ms; this replay took ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    if (process.argv.includes('--types')) for (const [k, t] of Object.entries(sum.types).sort((a, b) => b[1].chars - a[1].chars).filter(([k], i) => i < 25 || /^[LR]:/.test(k))) console.log(`${k.padEnd(20)} ${String(t.calls).padStart(6)} calls ${pc(t.chars, sum.before).padStart(7)} of output, saved ${pc(t.saved, t.chars).padStart(7)} of it, ${Math.round(t.chars / t.calls)} chars each`);
  });
}
