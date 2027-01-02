// Tries to break the hook and the commands with invented input, and says what it proved wrong. No network; state only in a temp folder.
//   node tools/break.js            all attacks, about half a minute. Same seed, same input, every time.
//   node tools/break.js --seed 7   other input;   --rounds 2000: more of it;   --only hook|stdin|atonce|state|quotes|slow|cli: one part
// It keeps its own account of what each session and agent was really shown, and checks every folded line against that account.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const opt = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const SEED = +opt('seed', 1), ROUNDS = +opt('rounds', 300), ONLY = opt('only', '');
const SLOW = process.env.CI ? 3 : 1; // the free test machines are slow and share their processor
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-break-')), HOOK = path.join(__dirname, '../src/hook.js'), KR = path.join(__dirname, '../src/kr.js');
process.env.KR_STATE = path.join(TMP, 'state'); process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'claude'); for (const k of ['KR_WIDTH', 'KR_MIN_RUN', 'KR_MIN_CHARS', 'KR_MAX_AFTER']) delete process.env[k];
const hook = require(HOOK), kr = require(KR);

// ---------- what is wrong so far ----------
const faults = new Map(); let checks = 0;
function fault(kind, example) { const f = faults.get(kind) || faults.set(kind, { n: 0, all: [] }).get(kind); f.n++; if (example) f.all.push(String(example).trim()); }
const check = (ok, kind, example) => { checks++; if (!ok) fault(kind, typeof example === 'function' ? example() : example); return ok; };

// ---------- invented output ----------
let seed = SEED; const rnd = () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1)), pick = (a) => a[int(0, a.length - 1)], many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const WORDS = 'lamp shelf river count total index buffer parser window garden bottle ticket order basket signal copper'.split(' '), w = () => pick(WORDS);
const code = () => pick([() => '', () => '}', () => `    ${w()}.${w()}(${int(0, 99)}, "${w()} ${w()}");`, () => `  const ${w()}${int(0, 99)} = ${w()}(${w()}, ${int(0, 9)});`, () => `// ${w()} ${w()} ${w()} ${w()}`, () => `if (${w()} > ${int(0, 9)}) {`, () => `\treturn ${w()};   `, () => `  throw new Error("${w()} failed");`])();
const KINDS = {
  log: () => many(int(20, 900), (i) => rnd() < 0.01 ? `Error: ${w()} ${w()} failed in ${w()}` : `[${i}] ${w()} ${w()} took ${int(1, 999)} ms`),
  plainlog: () => many(int(310, 700), (i) => rnd() < 0.02 ? `${w()}.c(${i}): fatal error: no ${w()}${i}` : `${w()} ${w()} ${w()} ${w()} ${w().repeat(int(1, 3))}`),
  tests: () => many(int(20, 400), (i) => rnd() < 0.3 ? `FAILED tests/${w()}_test > ${w()} case ${i}` : `PASS tests/${w()}_test > ${w()} case ${i}`),
  samefails: () => many(int(5, 60), (i) => `FAILED tests/lamp_test > it lights case ${i}`),
  diff: () => ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,40 +1,40 @@', ...many(int(20, 200), () => pick([' ', ' ', '+', '-']) + code())],
  json: () => JSON.stringify(many(int(5, 80), (i) => ({ id: i, name: w(), tags: [w(), w()] })), null, 2).split('\n'),
  oneline: () => [JSON.stringify(many(int(50, 900), (i) => ({ id: i, name: w() })))],
  longend: () => many(int(300, 500), (i) => `${w()} ${w()} `.repeat(i === 200 ? 60 : 3) + (i === 200 ? 'Error: the disk is full' : w())),
  utf16: () => many(int(20, 80), () => code().split('').join('\0') + '\0'),
  emoji: () => many(int(20, 300), () => `🚀 ${w()} ✅ ${w()} 👩‍👩‍👧 é\u0301 ${w()} \ud83d`),
  colour: () => many(int(20, 400), () => `\x1b[3${int(1, 7)}m${w()} ${w()} ${w()}\x1b[0m ${w()} \x1b]0;title\x07${w()}`),
  progress: () => many(int(3, 30), (i) => many(40, (k) => `${i}: ${k * 2}% ${'#'.repeat(k)}`).join('\r')),
  binary: () => many(int(3, 40), () => many(200, () => String.fromCharCode(int(0, 255))).join('').replace(/[\r\n]/g, '?')),
  same: () => many(int(5, 900), () => pick(['the same line comes again and again', 'the same line comes again and again', 'another one that is also long enough'])),
  blanks: () => many(int(200, 900), () => ''),
  big: () => many(int(600, 1500), () => `${code()} ${code()} ${code()}`), // mostly over 30,000 characters
  empty: () => pick([[], [''], ['', ''], ['   ']]),
  notes: () => many(int(10, 40), () => `[kr] 60 lines as before, identical to what you saw in «${w()}»: "${w()}" to "${w()}".`), // output that looks like our own
  sizes: () => many(int(10, 60), (i) => `${int(1, 9999)}\t./${WORDS[i % WORDS.length]}/some_folder_with_a_long_name_${i}`),
};
const BUILDS = ['npm run build', './build.sh', 'make all', 'php artisan test', 'ffmpeg -i a b'], READS = ['cat', 'head -n 900', 'tail -n 900', 'ssh box "cat'], AGENTS = ['', '', 'one', 'two'];

// A scenario is a list of plain steps, so that a failing one can be made smaller and run again.
function scenario() {
  const files = many(3, () => many(int(5, 160), code)), steps = [], who = () => ({ s: pick(['A', 'B']), a: pick(AGENTS) });
  for (let n = int(4, 12); n > 0; n--) {
    const r = rnd(), f = int(0, 2), L = files[f], me = who();
    if (r < 0.1) { steps.push({ do: 'forget', s: me.s, source: pick(['compact', 'clear', 'resume']) }); const old = steps.filter((x) => x.s === me.s && x.lines); if (old.length) steps.push(pick(old)); continue; } // then something from before it
    if (r < 0.25) { const k = int(0, L.length - 1); L.splice(k, int(0, 3), ...many(int(0, 3), code)); }
    if (r < 0.7) { // a file, whole or in part, in one of the ways agents read
      const a = rnd() < 0.5 ? 0 : int(0, L.length - 1), b = rnd() < 0.5 ? L.length : int(a, L.length), part = L.slice(a, b), way = int(0, 6), crlf = rnd() < 0.15 ? '\r\n' : '\n';
      const numbered = way === 1 ? part.map((l, i) => `${String(a + i + 1).padStart(6)}\t${l}`) : way === 2 ? part.map((l, i) => `${a + i + 1}:${l}`) : way === 6 ? part.map((l, i) => `src/f${f}.js:${a + i + 1}:${l}`) : part;
      steps.push({ do: way === 5 ? 'Read' : 'run', ...me, cmd: (rnd() < 0.1 ? 'KR_OFF=1 ' : '') + (way === 1 ? 'cat -n' : way === 2 ? 'grep -n ""' : way === 3 ? 'sed -n 1,900p' : way === 6 ? 'grep -rn "" src #' : pick(READS)) + ` f${f}.js`, lines: numbered, eol: crlf });
    } else { const k = pick(Object.keys(KINDS)); steps.push({ do: 'run', ...me, kind: k, cmd: (rnd() < 0.1 ? 'KR_OFF=1 ' : '') + pick(rnd() < 0.5 ? BUILDS : READS) + ' x', lines: KINDS[k](), eol: rnd() < 0.1 ? '\r\n' : '\n', err: rnd() < 0.1 ? many(int(1, 90), () => `warning: ${w()} ${w()} ${w()}`) : null, ps: rnd() < 0.1 });
      if (rnd() < 0.5) steps.push({ ...steps[steps.length - 1], ...(rnd() < 0.3 ? who() : {}) }); } // the same command again
  }
  return steps;
}

// ---------- our own account of it ----------
const ERR = /\b(error|fatal|exception|failed)\b/i, FOLD = /^\[kr\] (\d+) lines as before, .*?: ("(?:[^"\\]|\\.)*") to ("(?:[^"\\]|\\.)*")\./, LESS = /^\[kr\] (\d+) lines hidden \((\d+) look important(?:, first (\d+) shown)?\)/;
const trimmed = (l) => l.trimEnd(), bare = (l) => l.replace(/^(src\/f\d\.js:)?[\s>]*(\d+(\t|→|: |[:-]))?/, '').trim(), flat = (ls, f) => '\n' + ls.map(f).join('\n') + '\n', q = (l) => JSON.stringify(kr.cut(l.trim().replace(/\s+/g, ' '), 60));
let no = 0;
// Lays the answer beside the output. Gives the lines that were really shown, and calls bad() for a line that is gone without a note, or a note that is not true.
function beside(O, R, known, bad) {
  const shown = []; let p = 0, loose = false, group = '', inner = false, less = false;
  const same = (l, x) => l === x || (x.length > 400 && l.startsWith(x.slice(0, 400) + ' …[+')); // whole, or cut with a mark
  const is = (l, i) => i < O.length && (same(l, O[i]) || (group && O[i].startsWith(group) && same(l, O[i].slice(group.length + 1))));
  const gone = (i) => { if (i > p) { if (!loose) return bad('lines are missing and no note says so', O.slice(p, p + 3).join('\n')); shown.push('\0'); } return true; };
  for (let r = 0; r < R.length; r++) { let l = R[r], m; if (is(l, p)) { shown.push(O[p++]); continue; }
    if ((m = l.match(FOLD))) { // find the lines it speaks of: the first and the last are quoted in it
      let i = p, e = -1; const n = +m[1], starts = m[2].startsWith('"[kr]'), ends = m[3].startsWith('"[kr]'), as = (x) => [q(x), q(kr.cut(x)), q(bare(x)), group && x.startsWith(group) ? q(x.slice(group.length + 1)) : ''];
      for (; i < O.length && e < 0; i++) { if (!starts && !as(O[i]).some((x) => m[2] === x || m[2].startsWith(x.slice(0, -1) + ' [kr ×'))) { if (loose) continue; break; }
        const like = (j) => ends || as(O[j]).some((x) => m[3] === x || m[3].startsWith(x.slice(0, -1) + ' [kr ×'));
        for (const sure of [true, false]) for (let j = i; j < O.length && e < 0; j++) if (like(j) && (!sure || (O[j + 1] !== O[j] && [true, false].some((shapes) => kr.collapse(O.slice(i, j + 1), { shapes }).length === n))) && known(O.slice(i, j + 1))) { e = j; if (!sure) loose = true; } if (e >= 0) break; if (starts) break; }
      if (e < 0) return bad('hid lines this agent never saw together', l + '\n' + O.slice(p, p + 3).join('\n')); if (!gone(i)) return; shown.push(...O.slice(i, e + 1)); p = e + 1; if (ends || starts) loose = true; continue; }
    if ((m = l.match(/^\[kr\] \d+ lines in (.*):$/))) { group = m[1]; continue; }
    if ((m = l.match(/^\[kr\] … (\d+) more like this …$/))) { p += +m[1]; shown.push('\0'); continue; }
    if (/^\[kr\] \d+ lines left out: /.test(l)) { loose = true; continue; } if (LESS.test(l)) { loose = inner = less = true; continue; } if (l === '[kr] end of hidden part') { inner = false; continue; } if (/^\[kr\] Full text: kr show \w+$/.test(l) && r === R.length - 1) continue;
    if (inner) l = l.replace(/^(\d+|\?): /, ''); let n = 1; if (!is(l, p) && (m = l.match(/^(.*) {3}\[kr ×(\d+)\]$/))) { l = m[1]; n = +m[2]; }
    let i = p; while (i < O.length && !is(l, i)) i++; if (i === O.length) return less ? shown : bad('a line of the answer was never in the output', JSON.stringify(R[r].slice(0, 200))); if (!gone(i)) return; for (let k = 0; k < n && is(l, i); k++) shown.push(O[i++]); p = i;
  }
  if (!loose && O.slice(p).some((l) => l.trim())) return bad('the end of the output is missing', O.length - p + ' lines'); return shown;
}
function play(steps, report) { // runs the steps in new sessions; calls report(kind, step number, detail) for each broken promise
  const run = 'r' + no++, seen = new Map(), key = (s) => s.s + '.' + (s.a || ''), views = (k) => seen.get(k) || seen.set(k, []).get(k);
  const show = (k, ls) => { ls = ls.map((l) => kr.cut(l)); views(k).push([flat(ls, trimmed), flat(ls, bare)]); };
  steps.forEach((st, n) => {
    const id = { session_id: run + st.s, ...(st.a ? { agent_id: st.a } : {}), cwd: TMP }, k = key(st), bad = (kind, d) => { report(kind, n, d); return false; };
    if (st.do === 'forget') { hook.sessionStart({ session_id: id.session_id, source: st.source }); for (const x of [...seen.keys()]) if (x.startsWith(st.s + '.')) seen.delete(x); return; }
    const text = st.lines.join(st.eol), O = kr.clean(text).split('\n');
    if (st.do === 'Read') { checks++; if (hook.postToolUse({ ...id, tool_name: 'Read', tool_input: { file_path: 'f' }, tool_response: { type: 'text', file: { content: text } } })) bad('a Read was changed'); show(k, O); return; }
    const given = { stdout: text, stderr: st.err ? st.err.join('\n') : '', interrupted: false, isImage: false, extra: { keep: [1] } }, before = JSON.stringify(given), t0 = Date.now(); let res;
    try { res = hook.postToolUse({ ...id, tool_name: st.ps ? 'PowerShell' : 'Bash', tool_input: { command: st.cmd }, tool_response: given }); } catch (e) { bad('the hook threw', e.stack.split('\n').slice(0, 3).join(' | ')); return; }
    checks += 3; if (Date.now() - t0 > 4000 * SLOW) bad('one call took over 4 seconds', (Date.now() - t0) + ' ms');
    if (JSON.stringify(given) !== before) bad('the hook changed its own input');
    if (!res) return show(k, O);
    const o = res.hookSpecificOutput && res.hookSpecificOutput.updatedToolOutput;
    if (/KR_OFF/.test(st.cmd)) return bad('KR_OFF=1 was not left alone');
    if (!o || Object.keys(o).join() !== Object.keys(given).join() || typeof o.stdout !== 'string' || typeof o.stderr !== 'string' || o.interrupted !== false || o.extra.keep[0] !== 1) return bad('the answer has another shape', JSON.stringify(res).slice(0, 200));
    if (o.stdout.length + o.stderr.length >= text.length + given.stderr.length) bad('the answer is not shorter');
    const R = o.stdout.split('\n'), mine = (re) => R.some((l) => re.test(l)) && !st.lines.some((l) => re.test(l)), cut = mine(LESS), reading = !BUILDS.some((b) => st.cmd.startsWith(b));
    if (reading && cut) return bad('the middle of a file or list was hidden', st.cmd); if (reading && mine(/^\[kr\] … \d+ more like this/)) bad('lines of a file were joined by shape', st.cmd);
    // True when one earlier output showed these lines in this order. A build that left things out both times may leave them out of the note too, but no error.
    const known = (ls) => { const c = ls.map((l) => kr.cut(l)), a = flat(c, trimmed), b = flat(c, bare), V = views(k); if (V.some((v) => v[0].includes(a) || v[1].includes(b))) return true;
      return !reading && V.some((v) => v[0].includes('\0')) && c.every((l) => (/^PASS |\d/.test(l) && !ERR.test(l)) || V.some((v) => v[1].includes('\n' + bare(l) + '\n'))); };
    const shown = beside(O, R, known, bad); if (!shown) return;
    // error lines: each is there, or was seen before, or a note says how many there are beyond the first ones
    const over = cut && R.some((l) => (l.match(LESS) || [])[3]), all = R.join('\n'), old = views(k).map((v) => v[1]).join(''), list = new Set(shown);
    for (const l of O) { if (!ERR.test(l)) continue; checks++; if (!list.has(l) && !all.includes(l.trim().slice(0, 200)) && !old.includes(bare(l)) && !over) { bad(!ERR.test(l.slice(0, 400)) ? 'an error at the end of a long line was hidden' : mine(/more like this/) ? 'error lines that differ only in numbers were joined, the middle ones are gone' : 'an error line was hidden', l.slice(0, 160)); break; } }
    show(k, shown); if (cut) show(k, R.map((l) => l.replace(/^(\d+|\?): /, '')).flatMap((l) => { const m = l.match(/^(.*) {3}\[kr ×(\d+)\]$/); return m ? Array(+m[2]).fill(m[1]) : [l]; }));
  });
}
// Leaves out steps, then lines, as long as the same fault stays.
function smaller(steps, kind) {
  const still = (s) => { let hit = false; play(s, (k) => { if (k === kind) hit = true; }); return hit; }, end = Date.now() + 2500;
  const less = (list, test) => { for (let size = list.length >> 1; size >= 1; size >>= 1) for (let i = 0; i < list.length && Date.now() < end;) { const t = [...list.slice(0, i), ...list.slice(i + size)]; if (test(t)) list = t; else i += size; } return list; };
  steps = less(steps, still); steps.forEach((s, i) => { if (s.lines) { const put = (lines) => steps.map((x, j) => j === i ? { ...x, lines } : x); const lines = less(s.lines, (l) => still(put(l))); steps = put(lines); } }); return steps;
}
const tell = (s) => s.map((x) => x.do === 'forget' ? `${x.source} in session ${x.s}` : `${x.s}${x.a ? '/' + x.a : ''} ${x.do === 'Read' ? 'Read' : x.cmd}: ${x.lines.length} lines: ${JSON.stringify(x.lines.slice(0, 3).join('\n')).slice(0, 200)}${x.lines.length > 3 ? ' …' : ''}`).join('\n');

const PARTS = {
  hook() {
    let calls = 0; for (let i = 0; i < ROUNDS; i++) { const s = scenario(); calls += s.length; const bad = []; play(s, (k, n, d) => bad.push([k, n, d])); for (const [k, n, d] of bad) fault(k, faults.has(k) && faults.get(k).all.length > 1 ? '' : `${d || ''}\n${tell(smaller(s.slice(0, n + 1), k))}`); }
    // Numbers in front that are not line numbers are part of the line.
    const du = (add) => many(20, (i) => `${(i * 37 % 91) + add}\t./${WORDS[i % 16]}/a_folder_with_a_long_name_${i}`);
    play([{ do: 'run', s: 'A', cmd: 'du -a', lines: du(1), eol: '\n' }, { do: 'run', s: 'A', cmd: 'du -a', lines: du(500), eol: '\n' }], () => {});
    const say = (session_id, cmd, ls) => hook.postToolUse({ session_id, tool_name: 'Bash', tool_input: { command: cmd }, tool_response: { stdout: ls.join('\n'), stderr: '' } });
    say('du', 'du -a', du(1)); check(!say('du', 'du -a', du(500)), 'changed sizes were hidden as seen', 'du -a twice, the sizes differ, the names do not');
    // Without a session id nobody knows whose memory it is.
    const f = many(40, (i) => `${w()} line ${i} of a file that is long enough`), blind = () => hook.postToolUse({ tool_name: 'Bash', tool_input: { command: 'cat a' }, tool_response: { stdout: f.join('\n'), stderr: '' } });
    blind(); check(!blind(), 'calls without a session id share one memory', 'the same cat twice, no session_id in the input');
    // A link in the terminal's way of writing one (gh, composer, ls) ends with ESC \. A bell far below must not take the lines between with it.
    const link = ['\x1b]8;;http://example.test\x1b\\a link\x1b]8;;\x1b\\', ...f, 'the end\x07'], r = say('link', 'cat a', [...link, ...link]) || { hookSpecificOutput: { updatedToolOutput: { stdout: link.join('\n') } } };
    check(r.hookSpecificOutput.updatedToolOutput.stdout.includes(f[20]), 'lines between a link and a bell were hidden', 'ESC ]8;;url ESC \\ text, 40 lines, then a BEL');
    // What went wrong now must show now, also when the same thing went wrong before.
    const hints = many(6, (i) => `hint: a line of advice, number ${i}, that git prints each time`); for (const [cmd, l] of [['git push', ' ! [rejected]        main -> main (fetch first)'], ['git merge x', 'CONFLICT (content): Merge conflict in a.php'], ['git pull', 'git@host: Permission denied (publickey).'], ['ssh box "cat a"', 'ssh: connect to host box port 22: Connection refused']]) {
      const o = [...hints, l, ...hints]; say('again', cmd, o); const r2 = say('again', cmd, o); check(!r2 || r2.hookSpecificOutput.updatedToolOutput.stdout.includes(l.trim()), 'a refusal that came again was folded away', `${cmd} twice, with ${JSON.stringify(l)} in 13 lines`); }
    return `${calls} steps in ${ROUNDS} scenarios`;
  },

  stdin() { // the hook as Claude Code starts it
    const good = JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'x', tool_name: 'Bash', tool_input: { command: 'cat a' }, tool_response: { stdout: 'x\n'.repeat(900), stderr: '' } });
    const bad = ['', ' ', '{', 'null', '[]', '0', '"x"', 'true', good.slice(0, 300), good + good, '\ufeff' + good, '{"hook_event_name":"PreToolUse"}', '{"hook_event_name":"SessionStart","source":"compact"}', '{"hook_event_name":"SessionStart","source":"compact","session_id":{"a":1}}',
      '{"tool_name":"Bash","tool_response":null}', '{"tool_name":"Bash","tool_input":null,"tool_response":{"stdout":"' + 'a '.repeat(900) + '"}}', '{"tool_name":"Read","tool_response":{"file":{"content":5}}}', '{"tool_name":"Read","session_id":"../../up","tool_response":{"file":{"content":"a\\nb"}}}',
      '{"hook_event_name":"PreToolUse","agent_id":"a","session_id":"x","tool_input":{"command":["sleep 9"]}}', '{"tool_name":"Bash","session_id":"x","tool_response":{"stdout":["a"],"stderr":7}}', Buffer.from(many(3000, () => int(0, 255))), Buffer.from(good, 'utf16le')];
    for (const b of bad) quiet('stdin ' + JSON.stringify(String(b).slice(0, 70)), b);
    check(!fs.existsSync(path.join(TMP, 'up.lines')), 'a session id wrote outside the state folder', '"session_id":"../../up"');
    return `${bad.length} broken inputs`;
  },

  async atonce() { // two hooks at the same moment: each session has only its own memory, and one session's memory stays whole
    const file = (n) => many(40, (i) => `${n} ${w()} line ${i * 3} of a file that is long enough`).join('\n'), ask = (session_id, stdout) => new Promise((done) => { const c = cp.spawn(process.execPath, [HOOK], { cwd: TMP }); let o = ''; c.stdout.on('data', (d) => (o += d)); c.stderr.on('data', (d) => (o += 'NOISE ' + d)); c.on('close', () => done(o)); c.stdin.end(JSON.stringify({ hook_event_name: 'PostToolUse', session_id, tool_name: 'Bash', tool_input: { command: 'cat a' }, tool_response: { stdout, stderr: '' } })); });
    for (let i = 0; i < 8; i++) { const a = file('a' + i), b = file('b' + i); let r = await Promise.all([ask('p1', a), ask('p2', a)]); check(!r[0] && !r[1], 'a session was told it had seen what only the other one saw', r.find(Boolean)); r = await Promise.all([ask('p1', b), ask('p1', b + '\n' + a)]); check(!r.join('').includes('NOISE'), 'two hooks at once made noise', r.join('')); check(!(r[0] && r[1].includes(' 40 lines as before') && r[1].split('as before').length > 2), 'two calls at once each said the other had shown it', r.join('\n')); const c = await ask('p1', b); check(/40 lines as before/.test(c), 'two hooks at once damaged the memory', c || 'no fold'); }
    return '8 rounds, two processes at a time';
  },

  state() { // damaged memory: no noise, no false fold, and a compact still forgets
    const S = path.join(process.env.KR_STATE, 'sessions'), L = many(60, (i) => `${w()} ${w()} a line of a file, number ${i * 7} of it`), cat = (s, env) => quiet('cat in session ' + s, JSON.stringify({ hook_event_name: 'PostToolUse', session_id: s, tool_name: 'Bash', tool_input: { command: 'cat a' }, tool_response: { stdout: L.join('\n'), stderr: '' } }), env);
    fs.mkdirSync(S, { recursive: true }); const put = (n, d) => fs.writeFileSync(path.join(S, n), d), noise = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = int(0, 255); return b; };
    put('odd.lines', noise(1003)); put('huge.lines', Buffer.alloc(40e6, noise(4096))); put('zero.lines', Buffer.alloc(80000)); put('text.lines', 'not ours\n'.repeat(99)); fs.mkdirSync(path.join(S, 'dir.lines')); put('pairs.pairs', noise(5000)); put('cmds.cmds', noise(5000)); fs.mkdirSync(path.join(S, 'dir2.cmds'));
    for (const s of ['odd', 'huge', 'zero', 'text', 'dir', 'pairs', 'cmds', 'dir2']) check(!cat(s), 'damaged memory made the hook fold', `sessions/${s}.*`);
    const again = cat('odd'); check(again && /60 lines as before/.test(again), 'a damaged file stops folding for good', 'sessions/odd.lines of 1003 bytes, then the same cat twice'); // it mends itself
    for (const t of ['{', 'null', '[]', '{"from":"x"}']) { put('w.a.wait', t); quiet('wait file ' + t, JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'w', agent_id: 'a', tool_name: 'Bash', duration_ms: 170000, tool_input: { command: 'sleep 170' }, tool_response: { stdout: '', stderr: '' } })); quiet('guard with wait file ' + t, JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'w', agent_id: 'a', tool_name: 'Bash', tool_input: { command: 'sleep 170' } })); }
    cat('ro'); fs.chmodSync(path.join(S, 'ro.lines'), 0o444); cat('ro'); cat('ro'); fs.chmodSync(path.join(S, 'ro.lines'), 0o666); // may or may not fold; must be silent
    put('ro.aaa', 'x'); fs.chmodSync(path.join(S, 'ro.aaa'), 0o444); // Windows does not delete such a file
    quiet('compact with a read-only file', JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'ro', source: 'compact' })); check(!cat('ro'), 'one file that cannot be deleted stops a compact from forgetting the rest', 'sessions/<id>.aaa read-only, cat, compact, the same cat');
    const file = path.join(TMP, 'afile'); fs.writeFileSync(file, 'x'); cat('nodir', { KR_STATE: file }); cat('nodir', { KR_STATE: path.join(file, 'deep') }); const led = path.join(TMP, 'led'); fs.mkdirSync(path.join(led, 'ledger.jsonl'), { recursive: true }); cat('l', { KR_STATE: led }); check(cat('l', { KR_STATE: led }), 'a broken ledger stops the folding', 'state/ledger.jsonl is a folder');
    return 'damaged, huge, missing and read-only files';
  },

  quotes() { // commands that read, wherever they stand: 500 different lines must come back whole
    const L = many(500, (i) => `${w()} ${w()} row ${i} ${w().repeat(3)}`).join('\n'), inner = ['cat a.log', 'cd /srv/app && tail -n 500 storage/logs/laravel.log', 'sudo cat /etc/x', 'git -C app log --oneline', 'grep -rn foo app', 'ls -la public_html', 'cat a | sort'];
    const wrap = [(c) => c, (c) => `ssh box "${c}"`, (c) => `ssh -p 65002 -i ~/.ssh/k u@1.2.3.4 '${c}'`, (c) => `ssh -o BatchMode=yes box ${c}`, (c) => `bash -c '${c}'`, (c) => `bash -lc "${c}"`, (c) => `sh -c "${c}"`, (c) => `docker exec app ${c}`, (c) => `docker exec -it app sh -c '${c}'`, (c) => `docker compose exec -T app bash -lc "${c}"`, (c) => `wsl ${c}`, (c) => `wsl -d Ubuntu -- bash -c "${c}"`, (c) => `kubectl exec pod -- ${c}`, (c) => `ssh box <<'EOF'\n${c}\nEOF`, (c) => `ssh box "bash -lc '${c}'"`, (c) => `ssh box "docker exec app sh -c '${c}'"`, (c) => `OUT=$(${c}); echo "$OUT"`, (c) => `if true; then ${c}; fi`, (c) => `(${c})`, (c) => `timeout 20 ${c}`, (c) => `A="b c" ${c}`, (c) => `ssh box \\\n  "${c}"`, (c) => `vagrant ssh -c "${c}"`, (c) => `powershell -Command "${c}"`];
    const alone = ['/bin/cat a', 'command cat a', '\\cat a', 'git --no-pager show HEAD:a', 'git --no-pager -C app diff', 'git -c color.ui=never diff', 'bat -p a', 'tac a', 'find . -name "*.php" -exec cat {} \\;', 'find . -name a | xargs cat', 'cmd /c type a', 'cmd.exe /c "type a"', 'powershell -NoProfile -Command "Get-Content a"', 'pwsh -c "gc a"', 'nl -ba a', 'rg.exe foo', 'sudo -u www cat a', 'env X=1 cat a', 'nice -n 5 cat a', 'while read l; do echo "$l"; done < a', 'git stash show -p', 'git cat-file -p HEAD:a', 'php artisan route:list', 'php artisan config:show app', 'php artisan migrate:status', 'mysql -e "select * from t"', 'ssh box "mysql -N -e \'select 1\'"', 'ssh box "php artisan route:list"', 'unzip -l a.zip', 'tar tf a.tar', 'tar -tzf a.tgz', 'column -t a', 'python3 -m json.tool a', '< a cat', 'git rev-list HEAD', 'git shortlog -s', 'paste a b', 'comm a b'];
    const all = [...wrap.flatMap((f) => inner.map(f)), ...alone]; let k = 0;
    for (const c of all) { const r = hook.postToolUse({ session_id: 'q' + k++, tool_name: 'Bash', tool_input: { command: c }, tool_response: { stdout: L, stderr: '' } }); check(!r, 'a command that reads did not come back whole', c); }
    check(hook.postToolUse({ session_id: 'qb', tool_name: 'Bash', tool_input: { command: 'npm run build' }, tool_response: { stdout: L, stderr: '' } }), 'a long build is not shortened any more', 'npm run build, 500 lines');
    return `${all.length} commands`;
  },

  slow() { // output that could make the hook run forever. It has 10 s, then Claude Code drops it. Each size is one Claude Code can pass on
    const cases = { 'blank lines': '\n'.repeat(29000), 'lines of one letter': 'a\n'.repeat(15000), 'two short lines in turn': '}\n\n'.repeat(10000), 'one line of spaces': ' '.repeat(150000), 'one line of digits': '1'.repeat(150000), 'digits with dots': '1.'.repeat(75000), 'open colour codes': '\x1b]'.repeat(75000), 'colour code never closed': '\x1b[' + '1;'.repeat(75000), 'returns': '\r'.repeat(150000), 'path without an end': 'C:/' + 'a/'.repeat(75000), 'many drives': 'C:/a'.repeat(37000), 'numbered blanks': many(15000, (i) => `${i}\t`).join('\n'), 'many lines': many(4000, (i) => `${w()} ${i * 7919 % 1000} ${w()} ${w()} ${w()} ${w()}`).join('\n'), 'many errors': many(3000, () => `error ${w()} ${w()} ${w()} in ${w()}`).join('\n') };
    for (const [n, text] of Object.entries(cases)) for (const c of ['cat a', 'make']) for (const time of ['first', 'second']) { const t = Date.now(), r = cp.spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'slow' + n + c, tool_name: 'Bash', tool_input: { command: c }, tool_response: { stdout: text, stderr: '' } }), encoding: 'utf8', timeout: 9000 * SLOW }), ms = Date.now() - t, what = `${n} (${text.length} characters), ${c}, ${time} time: ${r.error ? 'stopped after ' : ''}${ms} ms`;
      check(ms < 4000 * SLOW, 'the hook takes seconds', what); }
    return `${Object.keys(cases).length} kinds`;
  },

  cli() {
    const D = path.join(TMP, 'files'); fs.mkdirSync(path.join(D, 'a folder'), { recursive: true }); const js = 'function pick(a) {\n  return a;\n}\npick(1);\n', win = process.platform === 'win32';
    const names = ['two words.js', "it's.js", 'kölner-日本.js', '🚀.js', '-dash.js', '[id].js', '(group).js', '$HOME.js', 'a&b.js', '100%.js', '#top.js', '12-40', 'x'.repeat(120) + '.js', ...(win ? [] : ['q"uote.js', 'back\\slash.js', 'star*.js', 'new\nline.js', 'col:on.js'])];
    const put = (n, t) => { try { fs.writeFileSync(path.join(D, n), t); return true; } catch { return false; } };
    const go = (args, o = {}) => { const t = Date.now(), r = cp.spawnSync(process.execPath, [KR, ...args], { cwd: D, encoding: 'utf8', timeout: 8000 * SLOW, input: o.input || '', maxBuffer: 1 << 28, ...(o.env ? { env: { ...process.env, ...o.env } } : {}) }), what = 'kr ' + args.map((a) => JSON.stringify(a.slice(0, 60))).join(' ') + (o.why ? `   (${o.why})` : ''); ran++;
      check(!r.error, 'a command never ends', `${what}: ${Date.now() - t} ms`); if (!r.error) { check(!/^\s+at .*:\d+:\d+\)?$/m.test(r.stderr), 'a command crashed', () => `${what}: ${r.stderr.slice(0, 300)}`); check(o.code === undefined || r.status === o.code, 'wrong exit code', `${what}: ${r.status}, not ${o.code}`); check(!o.has || (r.stdout + r.stderr).includes(o.has), 'a command did not say what it should', () => `${what}: no ${JSON.stringify(o.has)} in ${JSON.stringify((r.stdout + r.stderr).slice(0, 200))}`); check(!o.max || r.stdout.length <= o.max, 'an answer is far too long', () => `${what}: ${r.stdout.length} chars`); } return r; };
    for (const n of names) if (put(n, js)) { go(['read', n], { code: 0, has: 'return a' }); go(['outline', n], { code: 0, has: 'pick' }); }
    const found = go(['grep', 'return a', '.'], { code: 0 }); for (const n of ['two words.js', '[id].js', '🚀.js']) check(found.stdout.includes(n), 'kr grep loses a file name', n);
    go(['read', 'a folder'], { code: 2 }); go(['read', 'gone.js'], { code: 2 }); go(['outline', 'a folder'], { code: 2 }); go(['log', 'gone.log'], { code: 2 }); go(['log', 'a folder'], { code: 2 }); go(['at', 'gone.js', '1'], { code: 2 }); go(['show', 'nothere'], { code: 2 }); go(['show', '../../../etc/passwd'], { code: 2 }); go(['show', 'last'], {}); go(['wait', 'a folder', '--timeout', '1'], { code: 0 });
    go(['def', 'pick', 'gone_folder'], {}); go(['def', 'a(b[', '.'], {}); go(['calls', '$x->(', '.'], {}); go(['grep', '(', '.'], { has: '(' }); go(['grep', '--', '-dash', '.'], {}); go(['log', 'two words.js', '--grep', '('], { code: 2 }); go(['nonsense'], { code: 2 }); for (const c of ['read', 'def', 'calls', 'outline', 'at', 'grep', 'log', 'run', 'cache', 'wait', 'show', 'filter']) go([c], {});
    go(['read', 'two words.js', '90-95'], {}); go(['read', 'two words.js', '3-1'], {}); go(['read', 'two words.js', '0-2'], { has: 'pick' });
    go(['run', '--', 'exit 7'], { code: 7 }); go(['run', '--', 'printf', '%s', 'a "b" $c `d`'], { code: 0, has: 'a "b" $c `d`' });
    put('endless.js', 'var a="' + 'lamp '.repeat(1e6) + '";'); for (const a of [['read', 'endless.js'], ['outline', 'endless.js'], ['log', 'endless.js'], ['grep', 'lamp', 'endless.js'], ['def', 'a', 'endless.js'], ['at', 'endless.js', '1:9'], ['grep', 'lamp', 'endless.js', '--body']]) go(a, { why: 'one line of 5,000,000 characters', max: 20000 });
    put('spaces.sh', ' '.repeat(20000) + 'x\n'); put('spaces.xyz', ' '.repeat(20000) + 'x\n'); put('words.sh', 'public '.repeat(5000) + '\n'); put('words.cs', 'public '.repeat(5000) + '\n'); put('words.rb', 'lamp '.repeat(4000) + '(\n'); put('deep.js', '{'.repeat(50000)); put('deep.php', '<?php ' + '('.repeat(50000)); put('quotes.js', '"\'`'.repeat(30000)); put('slash.ts', '/'.repeat(50000) + '\n' + '<'.repeat(50000)); put('bin.js', Buffer.from(many(60000, () => int(0, 255)))); put('utf16.js', Buffer.from('\ufeff' + js, 'utf16le')); put('empty.js', ''); put('fence.md', '```\n'.repeat(20001) + '# x\n');
    for (const f of ['spaces.sh', 'spaces.xyz', 'words.sh', 'words.cs', 'words.rb', 'deep.js', 'deep.php', 'quotes.js', 'slash.ts', 'bin.js', 'utf16.js', 'empty.js', 'fence.md']) { for (const c of ['outline', 'strings']) go([c, f], { code: c === 'strings' || f === 'bin.js' ? undefined : 0 }); go(['read', f], { code: f === 'bin.js' ? undefined : 0 }); }
    const bare = { PATH: path.dirname(process.execPath), Path: path.dirname(process.execPath) }; for (const a of [['grep', 'return a', '.'], ['def', 'pick', '.'], ['calls', 'pick', '.'], ['grep', '(', '.'], ['grep', '(l+)+$', 'evil.txt'], ['grep', 'lamp', 'bin.js', 'utf16.js', 'endless.js']]) { if (a[2] === 'evil.txt') put(a[2], 'l'.repeat(40) + '!\n'); go(a, { env: bare, why: 'no ripgrep on the PATH', max: 20000 }); }
    put('evil.log', 'a'.repeat(40) + '!\n'); go(['log', 'evil.log', '--grep', '(a+)+$'], { why: '40 times a, then !' }); go(['wait', 'evil.log', '--for', '(a+)+$', '--timeout', '2'], { why: '40 times a, then !' }); go(['filter'], { input: 'a'.repeat(40) + '!\n', code: 0 });
    put('paths.log', 'error C:/' + 'a/'.repeat(50000) + '\nerror ' + 'C:/a'.repeat(20000) + '\n' + '/'.repeat(50000) + '\n'); go(['log', 'paths.log'], { code: 0 }); go(['filter'], { input: fs.readFileSync(path.join(D, 'paths.log'), 'utf8'), code: 0 }); go(['filter'], { input: '', code: 0 });
    const errs = many(200, (i) => `FAILED tests/lamp_test > it lights case ${i}`).join('\n'); const r = go(['filter'], { input: errs, code: 0 }); check(/case 100\b/.test(r.stdout) || /kr show/.test(r.stdout), 'kr filter joins failed tests that differ only in a number, and keeps no copy', '200 lines: FAILED tests/lamp_test > it lights case <n>');
    return `${ran} commands`;
  },
};
let ran = 0;
function quiet(what, input, env) { // the hook must end well, print nothing or valid JSON, and never write to stderr
  const r = cp.spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', timeout: 10000, cwd: TMP, env: { ...process.env, ...env } });
  check(!r.error && r.status === 0, 'the hook crashed or hung', `${what}: ${r.error ? r.error.code : 'exit ' + r.status} ${r.stderr.slice(0, 200)}`); check(!r.stderr, 'the hook printed noise', `${what}: ${r.stderr.slice(0, 200)}`);
  let ok = true; if (r.stdout) try { JSON.parse(r.stdout); } catch { ok = false; } check(ok, 'the hook printed something that is not JSON', what); return r.stdout;
}

(async () => {
try {
  for (const [n, f] of Object.entries(PARTS)) if (!ONLY || ONLY === n) { const t = Date.now(), before = faults.size, did = await f(); console.log(`${n.padEnd(7)} ${faults.size > before ? 'BROKEN' : 'held  '}  ${did}, ${((Date.now() - t) / 1000).toFixed(1)} s`); }
} finally { const free = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) free(p); else fs.chmodSync(p, 0o666); } }; try { free(TMP); fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* the system clears its temp folder */ } }
for (const [k, f] of faults) console.log(`\n${f.n}× ${k}\n  ${f.all.sort((a, b) => a.length - b.length).slice(0, 25).join('\n').replace(/\n/g, '\n  ')}`);
console.log(faults.size ? `\n${faults.size} kinds of fault, seed ${SEED}, ${checks} checks` : `ok: nothing broke, seed ${SEED}, ${checks} checks`);
process.exit(faults.size ? 1 : 0); // the hook, when loaded, waits for stdin
})();
