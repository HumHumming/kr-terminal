// Replays past sessions through the hook to measure what it would have saved. Writes nothing outside a temp state dir.
// Usage: node replay.js [maxTranscripts=80] [--examples]
const fs = require('fs'), path = require('path'), os = require('os'), readline = require('readline');
process.env.KR_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-replay-'));
const hook = require('../src/hook.js');
const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
function* files(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) yield* files(p); else if (e.name.endsWith('.jsonl')) yield p; } }
if (!fs.existsSync(root)) { console.log('no past sessions found in ' + root); process.exit(); }
const text = (c) => typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x && x.type === 'text' ? x.text : '').join('') : '';
const max = +process.argv[2] || 80, examples = process.argv.includes('--examples');
const all = [...files(root)].map((f) => [f, fs.statSync(f).size]).sort((a, b) => b[1] - a[1]).slice(0, max);
(async () => {
  let notes = 0, before = 0, after = 0, calls = 0, changed = 0, folds = 0, ms = 0; const ex = [];
  for (const [f] of all) {
    const uses = new Map(); let last = 0; const sid = path.basename(f, '.jsonl');
    for await (const line of readline.createInterface({ input: fs.createReadStream(f, 'utf8'), crlfDelay: Infinity })) {
      if (line.includes('"compact_boundary"')) hook.sessionStart({ session_id: sid, source: 'compact' });
      if (!line.includes('tool_')) continue; let o; try { o = JSON.parse(line); } catch { continue; }
      const c = o.message && o.message.content; if (!Array.isArray(c)) continue;
      const ts = Date.parse(o.timestamp); if (!ts) continue; // a copy of an earlier record, not a call
      const took = ts - last; last = ts; // how long the call ran: since the line before it
      for (const b of c) {
        if (b.type === 'tool_use') uses.set(b.id, b);
        else if (b.type === 'tool_result' && uses.has(b.tool_use_id)) {
          const u = uses.get(b.tool_use_id);
          if (!['Bash', 'PowerShell', 'Read'].includes(u.name)) continue;
          const out = text(b.content);
          const resp = u.name === 'Read' ? { type: 'text', file: { content: out.split('\n').map((l) => l.replace(/^\s*\d+\t/, '')).join('\n') } }
            : (o.toolUseResult && typeof o.toolUseResult.stdout === 'string' ? o.toolUseResult : { stdout: out, stderr: '', interrupted: false, isImage: false });
          const t0 = process.hrtime.bigint();
          const r = hook.postToolUse({ session_id: sid, agent_id: o.agentId, tool_name: u.name, tool_input: u.input || {}, tool_response: resp, duration_ms: took }, ts);
          ms += Number(process.hrtime.bigint() - t0) / 1e6;
          if (u.name === 'Read') continue;
          calls++; const orig = (resp.stdout || '') + (resp.stderr || ''); before += orig.length;
          if (r && r.hookSpecificOutput.additionalContext) notes++;
          if (r && r.hookSpecificOutput.updatedToolOutput) { const n = r.hookSpecificOutput.updatedToolOutput; after += n.stdout.length + (n.stderr || '').length; changed++;
            const nf = (n.stdout.match(/\[kr\] \d+ lines here/g) || []).length; folds += nf;
            if (examples && nf && ex.length < 4 && Math.random() < 0.02) ex.push(`$ ${String(u.input.command).slice(0, 120)}\n${n.stdout.split('\n').slice(0, 14).join('\n')}`); }
          else after += orig.length;
        }
      }
    }
  }
  console.log(`${all.length} transcripts, ${calls} terminal calls, ${changed} trimmed, ${folds} folds, ${notes} waiting notes`);
  console.log(`output ${(before / 1e6).toFixed(1)}M -> ${(after / 1e6).toFixed(1)}M chars: saved ${(100 - 100 * after / before).toFixed(1)}% (~${((before - after) / 2e6).toFixed(1)}M tokens)`);
  console.log(`hook time: ${(ms / Math.max(1, calls)).toFixed(1)} ms per call (in-process, excl. node start)`);
  for (const e of ex) console.log('\n--- example\n' + e);
  fs.rmSync(process.env.KR_STATE, { recursive: true, force: true });
})();
