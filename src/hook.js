#!/usr/bin/env node
// kr terminal: the hook for Claude Code. The command runs exactly as written (permission checks see the real command);
// afterwards this trims what the agent reads back:
//   1. lines that stood together in one earlier output (5+ in a row) are folded into one note that names that command,
//   2. colours, progress redraws and repeated lines are removed, grep's repeated path is said once, tool chatter becomes a count,
//   3. very long output keeps its head, tail and error lines; the full text is saved for `kr show <id>`.
//   4. a subagent that waits is told once to keep its waits under 5 minutes, because its cache expires then (at most 3 notes).
// Escape hatch: a command containing KR_OFF runs untouched.
//   5. with a PreToolUse entry in the settings (not switched on by default): a subagent's wait that would push one message past 5 minutes is not run.
//   6. a command that failed on a path that is not there: names the file with that name, or what the folder holds.
// Events: PreToolUse (Bash|PowerShell: only 5), PostToolUseFailure (Bash|PowerShell: only 6), PostToolUse (Bash|PowerShell: trim; Read: only remember), SessionStart (compact/clear/resume: forget).
// Test: node hook.js --test
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const kr = require('./kr.js');

const MIN_RUN = +process.env.KR_MIN_RUN || 5, MIN_RUN_CHARS = +process.env.KR_MIN_CHARS || 250; // a folded block must be at least this big
const SQUEEZE_LINES = 300;                // above this many lines, keep head/tail/errors only
const MAX_LINES = 400000;                 // memory cap per session; past it the older half is forgotten
const key = (i) => String(i.session_id || 'nosession').replace(/[^\w-]/g, '_') + (i.agent_id ? '.' + String(i.agent_id).replace(/[^\w-]/g, '_') : '');

// Memory: every line the agent was shown, in order, as 8 bytes (two hashes), one file per session or agent. A record [0, n] starts a new output;
// the n records after it are its command as text. So a fold can prove that its lines stood together in ONE earlier output, and say which.
// Reading it is one plain read and one pass over numbers: a few ms at the cap.
function hash(s) {
  let a = 0x9e3779b1, b = 0x85ebca6b;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b + c, 0xcc9e2d51); b = b << 13 | b >>> 19; }
  a = Math.imul(a ^ a >>> 15, 0x2c1b3c6d) ^ b; b = Math.imul(b ^ b >>> 13, 0x297a2d39) ^ a >>> 7;
  return [a >>> 0 || 1, b >>> 0];
}
function load(k) {
  let fd; try { fd = fs.openSync(path.join(kr.SESS, k + '.lines'), 'r'); } catch { return new Uint32Array(0); }
  try { const m = new Uint32Array(fs.fstatSync(fd).size >>> 3 << 1); fs.readSync(fd, m, 0, m.byteLength, 0); m.torn = fs.fstatSync(fd).size % 8 > 0; return m; } finally { fs.closeSync(fd); }
}
// What to call an earlier output: its command without the folder change, on one line.
const label = (tool, i) => tool === 'Read' ? 'Read ' + path.basename(String(i.file_path || 'file')) : kr.cut(String(i.command || '').replace(/^\s*cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;|\n)\s*/, '').replace(/\s+/g, ' ').trim(), 60).replace(/ …\[\+\d+ chars\]$/, '…');
function remember(k, mem, lines, name) {
  const t = Buffer.from(name), n = t.length + 7 >> 3, rec = new Uint32Array((lines.length + n + 1) * 2); rec[1] = n;
  Buffer.from(rec.buffer).fill(32, 8, 8 + n * 8); t.copy(Buffer.from(rec.buffer), 8);
  numbered(lines).text.forEach((l, i) => rec.set(hash(l), 2 * (i + n + 1)));
  const f = path.join(kr.SESS, k + '.lines'); fs.mkdirSync(kr.SESS, { recursive: true });
  if (mem.length + rec.length > MAX_LINES * 2) fs.writeFileSync(f, mem.subarray(mem.length >>> 2 << 1));
  else if (mem.torn) fs.writeFileSync(f, mem); // a record was written by half: back to whole ones
  fs.appendFileSync(f, rec);
}
function nameAt(mem, p) { // the command of the output that holds record p
  while (p >= 0 && mem[p]) p -= 2; // the older half may have been cut off in the middle of an output
  return p < 0 ? '' : Buffer.from(mem.buffer, (p + 2) * 4, mem[p + 1] * 8).toString().trim();
}
// Line numbers (cat -n, kr read, grep -n) don't make a line new. Only numbers that count up from line to line are line numbers: a size or a
// count in front (du, wc) is part of the line. num: the line number, or -1.
function numbered(lines) {
  const m = lines.map((l) => l.match(/^[\s>]*(\d+)(\t|→|: |[:-])/)), v = (i) => m[i] ? +m[i][1] : NaN;
  const ok = lines.map((_, i) => !!m[i] && (v(i - 1) === v(i) - 1 || v(i + 1) === v(i) + 1));
  return { text: lines.map((l, i) => (ok[i] ? l.slice(m[i][0].length) : l).trimEnd()), num: ok.map((y, i) => y ? v(i) : -1) };
}

// Older sessions have a .pairs file: hashes of neighbouring lines. Used until their next compact.
const ph = (a, b) => crypto.createHash('md5').update(a + '\n' + b).digest('hex').slice(0, 10);
function oldPairs(k) { if (!fs.existsSync(path.join(kr.SESS, k + '.pairs'))) return null; try { return new Set(fs.readFileSync(path.join(kr.SESS, k + '.pairs'), 'utf8').split('\n')); } catch { return null; } }

// Seen before or not, these stay in sight: the same trouble again is news.
const NEVER = /REMOTE HOST IDENTIFICATION|Host key verification|Permission denied|Authentication failed|Connection (refused|reset|closed|timed out)|^CONFLICT |\[(remote )?rejected\]|^remote: .*(error|denied|fail)/i;

// Fold runs of lines that stood together in one earlier output. Returns the new lines (or null when nothing was folded).
function fold(lines, mem, k, { escape, errors }) {
  const { text, num } = numbered(lines), n = lines.length, h = text.map(hash), old = oldPairs(k);
  if (!mem.length && !old) return null;
  const at = new Map(h.map((x) => [x[0], []])), maybe = new Uint8Array(65536); for (const x of h) maybe[x[0] & 65535] = 1;
  for (let p = 0; p < mem.length; p += 2) if (maybe[mem[p] & 65535]) { const a = at.get(mem[p]); if (a) a.push(p); }
  const keep = (i) => errors && NEVER.test(lines[i]);
  const same = (p, i) => i < n && !keep(i) && p < mem.length && mem[p] === h[i][0] && mem[p + 1] === h[i][1];
  const goesOn = (i) => (num[i] < 0) === (num[i - 1] < 0) && (num[i] < 0 || num[i] === num[i - 1] + 1); // a jump in the line numbers is news
  const res = []; let folded = false, work = 0;
  for (let i = 0; i < n;) {
    let len = 0, from = -1; const a = at.get(h[i][0]);
    for (let q = a.length - 1; q >= 0 && q > a.length - 300 && work < 3e6; q--) { // the latest first; a very common line (blank, "}") is not followed everywhere, and thousands of equal lines stop the search
      const p = a[q]; if (len && !same(p + 2 * len, i + len)) continue;
      let j = 0; while (same(p + 2 * j, i + j) && (!j || goesOn(i + j))) j++; work += j;
      if (j > len) { len = j; from = p; }
    }
    if (old) { let j = 1; while (i + j < n && !keep(i) && !keep(i + j) && goesOn(i + j) && old.has(ph(text[i + j - 1], text[i + j]))) j++; if (j > 1 && j > len) { len = j; from = -1; } }
    const run = text.slice(i, i + len), chars = run.reduce((s, l) => s + l.length, 0);
    if (len < MIN_RUN || chars < MIN_RUN_CHARS) { res.push(lines[i++]); continue; }
    const where = from >= 0 && nameAt(mem, from), q = (l) => JSON.stringify(kr.cut(l.trim().replace(/\s+/g, ' '), 60)), bad = errors ? run.filter((l) => kr.IMPORTANT.test(l)) : [];
    res.push(`[kr] ${len} lines as before, identical to what you saw in ${where ? '«' + where + '»' : 'this session'}: ${q(lines[i])} to ${q(lines[i + len - 1])}.${bad.length ? ` ${bad.length} look like errors: ${bad.slice(0, 3).map(q).join(', ')}.` : ''}${folded ? '' : ` Not in your context any more? ${escape}.`}`);
    folded = true; i += len;
  }
  return folded ? res : null;
}

// grep repeats the path on every match: say it once above them. Nothing is lost.
function group(lines) {
  const res = [], file = (l) => { const m = l.match(/^((?:[A-Za-z]:)?[^:\n"'<>|*?[]{3,250}):/); return m && /[\\/]|\.[a-z]\w{0,8}$/i.test(m[1]) && !/:\/\//.test(l.slice(0, m[0].length + 2)) ? m[1] : null; };
  for (let i = 0; i < lines.length;) {
    const f = file(lines[i]); let j = i;
    if (f) { const ctx = /\.\w{1,9}$/.test(f); while (j < lines.length && lines[j].startsWith(f) && (lines[j][f.length] === ':' || ctx && /^-\d+-/.test(lines[j].slice(f.length, f.length + 9)))) j++; }
    if (j - i < 2 || (j - i) * (f.length + 1) < f.length + 40) { res.push(lines[i++]); continue; }
    res.push(`[kr] ${j - i} lines in ${f}:`, ...lines.slice(i, j).map((l) => l.slice(f.length + 1))); i = j;
  }
  return res;
}

// Lines of known tools that say nothing new one by one: 3 or more in a row become a count, and the full text is saved. [command, line, name]
const QUIET = [
  [/\bgit\b/, /^warning: (in the working copy of .*)?(LF|CRLF) will be replaced by (LF|CRLF)/, 'line-ending warnings from git'],
  [/\bgit\b/, /^(remote: )?(Enumerating|Counting|Compressing|Receiving|Writing|Resolving|Unpacking|Updating) (objects|deltas|files)\b/, 'git progress'],
  [/\b(artisan\s+test|phpunit|pest|jest|vitest|mocha|pytest|(npm|yarn|pnpm|cargo|go|composer|node)\s+(run\s+|--)?test)\b/, /^\s*(✓|✔|√|PASS\s|ok \d+ |test .* \.\.\. ok$|--- PASS)(?!.*\b(skip|todo|risky|warn|deprecat))/i, 'passed tests'],
  [/\b(artisan|phpunit|pest|composer|php)\b/, /^\s*(#\d+|at|\d+)\s.*\bvendor[\\/]/, 'stack frames inside vendor'],
  [/\bcomposer\b/, /^\s+- (Downloading|Installing|Locking|Upgrading) \S+ \(/, 'composer packages'],
];
function quiet(lines, cmd) {
  const rows = QUIET.filter((r) => r[0].test(cmd)); if (!rows.length) return null;
  const res = []; let any = false;
  for (let i = 0; i < lines.length;) {
    const row = rows.find((r) => r[1].test(lines[i])); let j = i; while (row && j < lines.length && row[1].test(lines[j])) j++;
    if (j - i < 3) { res.push(lines[i++]); continue; }
    res.push(`[kr] ${j - i} lines left out: ${row[2]}`); any = true; i = j;
  }
  return any ? res : null;
}

// Commands whose answer the agent asked for line by line: file contents, lists, queries. Never squeezed, only repeats fold.
const VERB = '(\\S*[\\/\\\\])?(cat|zcat|tac|bat|comm|paste|column|sed|head|tail|awk|cut|sort|nl|grep|zgrep|egrep|rg|diff|cmp|jq|less|more|strings|xxd|od|type|gc|Get-Content|Select-String|sls|kr|node\\s+\\S*kr\\.js|ls|dir|find|fd|fdfind|batcat|eza|ggrep|gsed|tree|du|stat|gci|Get-ChildItem|mysql|sqlite3|psql|wp|curl|printenv'
  + '|tar\\s+-?\\w*t\\w*|unzip\\s+-l|python\\d?\\s+-m\\s+json\\.tool|while\\s+(IFS=\\S*\\s+)?read|git|gh(?!\\s+run\\s+(view|watch))|(\\S*php\\S*\\s+)?(\\S*\\/)?artisan\\s+(tinker|\\S+:(list|status|show)|list|about|db)|php\\s+-r)(\\.exe)?(?=[\\s"\']|$)';
// At the start of a command, or as the first word inside quotes (ssh host "cat x", bash -c '...'); after a runner it may stand anywhere.
const READS = new RegExp('(^|[;&|({\\n"\'`]\\s*|\\b(do|then|else|sudo|time|xargs|exec|command)\\s+|<\\s*\\S+\\s+|\\bcd\\s+\\S+\\s*(&&|;)\\s*|\\w=\\S*\\s+)' + VERB, 'i');
const RUNNER = new RegExp('\\b(ssh|wsl|docker|podman|kubectl|timeout|xargs|sudo|env|nice|cmd|plink|adb)(\\.exe)?\\s([^\\n]*?\\s)?' + VERB, 'i');
const LISTS = /\brsync\b[^\n]*\s(--dry-run|--delete\S*|-\w*n\w*)(\s|$)/; // what would be copied, what was deleted
const DATA = /\b(tinker|mysql|sqlite3|psql|curl|jq|php\s+-r|artisan\s+db)\b/; // answers, often one long line: never cut
const PROGRESS = /\b(ffmpeg|npm|yarn|pnpm|vite|webpack|pip|composer|cargo|gradlew?|make|cmake|ninja|msbuild|dotnet|docker|rsync|scp|Build\.(bat|sh))\b/i; // here lines that differ only in numbers are progress; elsewhere they may be a table
function trim(text, mem, k, cmd, escape, whole) {
  const reading = READS.test(cmd) || RUNNER.test(cmd) || LISTS.test(cmd), cut = (l) => whole || DATA.test(cmd) ? l : reading ? kr.cut(l) : endOf(l);
  const raw = kr.clean(text).split('\n'), grep = /\b(grep|rg|egrep|findstr)\b/.test(cmd);
  const plain = kr.collapse((grep ? group(raw) : raw).map(cut), { shapes: !reading && PROGRESS.test(cmd) }); // what the agent would see without folding
  const few = quiet(plain, cmd), base = few || plain;
  let res = fold(base, mem, k, { escape, errors: !reading || /\b(git|gh|ssh|scp|sftp|rsync)\b/.test(cmd) }) || base, squeezed = false;
  if (!reading && res.length > SQUEEZE_LINES) { res = kr.squeeze(res.join('\n'), { head: 60, tail: 80, label: cmd, orig: text }).split('\n'); squeezed = true; }
  const open = res.some((l) => /^\[kr\] \d+ lines hidden/.test(l)); // that note names the saved text already
  if (!open && (few || squeezed || !reading && raw.some((l) => cut(l) !== l))) res.push(SAVED);
  return { text: res.join('\n'), hid: !!few || squeezed, cut: raw.some((l) => cut(l) !== l), shown: squeezed ? res : base }; // shown: what counts as seen from now on
}
// A program's long line is cut, but an error further on in it stays in sight.
function endOf(l) {
  const c = kr.cut(l), i = c === l ? -1 : l.slice(400).search(/\b(error|fatal|exception|failed|denied)\b/i); return i < 0 ? c : `${c} … ${l.slice(400 + Math.max(0, i - 40), 400 + i + 120)}`;
}
const SAVED = '[kr] Full text: kr show ';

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

// "No such file": what is there instead, so that no second command has to go and look. At most two paths; nothing when the command ran on another
// computer, or when not even the folder above the missing one is there.
const FAR = /\b(ssh|docker|podman|kubectl|wsl|adb)\b/;
const MISSED = [/Cannot find path '([^'\n]+)'/g, /(?:access|open|stat|opening) '([^'\n]+)'/g, /^(?:cat|ls|head|tail|wc|grep|sed|diff|sort|stat|nl|bash|sh|\/\S*sh)(?:: line \d+)?: (?:can't read |cd: )?([^'\n]+?): No such file or directory/gm, /^rg: ([^\n]+?): (?:IO error for operation on [^\n]*)?[^\n]*\(os error [23]\)/gm];
function hint(input) {
  const cmd = String((input.tool_input || {}).command || ''), err = String(input.error || ''), was = process.cwd(); if (input.is_interrupt || FAR.test(cmd)) return null;
  const real = (p) => process.platform === 'win32' ? p.replace(/^\/([a-z])(?=\/)/i, '$1:') : p, seen = new Set(MISSED.flatMap((re) => [...err.matchAll(re)].map((m) => real(m[1])))), notes = [];
  try {
    if (input.cwd) process.chdir(input.cwd); const cd = /^\s*(?:cd|Set-Location)\s+(?:"([^"$]+)"|'([^']+)'|([^\s"'$;&|]+))\s*(?:&&|;|\n)/.exec(cmd); if (cd) process.chdir(real(cd[1] || cd[2] || cd[3]));
    for (const p of [...seen].filter((x) => !/[*?$]/.test(x) && !fs.existsSync(x) && fs.existsSync(path.resolve(x, '../..'))).slice(0, 2)) notes.push('[kr] ' + kr.cut(kr.missing(p, { code: 'ENOENT' })));
  } catch { /* the folder itself is not there */ } finally { process.chdir(was); }
  return notes.length ? { hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: notes.join('\n') } } : null;
}
function trimResult(input) {
  if (!input.session_id) return null; // whose memory would it be?
  const r = input.tool_response, k = key(input), i = input.tool_input || {}, name = label(input.tool_name, i);
  if (input.tool_name === 'Read') { // only remember what Read showed, so a later cat/sed of it folds
    const c = r && r.file && typeof r.file.content === 'string' ? r.file.content : null;
    if (c) remember(k, load(k), c.replace(/\r\n/g, '\n').split('\n').map((l) => kr.cut(l)), name);
    return null;
  }
  if (!r || typeof r !== 'object' || typeof r.stdout !== 'string') return null;
  const cmd = String(i.command || '');
  if (r.isImage || r.backgroundTaskId || r.persistedOutputPath || r.interrupted) return null;
  const orig = r.stdout + (r.stderr || ''); if (!orig.trim()) return null;
  const mem = load(k), skip = /KR_OFF/.test(cmd) || /\bkr(\.js)?["']?\s+show\b/.test(cmd);
  const escape = input.tool_name === 'PowerShell' ? 'Run it again with $env:KR_OFF=1; in front' : 'Run it again with KR_OFF=1 in front';
  let result = null, shown = kr.clean(r.stdout).split('\n').map((l) => kr.cut(l));
  if (!skip && orig.length >= 400) {
    let o = trim(r.stdout, mem, k, cmd, escape); if (o.cut && o.text.length > r.stdout.length * 0.9) o = trim(r.stdout, mem, k, cmd, escape, true); // too little to gain from cutting long lines: leave them whole
    const stdout = o.text, done = (t, full) => t.endsWith(SAVED) ? t + kr.saveLog(full, cmd) : t;
    const stderr = r.stderr && r.stderr.length > 2000 ? trim(r.stderr, new Uint32Array(0), '', cmd, escape).text : r.stderr || '';
    const after = stdout.length + stderr.length;
    if (orig.length - after >= 300) {
      kr.ledger('hook', orig.length, after, { src: 'hook', session: k, project: input.cwd });
      result = { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { ...r, stdout: done(stdout, r.stdout), stderr: done(stderr, r.stderr) } } };
      shown = o.shown;
    } else if (!o.hid) shown = o.shown; // the same lines, repeats joined, as the next reading will have them
  }
  remember(k, mem, shown, name);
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
  assert(again && /60 lines as before/.test(again.hookSpecificOutput.updatedToolOutput.stdout), 'second read is folded');
  assert.strictEqual(again.hookSpecificOutput.updatedToolOutput.interrupted, false, 'other fields kept');
  assert.strictEqual(call('KR_OFF=1 cat a.cpp', file), null, 'KR_OFF passes untouched');
  const edited = file.split('\n'); edited[30] = '    int changed = 1; // a new line the agent has not seen yet, long enough';
  const e = call('cat a.cpp', edited.join('\n')).hookSpecificOutput.updatedToolOutput.stdout;
  assert(/int changed = 1/.test(e) && /30 lines as before/.test(e) && /29 lines as before/.test(e), 'an edit shows the changed line between two folds');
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
  // Where the lines were seen, and that a fold is one piece of one earlier output.
  const on = (sid, cmd, stdout, extra) => { const r = call(cmd, stdout, { top: { session_id: sid }, ...extra }); return r ? r.hookSpecificOutput.updatedToolOutput.stdout : null; };
  on('w', 'cd "/srv/a b" && cat a.cpp', file); assert(/60 lines as before, identical to what you saw in «cat a\.cpp»/.test(on('w', 'ssh web "cat a.cpp"', file)), 'the note names the earlier command: local and server copy are the same');
  const cutOut = file.split('\n').filter((_, i) => i !== 30).join('\n');
  assert(/30 lines as before[^\n]*\n\[kr\] 29 lines as before/.test(on('w', 'cat a.cpp', cutOut)), 'a deleted line shows: two notes, not one over the gap');
  assert.strictEqual(on('w', 'cat b.cpp', file.split('\n').reverse().join('\n')), null, 'the same lines in another order are news');
  const sizes = (x) => Array.from({ length: 20 }, (_, i) => `${(i * 37 + x) % 90 + 10}\tsrc/some/long/folder/name/part_${i}`).join('\n');
  on('du', 'du -s *', sizes(0)); assert.strictEqual(on('du', 'du -s *', sizes(5)), null, 'a changed size in front of a name is not a line number');
  const numberedFile = (from) => file.split('\n').map((l, i) => `${i + from}\t${l}`).join('\n');
  on('nr', 'cat -n a.cpp', numberedFile(1)); assert(/"8\s+int value0[^\n]* to "67\s+int value59/.test(on('nr', 'cat -n a.cpp', numberedFile(8))), 'moved lines fold, and the note gives the new line numbers');
  // A memory file from an older version.
  const fl = file.split('\n').map((l) => l.trimEnd()); fs.writeFileSync(path.join(kr.SESS, 'old.pairs'), fl.slice(1).map((l, i) => ph(fl[i], l)).join('\n') + '\n');
  assert(/60 lines as before, identical to what you saw in this session/.test(on('old', 'cat a.cpp', file)), 'an old memory file still counts');
  // The memory forgets its older half at the cap, and a torn last record does no harm.
  fs.writeFileSync(path.join(kr.SESS, 'cap.lines'), new Uint32Array(MAX_LINES * 2)); fs.appendFileSync(path.join(kr.SESS, 'cap.lines'), 'xyz');
  const two = postToolUse({ session_id: 'err', tool_name: 'Bash', tool_input: { command: './go' }, tool_response: { stdout: 'fine', stderr: 'z'.repeat(5000) } }).hookSpecificOutput.updatedToolOutput; assert(/kr show \w+$/.test(two.stderr) && two.stdout === 'fine', 'a cut stderr can be opened too');
  on('cap', 'cat a.cpp', file); assert(fs.statSync(path.join(kr.SESS, 'cap.lines')).size < MAX_LINES * 5 && /60 lines as before/.test(on('cap', 'cat a.cpp', file)), 'cap');
  // What runs on the far side of ssh, docker, bash -c decides whether it is reading.
  const php = Array.from({ length: 400 }, (_, i) => `$row[${i}] = load(${i * 7}, 'item ${i}');`).join('\n');
  ['ssh web "cat big.php"', "ssh -p 2222 me@web 'cd site && sed -n 1,400p big.php'", 'ssh web cat big.php', 'bash -c "cat big.php"', 'wsl cat big.php', 'docker exec app cat big.php', 'docker exec app sh -c "cat big.php"', 'powershell -Command "Get-Content big.php"', 'ssh web "cd site; php artisan route:list"', 'php artisan migrate:status', 'sudo cat big.php', 'X=1 cat big.php', 'timeout 9 cat big.php', 'rsync -avn a/ web:b/', 'rsync -a --delete a/ web:b/', 'git push origin main', 'gh pr diff 4', 'php artisan tinker --execute="dump(1)"']
    .forEach((c, i) => assert.strictEqual(on('far' + i, c, php), null, 'asked for, so whole: ' + c));
  assert(/398 more like this[^]*kr show \w+$/.test(on('far-b', 'ssh web "./deploy.sh"', php)), 'a far build is still cut'); assert(/lines hidden/.test(on('far-c', 'gh run view 5 --log', steps)), 'a CI log too');
  const table = Array.from({ length: 40 }, (_, i) => `part ${i} took ${i * i % 97} ms and used ${i * 31 % 89} MB`).join('\n'); assert.strictEqual(on('tab', 'node measure.js', table), null, 'rows that differ only in numbers are a table, not progress');
  // grep: the path once. Nothing is lost.
  const hits = Array.from({ length: 30 }, (_, i) => `app/Http/Controllers/${i < 20 ? 'Order' : 'Cart'}Controller.php${i % 5 ? '-' : ':'}${i + 10}${i % 5 ? '-' : ':'}        $this->step(${i});`), g = on('g', 'grep -rn -A4 step app', hits.join('\n'));
  let f = ''; const back = g.split('\n').flatMap((l) => { const m = l.match(/^\[kr\] \d+ lines in (.*):$/); if (m) { f = m[1]; return []; } return f + (/^\d+-/.test(l) ? '-' : ':') + l; }); assert.deepStrictEqual(back, hits, 'grouped matches can be put back as they were');
  for (const l of [['http://a.b/c: x', 'http://a.b/c: y'], ['[2026.01.01-10.00.00:1] a', '[2026.01.01-10.00.00:2] b'], ['10:20:30 a', '10:20:31 b'], ['src/a-1-b: x', 'src/a-2-b: y']]) assert.deepStrictEqual(group([...l, ...l]), [...l, ...l], 'not a path: ' + l[0]);
  // Laravel and git: what says nothing new one by one becomes a count; failures stay whole.
  const good = (n, t) => Array.from({ length: n }, (_, i) => `  ✓ it ${t} number ${i} the way the shop expects it        0.0${i % 9}s`), fail = ['   FAIL  Tests\\Feature\\CartTest', '  ⨯ it adds tax   0.10s', '  Failed asserting that 19 is identical to 21.', '  -21', '  +19', '  at app/Cart.php:31'];
  const test = on('t', 'php artisan test', ['   PASS  Tests\\Unit\\OrderTest', ...good(20, 'orders'), ...fail, ...good(9, 'pays'), '  Tests:  1 failed, 29 passed'].join('\n'));
  assert(/21 lines left out: passed tests/.test(test) && /9 lines left out/.test(test) && test.includes(fail.join('\n')) && /1 failed, 29 passed/.test(test), 'passed tests are counted, the failure is whole');
  const id = test.match(/Full text: kr show (\w+)$/)[1]; assert(/orders number 19/.test(fs.readFileSync(path.join(kr.STATE, 'logs', id + '.log'), 'utf8')), 'and the full text is kept');
  assert(!/left out/.test(on('t2', 'cat test.txt', [...good(20, 'orders'), ...good(20, 'orders')].join('\n')) || ''), 'reading a saved test log is reading');
  const trace = ['Illuminate\\Database\\QueryException: no such column', '#0 /srv/app/Models/Order.php(12): find()', ...Array.from({ length: 12 }, (_, i) => `#${i + 1} /srv/vendor/laravel/framework/src/Illuminate/Pipeline/Pipeline.php(${i}): handle()`), '#13 /srv/public/index.php(5): run()'], tr = on('t3', 'php artisan orders:sync', trace.join('\n'));
  assert(/12 lines left out: stack frames inside vendor/.test(tr) && tr.startsWith(trace.slice(0, 2).join('\n')) && tr.includes(trace[14]), 'vendor frames are counted, the exception and the app frames stay');
  const push = on('p', 'git add -A && git push', [...Array.from({ length: 9 }, (_, i) => `warning: in the working copy of 'src/file${i}.js', LF will be replaced by CRLF the next time Git touches it`), 'remote: error: GH006: protected branch', ' ! [rejected] main -> main (fetch first)'].join('\n'));
  assert(/9 lines left out: line-ending/.test(push) && /GH006/.test(push) && /\[rejected\]/.test(push), 'git: warnings counted, the refusal stays');
  const login = [...Array.from({ length: 12 }, (_, i) => `Welcome to the server, notice line ${'abcdefghijkl'[i]} of the long login message`), 'web: Permission denied (publickey).'].join('\n'); on('ssh', 'ssh web ./go', login);
  assert(/12 lines as before[^\n]*\nweb: Permission denied/.test(on('ssh', 'ssh web ./go', login)), 'a login message folds, a refusal never does');
  const anon = () => postToolUse({ tool_name: 'Bash', tool_input: { command: 'cat a.cpp' }, tool_response: { stdout: file, stderr: '' } }); anon(); assert.strictEqual(anon(), null, 'without a session id nothing is remembered');
  // Long lines: whole for answers, cut but saved for programs.
  assert.strictEqual(on('l', 'curl -s https://example.com/a', '{"a":"' + 'x'.repeat(3000) + '"}'), null, 'an answer on one line stays whole');
  const long = on('l', 'node build.js', 'y'.repeat(3000)); assert(/\[\+2600 chars\]\n\[kr\] Full text: kr show \w+$/.test(long), 'the end of a cut line can be opened');
  assert(/\[\+\d+ chars\][^\n]*the disk is full/.test(on('l2', './build.sh', 'z '.repeat(900) + 'Error: the disk is full, ' + 'z '.repeat(900))), 'an error far along a long line stays in sight');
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
  assert(both.additionalContext && /60 lines as before/.test(both.updatedToolOutput.stdout), 'a note and a fold together');
  assert(cached('s3.sub'), 'kept per subagent'); sessionStart({ session_id: 's3', source: 'compact' }); assert(!cached('s3.sub'), 'forgotten on compact');
  for (const c of ['sleep 170; cat x.txt', 'cd "/d/a b"; sleep 60; tail -3 run.log', 'S=/c/x; for i in $(seq 17); do grep -q done $S/a.txt && break; sleep 10; done; cat $S/a.txt 2>/dev/null', 'until [ -s a.txt ]; do sleep 5; done', 'Start-Sleep -Seconds 90', 'kr wait a.log --for done', 'node "C:/a b/src/kr.js" wait a.log', 'cd "/d/x"; for i in $(seq 110); do [ "$(grep -c " exit " "$F")" -ge 16 ] && break; sleep 5; done; cat "$F" | cut -c1-200']) assert(pureWait(c), 'a pure wait: ' + c);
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
  const D = path.join(process.env.KR_STATE, 'proj'); fs.mkdirSync(path.join(D, 'app', 'Models'), { recursive: true }); fs.writeFileSync(path.join(D, 'app', 'Models', 'Lamp.php'), 'x'); const here = process.cwd();
  const miss = (command, error, top) => { const r = hint({ cwd: D, tool_name: 'Bash', tool_input: { command }, error, ...top }); return r && r.hookSpecificOutput.additionalContext; };
  assert.match(miss('cat app/Models/lamps.php app/Models/Lamp', "Exit code 1\ncat: app/Models/lamps.php: No such file or directory\ncat: app/Models/Lamp: No such file or directory"), /no file app\/Models\/lamps\.php\. Its folder holds: Lamp\.php\n.*In that folder: Lamp\.php$/, 'a near name');
  assert.match(miss('cat app/Lamp.php', 'Exit code 1\ncat: app/Lamp.php: No such file or directory'), /Lamp\.php\. (Same name here: app\/Models\/Lamp\.php|Its folder holds: Models)/, 'the same name elsewhere, where ripgrep is there');
  assert.match(miss('cd app && ls Model', "Exit code 2\nls: cannot access 'Model': No such file or directory"), /In that folder: Models/, 'after a cd'); assert.match(miss('Get-Content x', `Exit code 1\nGet-Content: Cannot find path '${path.join(D, 'app', 'x')}' because it does not exist.`), /Its folder holds: Models/, 'PowerShell');
  assert.match(miss('sed -n 1,5p app/Model/Lamp.php', "Exit code 2\nsed: can't read app/Model/Lamp.php: No such file or directory"), /Same name here|right up to .*In it: Models/, 'a wrong folder');
  for (const [c, e, t] of [['ssh box cat a', 'Exit code 1\ncat: a: No such file or directory'], ['cat a', 'Exit code 1\ncat: a: No such file or directory', { is_interrupt: true }], ['ls *.x', "Exit code 2\nls: cannot access '*.x': No such file or directory"], ['cat /no/such/place/a', 'Exit code 1\ncat: /no/such/place/a: No such file or directory'], ['npm test', 'Exit code 1\n1 failed'], ['cat a', undefined], ['cat app/Models/Lamp.php', 'Exit code 1\ncat: app/Models/Lamp.php: No such file or directory']]) assert.strictEqual(miss(c, e, t), null, 'no hint: ' + c);
  assert.strictEqual(process.cwd(), here, 'the folder is as before');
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
      else { const res = input.hook_event_name === 'PostToolUseFailure' ? hint(input) : postToolUse(input); if (res) process.stdout.write(JSON.stringify(res)); }
    } catch { /* never break a tool call */ }
  });
}
module.exports = { postToolUse, sessionStart, fold, group, quiet, waitNote, preToolUse, hint };
