#!/usr/bin/env node
// kr terminal: the hook for Claude Code. The command runs exactly as written (permission checks see the real command);
// afterwards this trims what the agent reads back:
//   1. lines the session already saw (same lines in the same order, 8+ in a row) are folded into one note,
//   2. colours, progress redraws and repeated lines are removed,
//   3. very long output keeps its head, tail and error lines; the full text is saved for `kr show <id>`.
//   4. a subagent that waits is told once to keep its waits under 5 minutes, because its cache expires then (at most 3 notes).
// Escape hatch: a command containing KR_OFF runs untouched.
//   5. with a PreToolUse entry: a subagent's wait that would push one message past 5 minutes is not run.
// Events: PreToolUse (Bash|PowerShell: only 5), PostToolUse (Bash|PowerShell: trim; Read: only remember), SessionStart (compact/clear/resume: forget).
// Test: node hook.js --test
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const kr = require('./kr.js');

const MIN_RUN = +process.env.KR_MIN_RUN || 8, MIN_RUN_CHARS = +process.env.KR_MIN_CHARS || 300; // a folded block must be at least this big
const SQUEEZE_LINES = 300;                // above this many lines, keep head/tail/errors only
const MAX_PAIRS = 400000;                 // memory cap per session
const key = (i) => String(i.session_id || 'nosession').replace(/[^\w-]/g, '_') + (i.agent_id ? '.' + String(i.agent_id).replace(/[^\w-]/g, '_') : '');
const norm = (l) => l.replace(/^[\s>]*\d+(\t|→|: )/, '').replace(/\s+$/, '');
const ph = (a, b) => crypto.createHash('md5').update(a + '\n' + b).digest('hex').slice(0, 10);

function loadSeen(k) { try { return new Set(fs.readFileSync(path.join(kr.SESS, k + '.pairs'), 'utf8').split('\n')); } catch { return new Set(); } }
function remember(k, seen, lines) {
  const add = [];
  for (let i = 1; i < lines.length; i++) { const h = ph(lines[i - 1], lines[i]); if (!seen.has(h)) { seen.add(h); add.push(h); } }
  if (!add.length || seen.size > MAX_PAIRS) return;
  fs.mkdirSync(kr.SESS, { recursive: true });
  fs.appendFileSync(path.join(kr.SESS, k + '.pairs'), add.join('\n') + '\n');
}

// Fold runs of already-seen lines. Returns the new lines (or null when nothing was folded).
function fold(lines, seen, escape) {
  const n = lines.map(norm);
  const known = n.map((l, i) => (i > 0 && seen.has(ph(n[i - 1], l))) || (i + 1 < n.length && seen.has(ph(l, n[i + 1]))));
  const res = []; let folded = false;
  for (let i = 0; i < lines.length;) {
    if (!known[i]) { res.push(lines[i]); i++; continue; }
    let j = i; while (j < lines.length && known[j]) j++;
    const chars = n.slice(i, j).reduce((s, l) => s + l.length, 0);
    if (j - i >= MIN_RUN && chars >= MIN_RUN_CHARS) {
      const q = (l) => JSON.stringify(kr.cut(l.trim(), 70));
      res.push(`[kr] ${j - i} lines here are the same as output you already saw in this session, from ${q(n[i])} to ${q(n[j - 1])}. If they are no longer in your context, ${escape}.`);
      folded = true;
    } else res.push(...lines.slice(i, j));
    i = j;
  }
  return folded ? res : null;
}

// Commands that show file contents: never squeeze or shape-fold those, the agent asked for every line.
const READS = /(^|[;&|({\n]\s*|\bdo\s+|\bcd\s+\S+\s*(&&|;)\s*)(cat|sed|head|tail|awk|cut|nl|grep|egrep|rg|diff|jq|less|more|type|gc|Get-Content|Select-String|sls|kr|node\s+\S*kr\.js|ls|dir|find|fd|tree|du|gci|Get-ChildItem|git\s+(show|diff|log|blame|ls-files|ls-tree|status))\b/i; // files, and lists of files: every line may matter
function trim(text, seen, cmd, escape) {
  const reading = READS.test(cmd);
  const lines = kr.clean(text).split('\n');
  const folded = fold(lines, seen, escape) || lines;
  let res = kr.collapse(folded.map((l) => kr.cut(l)), { shapes: !reading });
  if (!reading && res.length > SQUEEZE_LINES) res = kr.squeeze(res.join('\n'), { head: 60, tail: 80, label: cmd, orig: text }).split('\n');
  return { text: res.join('\n'), hid: res.join('\n') !== folded.join('\n') }; // hid: something new was left out, so it does not count as seen
}

// A subagent's prompt cache lasts 5 minutes (the main session's an hour). Waits in one message can run one after another; past 5 minutes the
// whole context is written again at 1.25 times the input price instead of read at 0.05.
const LONG = 45000, LIMIT = 290000, NOTES = 3;
const WAITS = /\bsleep\s+\d|\bStart-Sleep\b|\bkr(\.js)?["']?\s+wait\b|\b(until|while)\s[^\n]*;\s*do\b/;
// Only waiting and looking, so it can be put off without harm. Every step must be on the list; anything unknown counts as real work.
const LOOKS = /^(sleep|Start-Sleep|cat|tail|head|grep|cut|ls|date|wc|echo|cd|for|do|done|break|test|tr|sort|uniq|fi|true|seq|basename|stat|sed\s+-n|kr\s+wait|node\s+\S*kr\.js\s+wait)(\s|$)|^\[|^\$?$/;
function pureWait(cmd) {
  if (!WAITS.test(cmd) || /<<|`/.test(cmd)) return false;
  const bare = cmd.replace(/'[^']*'/g, 'Q').replace(/"((?:[^"\\]|\\.)*)"/g, (m, x) => x.includes('$(') ? x : /kr\.js$/.test(x) ? 'kr.js' : 'Q').replace(/\d?>\s*\/dev\/null|2>&1/g, '').replace(/&&/g, ';');
  if (/[>&]/.test(bare)) return false; // writes a file or starts something
  return bare.split(/[;|\n()]/).every((p) => LOOKS.test(p.trim().replace(/^((do|then|else|if|while|until|!|\w+=\S*)(\s+|$))+/, '')));
}
function waitNote(k, cmd, ms, now = Date.now()) {
  if (!(ms >= 0)) return null;
  const f = path.join(kr.SESS, k + '.wait'); let s = { from: 0, to: 0, notes: 0, over: 0 }; try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* first long call */ }
  const start = now - ms;
  if (start - s.to > 1500) { if (ms < LONG) return null; s.from = start; s.over = 0; } // a gap means a model call came between, which renews the cache
  s.to = now; let note = null;
  if (now - s.from > LIMIT && !s.over) { s.over = 1; note = `[kr] The calls in this message took ${((now - s.from) / 60000).toFixed(1)} minutes, so your 5-minute cache has expired and your whole context is billed again. Keep all waits in one message under 270 s together.`; }
  else if (!s.notes && WAITS.test(cmd)) note = '[kr] You are a subagent, so your prompt cache lasts 5 minutes. Calls in one message can run one after another: keep their waits under 270 s together, then wait again in a new message. A longer pause bills your whole context again, about 20 times the price of one more call.';
  if (note && s.notes++ >= NOTES) note = null;
  fs.mkdirSync(kr.SESS, { recursive: true }); fs.writeFileSync(f, JSON.stringify(s));
  return note;
}

// How long a wait will take, in ms: the sleeps added up; a loop may run until its timeout. Claude Code cuts a subagent's command at 180 s.
function waitGuess(cmd, timeout) {
  const cap = Math.min(180000, +timeout || 120000); if (/\b(for|until|while)\s/.test(cmd) || /\bkr(\.js)?["']?\s+wait\b/.test(cmd)) return cap;
  return Math.min(cap, [...cmd.matchAll(/\b(?:sleep|Start-Sleep(?:\s+-S\w*)?)\s+(\d+)/g)].reduce((s, m) => s + m[1] * 1000, 0));
}
// An agent whose cache lasts an hour (cacheTtl: 1h in its agent file, or the setting for all of them) can wait as long as it likes.
function hourCache(input) {
  if (process.env.FORCE_PROMPT_CACHING_5M === '1') return false;
  const home = process.env.CLAUDE_CONFIG_DIR || path.join(require('os').homedir(), '.claude');
  let all = process.env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL; if (!all) try { all = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')).subagentPromptCacheTtl; } catch { /* no settings */ }
  if (all === '1h' || all === '5m') return all === '1h';
  const n = String(input.agent_type || ''); if (!/^[\w-]+$/.test(n)) return false;
  return [path.join(input.cwd || '.', '.claude'), home].some((d) => { try { return /^\s+cacheTtl:\s*["']?1h\b/m.test(fs.readFileSync(path.join(d, 'agents', n + '.md'), 'utf8').split(/^---\s*$/m)[1]); } catch { return false; } });
}
function preToolUse(input, now = Date.now()) {
  const i = input.tool_input || {}, cmd = String(i.command || ''); if (!input.agent_id || i.run_in_background || !pureWait(cmd) || hourCache(input)) return null;
  let s; try { s = JSON.parse(fs.readFileSync(path.join(kr.SESS, key(input) + '.wait'), 'utf8')); } catch { return null; }
  if (now - s.to > 1500 || now - s.from + waitGuess(cmd, i.timeout) <= 280000) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `[kr] Not run: this message has waited ${Math.round((now - s.from) / 1000)} s already, and this wait would take it past 5 minutes, when your prompt cache expires. Nothing is wrong. Send the same command again in your next message.` } };
}

function postToolUse(input, now) {
  const res = trimResult(input); let note = null;
  try { if (input.agent_id && input.tool_name !== 'Read' && !hourCache(input)) note = waitNote(key(input), String((input.tool_input && input.tool_input.command) || ''), input.duration_ms, now); } catch { /* a note is optional */ }
  if (!note) return res;
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', ...(res && res.hookSpecificOutput), additionalContext: note } };
}

function trimResult(input) {
  const r = input.tool_response, k = key(input);
  if (input.tool_name === 'Read') { // only remember what Read showed, so a later cat/sed of it folds
    const c = r && r.file && typeof r.file.content === 'string' ? r.file.content : null;
    if (c) remember(k, loadSeen(k), c.replace(/\r\n/g, '\n').split('\n').map(norm));
    return null;
  }
  if (!r || typeof r !== 'object' || typeof r.stdout !== 'string') return null;
  const cmd = String((input.tool_input && input.tool_input.command) || '');
  if (r.isImage || r.backgroundTaskId || r.persistedOutputPath || r.interrupted) return null;
  const seen = loadSeen(k);
  const orig = r.stdout + (r.stderr || '');
  const skip = /KR_OFF/.test(cmd) || /\bkr(\.js)?["']?\s+show\b/.test(cmd);
  const escape = input.tool_name === 'PowerShell' ? 'run the command again with $env:KR_OFF=1; in front' : 'run the command again with KR_OFF=1 in front';
  let result = null, shown = kr.clean(r.stdout);
  if (!skip && orig.length >= 400) {
    const o = trim(r.stdout, seen, cmd, escape), stdout = o.text;
    const stderr = r.stderr && r.stderr.length > 2000 ? trim(r.stderr, new Set(), cmd, escape).text : r.stderr || '';
    const after = stdout.length + stderr.length;
    if (after <= orig.length * 0.9 && orig.length - after >= 300) {
      kr.ledger('hook', orig.length, after, { src: 'hook', session: k, project: input.cwd });
      result = { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { ...r, stdout, stderr } } };
      if (o.hid) shown = stdout;
    }
  }
  remember(k, seen, shown.split('\n').map(norm));
  return result;
}

function sessionStart(input) {
  if (!['compact', 'clear', 'resume'].includes(input.source)) return;
  const p = String(input.session_id || '').replace(/[^\w-]/g, '_'); if (!p) return;
  try { for (const f of fs.readdirSync(kr.SESS)) if (f.startsWith(p)) fs.rmSync(path.join(kr.SESS, f), { force: true }); } catch { /* nothing stored */ }
}

if (process.argv[2] === '--test') {
  const assert = require('assert'), os = require('os');
  process.env.KR_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-test-'));
  delete require.cache[require.resolve('./kr.js')];
  const k2 = require('./kr.js'); Object.assign(kr, k2);
  const file = Array.from({ length: 60 }, (_, i) => `    int value${i} = compute(${i}, "some longer text so the line counts");`).join('\n');
  const call = (cmd, stdout, extra = {}) => postToolUse({ session_id: 's1', tool_name: 'Bash', tool_input: { command: cmd }, tool_response: { stdout, stderr: '', interrupted: false, isImage: false, ...extra }, ...extra.top });
  assert.strictEqual(call('cat a.cpp', file), null, 'first read passes untouched');
  const again = call('cat a.cpp', file);
  assert(again && /60 lines here are the same/.test(again.hookSpecificOutput.updatedToolOutput.stdout), 'second read is folded');
  assert.strictEqual(again.hookSpecificOutput.updatedToolOutput.interrupted, false, 'other fields kept');
  assert.strictEqual(call('KR_OFF=1 cat a.cpp', file), null, 'KR_OFF passes untouched');
  const edited = file.split('\n'); edited[30] = '    int changed = 1; // a new line the agent has not seen yet, long enough';
  const e = call('cat a.cpp', edited.join('\n')).hookSpecificOutput.updatedToolOutput.stdout;
  assert(/int changed = 1/.test(e) && /30 lines here/.test(e) && /29 lines here/.test(e), 'an edit shows the changed line between two folds');
  assert.strictEqual(postToolUse({ session_id: 's1', agent_id: 'sub', tool_name: 'Bash', tool_input: { command: 'cat a.cpp' }, tool_response: { stdout: file, stderr: '' } }), null, 'a subagent has its own memory');
  const noisy = Array.from({ length: 900 }, (_, i) => i === 450 ? 'Error: shader failed to compile' : `frame=${i} fps=30 q=28.0 size= ${i}kB`).join('\n');
  const sq = call('ffmpeg -i x y', noisy).hookSpecificOutput.updatedToolOutput.stdout;
  assert(sq.length < 2500 && /shader failed/.test(sq), 'long noisy output keeps the error');
  const steps = Array.from({ length: 900 }, (_, i) => `step ${String.fromCharCode(97 + i % 26).repeat(1 + i % 40)} built a part called ${(i * 7919).toString(36)}x`).join('\n');
  assert(call('./build.sh', steps, { top: { session_id: 's9' } }), 'a long build is cut');
  const names = Array.from({ length: 400 }, (_, i) => `src/some_folder/file_${i}.txt`).join('\n');
  ['ls big', 'cd big && ls -1', 'find . -name "*.txt"', 'git ls-files', 'pwd\nls big', 'for d in a b; do ls $d; done', 'Get-ChildItem -Recurse'].forEach((c, i) => assert.strictEqual(call(c, names, { top: { session_id: 'list' + i } }), null, 'a list of files stays whole: ' + c));
  assert(call('npm run build', names, { top: { session_id: 'list-b' } }), 'a build that prints as much is still cut');
  assert.strictEqual(call('sed -n 300,400p build.log', steps.split('\n').slice(299, 400).join('\n'), { top: { session_id: 's9' } }), null, 'lines it hid do not count as seen');
  assert.strictEqual(call('cat big.png', 'x'.repeat(5000), { isImage: true }), null, 'images untouched');
  assert.strictEqual(call('git status', 'short'), null, 'short output untouched');
  postToolUse({ session_id: 's2', tool_name: 'Read', tool_input: {}, tool_response: { type: 'text', file: { content: file } } });
  assert(postToolUse({ session_id: 's2', tool_name: 'Bash', tool_input: { command: 'cat -n a.cpp' }, tool_response: { stdout: file.split('\n').map((l, i) => `${i + 1}\t${l}`).join('\n'), stderr: '' } }), 'cat after Read folds');
  const T = 1e12, cached = (id) => fs.existsSync(path.join(kr.SESS, id + '.wait'));
  assert.strictEqual(waitNote('w1', 'sleep 30', 30000, T), null, 'a short wait gets no note'); assert(!cached('w1'), 'and writes nothing');
  assert(/lasts 5 minutes/.test(waitNote('w1', 'sleep 170; cat x', 170000, T)), 'the first long wait gets the note');
  assert.strictEqual(waitNote('w1', 'sleep 60', 60000, T + 100000), null, 'a wait in the next message: said once');
  assert.strictEqual(waitNote('w1', 'sleep 170', 170000, T + 270300), null, 'two in one message, 230 s: fine');
  assert(/took 5\.7 minutes/.test(waitNote('w1', 'npm test', 110000, T + 380500)), 'three in one message, past 5 minutes');
  assert.strictEqual(waitNote('w1', 'sleep 60', 60000, T + 440800), null, 'one note per overrun');
  waitNote('w4', 'sleep 170', 170000, T); waitNote('w4', 'ls', 200, T + 300); assert(/took 5\.7/.test(waitNote('w4', 'sleep 170', 170000, T + 170400)), 'a short call between two waits does not reset the clock');
  assert(/took 5\.0 minutes/.test(waitNote('w1', 'sleep 300', 300000, T + 900000)), 'a second overrun: the third and last note');
  assert.strictEqual(waitNote('w1', 'sleep 300', 300000, T + 1300000), null, 'never more than 3 notes');
  assert.strictEqual(waitNote('w2', 'npm run build', 170000, T), null, 'a long build alone gets no note');
  assert.strictEqual(waitNote('w3', 'sleep 170', undefined, T), null, 'no duration from Claude Code: no note');
  const wait = (top) => postToolUse({ session_id: 's3', tool_name: 'Bash', tool_input: { command: 'sleep 170' }, tool_response: { stdout: '', stderr: '' }, duration_ms: 170000, ...top });
  assert.strictEqual(wait({}), null, 'the main session has an hour: no note');
  const o = wait({ agent_id: 'sub' }).hookSpecificOutput; assert(o.additionalContext && !('updatedToolOutput' in o), 'a note alone leaves the output as it was');
  call('cat w.cpp', file, { top: { session_id: 's4', agent_id: 'sub' } });
  const both = call('sleep 170; cat w.cpp', file, { top: { session_id: 's4', agent_id: 'sub', duration_ms: 170000 } }).hookSpecificOutput;
  assert(both.additionalContext && /60 lines here/.test(both.updatedToolOutput.stdout), 'a note and a fold together');
  assert(cached('s3.sub'), 'kept per subagent'); sessionStart({ session_id: 's3', source: 'compact' }); assert(!cached('s3.sub'), 'forgotten on compact');
  for (const c of ['sleep 170; cat x.txt', 'cd "/c/a b"; sleep 60; tail -3 run.log', 'S=/c/x; for i in $(seq 17); do grep -q done $S/a.txt && break; sleep 10; done; cat $S/a.txt 2>/dev/null', 'until [ -s a.txt ]; do sleep 5; done', 'Start-Sleep -Seconds 90', 'kr wait a.log --for done', 'node "C:/a b/src/kr.js" wait a.log', 'cd "/c/x"; for i in $(seq 110); do [ "$(grep -c " exit " "$F")" -ge 16 ] && break; sleep 5; done; cat "$F" | cut -c1-200']) assert(pureWait(c), 'a pure wait: ' + c);
  for (const c of ['npm test; sleep 100', 'sleep 5; npm test', '(node a.js > o.txt &) ; sleep 100', 'sleep 60; echo x > a.txt', 'sleep 60; git commit -m x', 'sleep 30; kill 12', 'sed -i s/a/b/ f; sleep 90', 'node run.js & sleep 118; cat o', 'cat a.txt', 'sleep 60; X=1 ./go.sh', 'sleep 60; echo "$(rm x)"', 'sleep 60; powershell -Command x', 'sleep 9; cat > x <<E']) assert(!pureWait(c), 'does more than wait: ' + c);
  const pre = (cmd, now, top) => preToolUse({ session_id: 's5', agent_id: 'sub', tool_name: 'Bash', tool_input: { command: cmd, timeout: 178000, ...top } }, now);
  assert.strictEqual(pre('sleep 170', T), null, 'the first wait runs'); waitNote('s5.sub', 'sleep 170', 170000, T + 170000);
  assert.strictEqual(pre('sleep 90', T + 170100), null, 'a second one that still fits runs');
  assert.strictEqual(pre('sleep 170', T + 170100).hookSpecificOutput.permissionDecision, 'deny', 'one that would cross 5 minutes does not');
  assert.strictEqual(pre('sleep 170', T + 175000), null, 'in a new message it runs'); assert.strictEqual(pre('npm test; sleep 170', T + 170100), null, 'real work is never stopped');
  assert.strictEqual(pre('sleep 170', T + 170100, { run_in_background: true }), null, 'nor a background command');
  assert.strictEqual(preToolUse({ session_id: 's5', tool_name: 'Bash', tool_input: { command: 'sleep 900' } }, T + 170100), null, 'nor anything in the main session');
  const conf = path.join(process.env.KR_STATE, 'conf'), env = { ...process.env }; fs.mkdirSync(path.join(conf, 'agents'), { recursive: true }); process.env.CLAUDE_CONFIG_DIR = conf; delete process.env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL; delete process.env.FORCE_PROMPT_CACHING_5M;
  fs.writeFileSync(path.join(conf, 'agents', 'slow.md'), '---\nname: slow\nexperimental:\n  cacheTtl: 1h\n---\nWait.'); fs.writeFileSync(path.join(conf, 'agents', 'fast.md'), '---\nname: fast\n---\n  cacheTtl: 1h is only mentioned here\n---');
  waitNote('s6.sub', 'sleep 170', 170000, T + 170000);
  const as = (agent_type) => preToolUse({ session_id: 's6', agent_id: 'sub', agent_type, tool_name: 'Bash', tool_input: { command: 'sleep 170', timeout: 178000 } }, T + 170100);
  assert.strictEqual(as('slow'), null, 'an agent with an hour-long cache may wait'); assert(as('fast') && as('none') && as('../x') && as(undefined), 'any other agent is still stopped');
  fs.writeFileSync(path.join(conf, 'settings.json'), '{"subagentPromptCacheTtl":"1h"}'); assert.strictEqual(as('fast'), null, 'the setting for all agents counts too');
  for (const k of ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL', 'FORCE_PROMPT_CACHING_5M']) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  sessionStart({ session_id: 's1', source: 'compact' });
  assert.strictEqual(call('cat a.cpp', file), null, 'after a compact the memory is gone');
  fs.rmSync(process.env.KR_STATE, { recursive: true, force: true });
  console.log('ok: hook tests passed');
} else {
  let data = ''; process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(data);
      if (input.hook_event_name === 'SessionStart') sessionStart(input);
      else if (input.hook_event_name === 'PreToolUse') { const no = preToolUse(input); if (no) process.stdout.write(JSON.stringify(no)); }
      else { const res = postToolUse(input); if (res) process.stdout.write(JSON.stringify(res)); }
    } catch { /* never break a tool call */ }
  });
}
module.exports = { postToolUse, sessionStart, fold, waitNote, preToolUse };
