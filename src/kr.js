#!/usr/bin/env node
// kr: terminal commands that give an AI agent the same facts in fewer tokens.
// Commands: read, def, calls, outline, strings, at, grep, log, run, filter, show, gain, audit, reset. `kr help` lists them.
// Zero dependencies (Node 18+). State lives in ../state (git-ignored).
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');

const HOME = path.resolve(__dirname, '..');
const STATE = (() => { const d = process.env.KR_STATE || path.join(HOME, 'state'); try { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); fs.accessSync(d, fs.constants.W_OK); return d; } catch { return require('./sys.js').stateDir(HOME); } })();
const LOGS = path.join(STATE, 'logs'), SESS = path.join(STATE, 'sessions');
const WIDTH = +process.env.KR_WIDTH || 400;      // longer lines are cut, with a marker
const BIG_FILE = 600;                            // a whole-file read above this many lines shows outline + head
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex').slice(0, 12);
const mkdirs = () => { for (const d of [LOGS, SESS]) fs.mkdirSync(d, { recursive: true }); };

// ---------- shared helpers ----------
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]/g;
function clean(s) {
  // Strip colours, keep only the last redraw of \r progress lines, unify newlines.
  return s.replace(ANSI, '').replace(/\r\n/g, '\n').split('\n').map((l) => l.includes('\r') ? l.split('\r').filter(Boolean).pop() || '' : l).join('\n');
}
const cut = (l, w = WIDTH) => l.length > w ? l.slice(0, w) + ` …[+${l.length - w} chars]` : l;
// Lines that differ only in numbers, times, hex, paths' digits count as "the same kind".
const shape = (l) => l.replace(/0x[0-9a-f]+/gi, '#').replace(/\d+([.:,]\d+)*/g, '#').replace(/\s+/g, ' ').trim();
const IMPORTANT = /\b(error|errors|fatal|exception|traceback|failed|failure|fail|panic|assert|cannot|could not|not found|denied|warning|warn|undefined|segfault|crash|refused|reset by peer|timed out|rejected|conflict)\b|^\s*at\s|^E\s/i;

const KEEP_DAYS = 3;
function saveLog(text, label) {
  mkdirs();
  const id = md5(text + Date.now()).slice(0, 6);
  fs.writeFileSync(path.join(LOGS, id + '.log'), (label ? `# ${label}\n` : '') + text);
  fs.writeFileSync(path.join(LOGS, 'last'), id);
  // They can hold personal data: at most the 200 newest stay, and none longer than 3 days.
  const all = fs.readdirSync(LOGS).filter((f) => f.endsWith('.log')).map((f) => [f, fs.statSync(path.join(LOGS, f)).mtimeMs]).sort((a, b) => b[1] - a[1]), old = Date.now() - KEEP_DAYS * 864e5;
  all.forEach(([f, t], i) => { if (i >= 200 || t < old) fs.rmSync(path.join(LOGS, f), { force: true }); });
  return id;
}
// One row per trimmed output. session: Claude Code's session id (+ ".agent" for a subagent, from the hook); project: the working folder.
function ledger(kind, before, after, meta = {}) {
  try {
    mkdirs();
    const row = { t: Date.now(), kind, before, after, src: meta.src || 'cli', session: meta.session || process.env.CLAUDE_CODE_SESSION_ID || undefined, project: meta.project || process.cwd() };
    fs.appendFileSync(path.join(STATE, 'ledger.jsonl'), JSON.stringify(row) + '\n');
  } catch { /* stats are optional */ }
}
function out(text, kind, before) { process.stdout.write(text.endsWith('\n') ? text : text + '\n'); ledger(kind, before, text.length); }

// Collapse a list of lines: runs of identical lines (and, for logs, same-shape lines) become one line + a count.
// shapes=false for file contents: code lines that differ only in numbers are real, different lines.
function collapse(lines, { shapes = true } = {}) {
  const res = [];
  for (let i = 0; i < lines.length;) {
    let j = i + 1;
    if (lines[i].trim().length < 20) { res.push(lines[i]); i++; continue; } // short lines: folding saves nothing
    const s = shapes && !IMPORTANT.test(lines[i]) ? shape(lines[i]) : null; // errors that differ only in a number are different errors
    while (j < lines.length && (lines[j] === lines[i] || (s && s.length > 8 && shape(lines[j]) === s))) j++;
    const n = j - i;
    if (n >= 3 && lines[j - 1] !== lines[i]) res.push(lines[i], `[kr] … ${n - 2} more like this …`, lines[j - 1]);
    else if (n >= 2 && lines[j - 1] === lines[i]) res.push(lines[i] + `   [kr ×${n}]`);
    else res.push(...lines.slice(i, j));
    i = j;
  }
  return res;
}

// Keep head, tail and every important line in between; save the full text if anything was dropped.
// orig: the untouched output. It is what gets saved, and hidden lines are numbered by their place in it.
function squeeze(text, { head = 40, tail = 60, maxImportant = 80, maxImportantChars = 6000, label = '', orig = null } = {}) {
  const lines = collapse(clean(text).split('\n').map((l) => cut(l, WIDTH + 200)));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length <= head + tail + 20) return lines.join('\n');
  const mid = lines.slice(head, lines.length - tail);
  const imp = mid.map((l, k) => [l, k + head + 1]).filter(([l]) => IMPORTANT.test(l));
  let id; try { id = saveLog(orig || text, label); } catch { return lines.join('\n'); } // a full disk: what cannot be saved is not hidden
  let number = (l, n) => n;
  if (orig) { // find each shown line in the original, in order
    const ol = clean(orig).split('\n').map(shortPath); let p = 0;
    number = (l) => { const key = l.replace(/(\s*…\[\+\d+ chars\]|\s+\[kr[^\]]*\])+$/, '').trim().slice(0, 200); for (let q = p; q < ol.length; q++) if (ol[q].includes(key)) { p = q + 1; return q + 1; } return '?'; };
  }
  const shown = []; let budget = maxImportantChars;
  for (const [l, n] of imp.slice(0, maxImportant)) { if ((budget -= l.length) < 0) break; shown.push(`${number(l, n)}: ${l}`); }
  return [...lines.slice(0, head),
    `[kr] ${mid.length} lines hidden (${imp.length} look important${imp.length > shown.length ? `, first ${shown.length} shown` : ''}). Full: kr show ${id}`,
    ...shown, imp.length ? '[kr] end of hidden part' : null,
    ...lines.slice(lines.length - tail)].filter((l) => l !== null).join('\n');
}

// ---------- commands ----------
function parseRange(arg, n) {
  if (!arg) return null;
  let m = arg.match(/^-(\d+)$/) || arg.match(/^last:(\d+)$/); if (m) return [Math.max(1, n - +m[1] + 1), n];
  m = arg.match(/^(\d+)[-:,](\d+|\$|end)?$/); if (m) return [Math.max(1, +m[1]), m[2] && /^\d+$/.test(m[2]) ? Math.min(n, +m[2]) : n];
  m = arg.match(/^(\d+)$/); if (m) return [+m[1], Math.min(n, +m[1] + 99)];
  throw new Error('range must look like 120-180, 120:, -40 (last 40) or 120 (100 lines from 120)');
}

// A file as text: UTF-16 is read as such, a picture or program is refused, and a wrong path says where the file is.
const HUGE = 200e6;
function readText(f, end = false) {
  let st; try { st = fs.statSync(f); } catch (e) { throw new Error(missing(f, e)); }
  if (st.isDirectory()) { const l = fs.readdirSync(f).slice(0, 30); throw new Error(`${f} is a folder. In it: ${l.join('  ')}${l.length === 30 ? '  …' : ''}`); }
  let b, note = ''; if (st.size > HUGE) { if (!end) throw new Error(`${f} is ${(st.size / 1e6).toFixed(0)} MB, too big to read whole: kr log ${q(f)} for a log, or sed -n 1,80p`); const fd = fs.openSync(f, 'r'); b = Buffer.alloc(HUGE); fs.readSync(fd, b, 0, HUGE, st.size - HUGE); fs.closeSync(fd); process.stderr.write(`[kr] only the last ${HUGE / 1e6} MB of ${(st.size / 1e6).toFixed(0)} MB are read: line numbers count from there\n`); }
  else b = fs.readFileSync(f);
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) return sys().decode(b);
  const top = b.subarray(0, 4000), nul = top.reduce((n, x) => n + !x, 0);
  if (nul > top.length * .3 && top.every((x, i) => i % 2 === 0 || x < 10)) return b.toString('utf16le');
  if (nul && !end) throw new Error(`${f} is a binary file (${(st.size / 1024).toFixed(0)} KB), not text. Pictures: open them with the Read tool`);
  return sys().decode(b);
}
function missing(f, e) {
  if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return `${f}: ${e.code || e.message}`;
  let d = path.dirname(path.resolve(f)); const base = path.basename(f), direct = fs.existsSync(d); while (!fs.existsSync(d)) d = path.dirname(d);
  const all = fs.readdirSync(d), stem = (x) => x.toLowerCase().replace(/\.\w+$/, ''), near = direct ? all.filter((x) => x.toLowerCase() === base.toLowerCase() || stem(x) === stem(base) || (stem(base).length > 3 && stem(x).includes(stem(base)))).slice(0, 5) : [];
  let else_ = []; if (!near.some((x) => stem(x) === stem(base)) && /\w/.test(base)) { try { else_ = listFiles(['-g', `**/${base.replace(/[[\]{}*?]/g, '?')}`], true).slice(0, 5); } catch { /* no search tool */ } }
  return `no file ${f}. ${near.length ? `In that folder: ${near.join('  ')}${else_.length ? `. Same name here: ${else_.join('  ')}` : ''}` : else_.length ? `Same name here: ${else_.join('  ')}` : direct ? `Its folder holds: ${all.slice(0, 12).join('  ')}${all.length > 12 ? '  …' : ''}` : `The path is right up to ${d.replace(/\\/g, '/')}. In it: ${all.slice(0, 12).join('  ')}${all.length > 12 ? '  …' : ''}`}`;
}
const load = (f) => { const l = readText(f).replace(/\r\n/g, '\n').split('\n'); if (l.length > 1 && l[l.length - 1] === '') l.pop(); return l; };
const RANGE = /^(-\d+|last:\d+|\d+([-:,](\d+|\$|end)?)?)$/;
function cmdRead(args) {
  // Numbered lines with long lines cut. A big file read whole gives its outline + the top first.
  // Repeats are handled by the hook (src/hook.js): lines this session already saw are folded away.
  const full = args.includes('--full'), raw = args.includes('--raw'), jobs = [];
  for (const a of args.filter((x) => x !== '--full' && x !== '--raw')) {
    if (jobs.length && RANGE.test(a) && !fs.existsSync(a)) jobs[jobs.length - 1].ranges.push(a); else jobs.push({ file: a, ranges: [] });
  }
  if (!jobs.length) throw new Error('usage: kr read <file> [120-180 | -40]... [<file> [range]...] [--full] [--raw]');
  const res = []; let before = 0;
  for (const { file, ranges } of jobs) {
    let lines; try { lines = load(file); } catch (e) { if (jobs.length === 1) throw e; res.push(`[kr] ${e.message}`); process.exitCode = 2; continue; }
    const n = lines.length; if (jobs.length > 1) res.push(`[kr] ${file} (${n} lines)`);
    const show = (a, b) => { res.push(...lines.slice(a - 1, b).map((l, k) => raw ? cut(l) : `${a + k}\t${cut(l)}`)); before += lines.slice(a - 1, b).join('\n').length; };
    if (ranges.length) { ranges.forEach((r, i) => { if (i) res.push('…'); show(...parseRange(r, n)); }); continue; }
    if (n <= BIG_FILE || full) { show(1, n); continue; }
    const ol = outline(lines, file);
    res.push(`[kr] ${file} has ${n} lines. Outline first, then lines 1-150. Read a part with: kr read ${file} 400-520 (or --full).`, ...ol.slice(0, 120));
    if (ol.length > 120) res.push(`[kr] … ${ol.length - 120} more outline entries`);
    res.push('[kr] — 1-150'); show(1, 150); before += lines.slice(150).join('\n').length;
  }
  out(res.join('\n'), 'read', before);
}

// Function/class/heading lines with their numbers, for C++, C#, Java, JS/TS, Lua, Python, PHP, GDScript, shell, Markdown.
const OUTLINE = [
  /^#{1,4}\s+\S/,                                                                         // markdown headings
  /^\s*(export\s+)?(default\s+)?(async\s+)?function\b|^\s*(export\s+)?(abstract\s+)?class\s+\w|^\s*(export\s+)?(interface|type|enum)\s+\w+/,
  /^\s*(const|let|var)\s+\w+\s*=\s*(async\s*)?(\([^)]*\)|\w+)\s*=>/,                       // arrow functions
  /^\s*(def|class|async def)\s+\w+/,                                                       // python
  /^\s*(local\s+)?function\s+[\w.:]+\s*\(|^\s*[\w.]+\s*=\s*function\s*\(/,                 // lua
  /^\s*[\w<>\[\],:*&~][\w<>\[\],:*&~ ]*\s[\w:~]+\s*\([^;]*\)\s*(const)?\s*(override)?\s*\{?\s*$/, // c-like functions
  /^\s*(UCLASS|USTRUCT|UENUM|UFUNCTION|namespace|struct|class)\b/,
  /^\s*(func|static func|signal|class_name|extends)\s+\w+/,                                 // gdscript
  /^\s*[\w-]+\s*\(\)\s*\{/,                                                                 // shell functions
];
const NOT_FN = /^\s*(if|for|while|switch|return|else|catch|do|case|using|#|\/\/|\*|\/\*)/;
// definitions inside one long line (minified-style code): name and column, so `kr at file line:col` can open one
const INNER = /(?:\bfunction\s*\*?\s*([\w$]+)|\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^)]{0,80}\)|[\w$]+)\s*=>|\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s+)?function\b|\bclass\s+([\w$]+))/g;
function outline(lines, file = '') {
  const res = [], t = treeOf(lines, file), lv = MD.test(file) && levels(lines), named = new Map(); // with a file name the lines are "12-40<tab>first line": where it starts and ends
  if (t) for (const n of t.nodes) if ((n.top || t.fam === 'js') && (n.kind === 'call' || (/^(fn|class)$/.test(n.kind) && n.name) || (n.kind === 'class' && n.body >= 0) || (n.kind === 'decl' && t.fam === 'php'))) {
    let k = n.a; while (n.name && k < n.body && !lines[k].includes(n.name)) k++; if (n.name && !lines[k].includes(n.name)) k = n.a; const [a, b] = span(t, n, lines); if (!named.has(k) || named.get(k)[1] < b) named.set(k, [a, b]); }
  lines.forEach((l, i) => {
    let hit = false; if (!l.trim()) return; if (t || lv) { const r = lv ? (lv[i] && lv[i] < 5 ? blockAt(lines, i, file) : null) : named.get(i); if (r) { res.push(`${r[0] + 1}${r[1] > r[0] ? `-${r[1] + 1}` : ''}\t${' '.repeat(Math.min(8, indent(l) >> 1))}${cut(l.trim(), 160)}`); hit = true; } }
    else if (!NOT_FN.test(l) || /^#{1,4}\s/.test(l)) for (const re of OUTLINE) if (re.test(l)) { res.push(`${i + 1}\t${cut(l.trim(), 160)}`); hit = true; break; }
    if (l.length > WIDTH) { const names = [...l.matchAll(INNER)].map((m) => `${m[1] || m[2] || m[3] || m[4]}@${m.index + 1}`).slice(hit ? 1 : 0);
      if (names.length) res.push(`${i + 1}\t  [${l.length} cols] ${cut(names.join(' '), 300)}`); }
  });
  return res;
}
function cmdOutline(args) {
  if (!args[0]) throw new Error('usage: kr outline <file>...');
  const res = [];
  for (const f of args) {
    const lines = load(f), o = outline(lines, f); res.push(`[kr] ${f}: ${lines.length} lines${o.length ? '' : '. No functions, classes or headings found: kr read or kr grep it'}`, ...o);
  }
  out(res.join('\n'), 'outline', 0);
}

// at: a long line split into statements (at ; { } outside strings and comments), the one holding the column marked.
function statements(l) {
  const out = []; let start = 0, q = '', esc = false, par = 0;
  for (let i = 0; i < l.length; i++) { const c = l[i];
    if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = ''; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '/' && l[i + 1] === '/') break;
    if (c === '(') par++; else if (c === ')') par = Math.max(0, par - 1);
    if (c === ';' && par) continue;
    if (c === ';' || c === '{' || c === '}') { if (i + 1 - start > 0) out.push([start, l.slice(start, i + 1)]); start = i + 1; } }
  if (start < l.length) out.push([start, l.slice(start)]);
  return out.filter(([, t]) => t.trim());
}
function cmdAt(args) {
  const [f, where] = args, m = /^(\d+)(?::(\d+))?$/.exec(where || ''), around = +(args[args.indexOf('--around') + 1]) || 3;
  if (!f || !m) throw new Error('usage: kr at <file> <line>[:col] [--around 3]   (col from kr outline or an error message)');
  const lines = load(f), n = +m[1], l = lines[n - 1];
  if (l === undefined) throw new Error(`${f} has ${lines.length} lines`);
  const st = statements(l), col = m[2] ? +m[2] - 1 : 0, k = Math.max(0, st.findIndex(([a, t]) => col >= a && col < a + t.length));
  const res = [`[kr] ${f}:${n}, ${l.length} cols, ${st.length} statements${m[2] ? `; column ${m[2]} is in statement ${k + 1}` : ''}`];
  for (let j = Math.max(0, k - around); j <= Math.min(st.length - 1, k + around); j++) res.push(`${j === k && m[2] ? '>' : ' '} col ${st[j][0] + 1}\t${cut(st[j][1].trim(), 300)}`);
  out(res.join('\n'), 'at', l.length);
}

// The function (or class, route, test, markdown section) around a line, as [first, last, sure]. sure is false when the brackets do not add up: the end is a guess.
// blocks.js knows the brackets, strings and comments of most languages; for the others (shell, Ruby) the indentation decides.
const MD = /\.(md|markdown)$/i, indent = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
const JS_METHOD = /^\s*(?:(?:async|static|get|set)\s+)*[\w$#]+\s*\([^;]*\)\s*\{\s*$/;
const isHeader = (l) => !NOT_FN.test(l) && (OUTLINE.slice(1).some((re) => re.test(l)) || JS_METHOD.test(l) || /[\w.$]+\s*[=:]\s*(async\s*)?(function\b|(\([^)]*\)|[\w$]+)\s*=>\s*[{(]\s*$)/.test(l));
const TREES = new WeakMap(), blocks = () => require('./blocks.js'), sys = () => require('./sys.js'); // loaded only when asked: the hook requires this file on every call
function treeOf(lines, file) {
  if (!TREES.has(lines)) { const text = blocks().family(file) ? lines.join('\n') : ''; TREES.set(lines, text && text.length < 3e6 ? blocks().read(text, file) : null); }
  return TREES.get(lines);
}
// Heading level of each markdown line, 0 for text and for everything in a code fence.
function levels(lines) {
  let fence = ''; return lines.map((l) => { const f = /^\s*(`{3,}|~{3,})/.exec(l);
    if (f) { if (!fence) fence = f[1]; else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = ''; return 0; }
    return fence ? 0 : (l.match(/^(#{1,6})\s/) || ['', ''])[1].length; });
}
function byIndent(lines, a) {
  const base = indent(lines[a]); let b = a;
  for (let k = a + 1; k < lines.length; k++) { const l = lines[k], t = l.trim(); if (!t) continue;
    if (indent(l) > base || /^#\s*(if|ifdef|ifndef|else|elif|endif|pragma|define|region|endregion)\b/.test(t) || /^(public|private|protected)\s*:/.test(t)) { b = k; continue; }
    if (/^[{)\]]/.test(t)) { b = k; continue; }
    if (/^(\}|end\b)/.test(t)) b = k; break; }
  return b;
}
function span(tree, n, lines) {
  if (n.open) return [n.a, Math.max(n.body, byIndent(lines, Math.max(n.a, n.body))), false];
  return [n.a, n.e, !tree.bad || n.e === n.a || indent(lines[n.e]) === indent(lines[n.a])];
}
function blockAt(lines, i, file = '') {
  const round = [Math.max(0, i - 4), Math.min(lines.length - 1, i + 6), true];
  if (MD.test(file)) { const lv = levels(lines); let a = i; while (a > 0 && !lv[a]) a--; const L = lv[a] || 9; let b = a + 1; while (b < lines.length && !(lv[b] && lv[b] <= L)) b++; return [a, b - 1, true]; }
  const t = treeOf(lines, file); if (t) { const n = blocks().around(t, i); return n ? span(t, n, lines) : round; }
  let a = -1; if (isHeader(lines[i])) a = i;
  else for (let k = i, min = lines[i].trim() ? indent(lines[i]) : 999; k >= 0 && min > 0; k--) { if (!lines[k].trim()) continue; const d = indent(lines[k]); if (d < min) { min = d; if (isHeader(lines[k])) { a = k; break; } } }
  if (a < 0) return round;
  const b = byIndent(lines, a), body = lines.slice(a, b + 1).join('\n'); return [a, b, body.split('{').length === body.split('}').length];
}
const BLOCK = 90; // a longer block shows its first line and the part round the match
const near = (l, col) => l.length <= WIDTH ? l : `${col > 60 ? `…[${col - 60}] ` : ''}${l.slice(Math.max(0, col - 60), col + 540)}${l.length > col + 540 ? ` …[+${l.length - col - 540} chars]` : ''}`;
const q = (f) => /[^\w@%+=:,.\/\\~-]/.test(f) ? `"${f}"` : f;
// A route or test stands inside groups: their first lines hold the prefix, middleware or describe that applies to it.
function above(t, n) { const r = []; if (n && n.kind === 'call') for (let p = n.parent; p; p = p.parent) if (p.a < n.a && p.top) r.unshift(p.a); return r; }
// hits: [{file, n (1-based), col, node}] -> printed blocks; returns the hits that did not fit
function printBlocks(res, hits, { blocks: most = 6, total = 260 } = {}) {
  const files = new Map(), left = []; let used = 0, shown = 0, done = null, head = '';
  for (const h of hits) {
    if (!files.has(h.file)) { try { files.set(h.file, load(h.file)); } catch { files.set(h.file, null); } }
    const L = files.get(h.file); if (!L || h.n > L.length) { left.push(h); continue; }
    if (done && done.file === h.file && h.n - 1 >= done.a && h.n - 1 <= done.b) continue;
    const t = treeOf(L, h.file), n = h.node || (t && blocks().around(t, h.n - 1));
    let [a, b, sure] = h.node ? span(t, n, L) : blockAt(L, h.n - 1, h.file), top = -1; const end = b;
    if (b - a >= BLOCK) { top = a; a = Math.max(a, h.n - 1 - 12); b = Math.min(b, h.n - 1 + 24); if (a === top) top = -1; }
    if (shown >= most || used + b - a > total) { left.push(h); continue; }
    if (head !== h.file) res.push(head = h.file); else res.push('  …'); if (top >= 0) res.push(`  ${top + 1}\t${cut(L[top], 200)}`, '  …');
    for (const k of above(t, n)) res.push(`^ ${k + 1}\t${cut(L[k], 200)}`);
    const cols = new Map(hits.filter((x) => x.file === h.file).map((x) => [x.n - 1, x.col || 0]));
    for (let k = a; k <= b; k++) res.push(`${cols.has(k) ? '>' : ' '} ${k + 1}\t${near(L[k], cols.get(k) || 0)}`);
    if (!sure) res.push(`[kr] the brackets in ${q(h.file)} do not add up, so this end is a guess. Read on: kr read ${q(h.file)} ${end + 2}-${end + 61}`);
    else if (b < end) res.push(`[kr] the block goes on to line ${end + 1}: kr read ${q(h.file)} ${b + 2}-${end + 1}`);
    used += b - a + 1; shown++; done = { file: h.file, a, b: Math.max(b, sure ? end : b) };
  }
  return left;
}
const TOLD = new Set();
// Every search goes through here. A path that is not there is said, also when other paths had matches.
function rg(args) {
  const r = require('./find.js').search(args); // ripgrep, or our own search where there is none
  const gone = [...(r.stderr || '').matchAll(/^(?:rg: )?(.+?): (?:.*\(os error [23]\)|ENOENT|ENOTDIR)\s*$/gm)].map((m) => m[1]); for (const f of gone) if (!TOLD.has(f) && TOLD.add(f) && !fs.existsSync(f)) process.stderr.write(`[kr] not searched: ${missing(f, { code: 'ENOENT' })}\n`);
  if (r.status === 2 && r.stdout && !gone.length && r.stderr.trim()) process.stderr.write(`[kr] the search is not complete: ${cut(r.stderr.trim().split('\n')[0], 300)}\n`);
  return { out: r.stdout || '', status: gone.length && !r.stdout ? 1 : r.status, err: gone.length ? '' : (r.stderr || '').trim() };
}
// File names under a folder. quick: for a hint only, so nothing when ripgrep is missing or needs over 4 seconds.
function listFiles(args, quick) {
  const exe = sys().which('rg'), r = exe ? cp.spawnSync(exe, ['--no-config', '--files', ...args], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], timeout: quick ? 4000 : undefined }).stdout : quick ? '' : rg(['-l', '-e', '', ...args]).out;
  return (r || '').split(/\r?\n/).filter(Boolean).map((f) => f.replace(/\\/g, '/'));
}
function rgLines(args) { // [{file, n, col, text}]
  const r = rg(['--line-number', '--column', '--with-filename', '--no-heading', '--color', 'never', '--null', '--sort', 'path', ...args]); if (r.status === 2 && !r.out) throw new Error(r.err);
  // \r?: a dot does not match it, so without this every hit in a file with Windows line ends is lost
  return r.out.split(/\r?\n/).flatMap((l) => { const m = l.match(/^([^\0]*)\0(\d+):(\d+):(.*)$/); return m ? [{ file: m[1].replace(/\\/g, '/').replace(/^\.\//, ''), n: +m[2], col: +m[3] - 1, text: m[4].replace(/\r$/, '') }] : []; });
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const usage = (hits, res, max = 25) => { const by = new Map(); for (const h of hits) { if (!by.has(h.file)) by.set(h.file, []); by.get(h.file).push(h.n); }
  const all = [...by].map(([f, ns]) => `${f}:${[...new Set(ns)].slice(0, 12).join(',')}${ns.length > 12 ? '…' : ''}`); if (all.length) res.push(`[kr] also in: ${all.slice(0, max).join('  ')}${all.length > max ? `  … +${all.length - max} files` : ''}`); };

// Folders nobody wrote by hand are left out unless a path names them; the answer says so.
const GENERATED = ['vendor', 'node_modules', 'storage/framework', 'public/build'];
function leaveOut(paths) {
  const at = paths.length ? paths : ['.'], out = GENERATED.filter((d) => !paths.some((p) => (p.replace(/\\/g, '/') + '/').includes(d + '/')));
  const real = out.filter((d) => at.some((p) => fs.existsSync(path.join(p, d))));
  return { flags: out.flatMap((d) => ['-g', `!**/${d}/**`]), note: real.length ? `[kr] not searched: ${real.map((d) => d + '/').join(', ')}. Name the folder to search it.` : null };
}
const splitArgs = (args) => { const flags = [], where = []; for (let i = 0; i < args.length; i++) if (args[i].startsWith('-')) { flags.push(args[i]); if (/^-(g|t|T|-glob|-type)$/.test(args[i])) flags.push(args[++i]); } else where.push(args[i]); return { flags, where }; };
const word = (n) => `(^|\\W)${esc(n).replace(/^operator/, 'operator\\s*')}($|[^\\w$])`;
const camel = (s) => s.replace(/_+(\w)/g, (m, c) => c.toUpperCase());
// Laravel reaches a method by another name: User::active() runs scopeActive, $user->full_name runs fullName() or getFullNameAttribute().
const aliases = (n) => { const c = camel(n), C = c[0].toUpperCase() + c.slice(1); return /^[a-z]\w*$/.test(n) ? [...new Set([`scope${C}`, c, `get${C}Attribute`])].filter((x) => x !== n) : []; };

// def: where a name is defined, with the whole body, and where it is used. One call instead of grep, read, grep. Several names: kr def a,b,c
function cmdDef(args) {
  const u = args.indexOf('--up'), deep = u < 0 ? 0 : Math.min(5, +args[u + 1] || 2); if (u >= 0) args = args.filter((a, i) => i !== u && !(i === u + 1 && /^\d+$/.test(a)));
  const { flags, where } = splitArgs(args.slice(1)), names = (args[0] || '').split(/,(?=[\w$~:#])/).filter(Boolean), skip = leaveOut(where), res = []; if (!names.length) throw new Error('usage: kr def <name>[,<name>...] [paths] [-g "*.cpp"]');
  let found = 0; for (const name of names) { if (names.length > 1) res.push(`${res.length ? '\n' : ''}[kr] == ${name}`); if (oneDef(name, flags, where, skip, res, Math.max(2, Math.ceil(6 / names.length)))) found++; }
  if (deep && found) for (const name of names) { const m = require('./map.js'), { by } = mapOf(where, flags), parts = name.split(/::|->|[.:\\]/).filter(Boolean), last = parts.pop(), own = parts.pop(), all = by.get(last.replace(/^[$#]/, '')) || [], own_ = own ? all.filter((x) => x.d[1] === own) : all, r = m.up(by, own_.length ? own_ : all, deep);
    res.push(`[kr] who uses ${name}, ${deep} steps up (by name):${r.lines.length ? '' : ' nobody outside the tests'}`, ...r.lines); if (r.tests.length) res.push(`  tests: ${r.tests.slice(0, 15).join('   ')}${r.tests.length > 15 ? `   +${r.tests.length - 15}` : ''}`); }
  if (skip.note) res.push(skip.note); if (found < names.length) process.exitCode = 1;
  out(res.join('\n'), 'def', 0);
}
// map: how the project hangs together; one file and its neighbours; or what a change reaches. See map.js.
function mapOf(where, flags = []) {
  const m = require('./map.js'), skip = leaveOut(where), files = (where.length ? where : ['.']).flatMap((p) => fs.statSync(p).isDirectory() ? listFiles([...flags, ...skip.flags, '--', p]) : [p]), ix = m.index([...new Set(files.map((f) => f.replace(/^\.\//, '')))].sort(), STATE); return { m, ix, by: m.link(ix), skip };
}
function cmdMap(args) {
  const c = args.findIndex((a) => /^--changed(=|$)/.test(a)), ref = c < 0 ? null : args[c].split('=')[1] || 'HEAD'; if (ref && !/^[\w][\w./~^@{}-]*$/.test(ref)) throw new Error('usage: kr map --changed[=<commit or branch>] [folder]');
  const { flags, where } = splitArgs(args.filter((a, i) => i !== c)), t = Date.now(); for (const p of where) if (!fs.existsSync(p)) throw new Error(missing(p, { code: 'ENOENT' }));
  const file = !ref && where.length === 1 && fs.statSync(where[0]).isFile() ? where[0].replace(/\\/g, '/').replace(/^\.\//, '') : null; if (file && !blocks().family(file)) throw new Error(`kr map cannot read ${file}: no code it knows`);
  const inside = file && path.isAbsolute(file) ? path.relative('.', file).replace(/\\/g, '/') : file, { m, ix, by, skip } = mapOf(ref || (file && !inside.startsWith('..')) ? [] : file ? [path.dirname(file)] : where, flags);
  if (!ix.files.length) { out('[kr] no code files here that kr can read', 'map', 0); process.exitCode = 1; return; }
  const res = ref ? m.changed(ix, by, ref, where) : file ? m.oneFile(ix, by, inside.startsWith('..') ? file : inside) : m.overview(ix, by);
  res.push('', `[kr] links go by name, not by a compiler. ${ix.again ? `${ix.again} files read` : 'No file changed since the last look'}, ${((Date.now() - t) / 1000).toFixed(1)} s.${ix.left ? ` ${ix.left} files more than it reads: name a folder.` : ''}${ix.big ? ` ${ix.big} files too large.` : ''}${file || ref ? '' : ' Next: kr map <file>, kr def <name> --up 2, kr map --changed'}`); if (skip.note) res.push(skip.note);
  out(res.map((l) => cut(l, 500)).join('\n'), 'map', 0);
}
function oneDef(name, flags, where, skip, res, most) {
  const at = where.length ? where : ['.'], parts = name.split(/::|->|[.:\\]/).filter(Boolean), last = (parts.pop() || name).replace(/^[$#]/, ''), owner = (parts.pop() || '').replace(/^\$/, ''), search = (n) => rgLines([...flags, ...skip.flags, '-e', word(n), '--', ...at]);
  let hits = search(last), defs = definitions(hits, last, flags);
  const php = !flags.includes('-g') || flags.some((f) => /php/.test(f)), short = php && !defs.some((d) => d.strong) ? aliases(last) : [], found = short.length ? rgLines(['-g', '*.php', ...skip.flags, '-e', `\\b(${short.join('|')})\\b`, '--', ...at]) : [];
  const also = short.flatMap((n) => definitions(found.filter((h) => new RegExp(`\\b${n}\\b`).test(h.text)), n).filter((x) => x.strong));
  if (also.length) { defs = also; res.push(`[kr] ${name} is reached as ${[...new Set(also.map((d) => d.node.name))].join(', ')}`); }
  if (owner && defs.length) { const own = defs.filter((d) => d.own.has(owner)); if (own.length) { const rest = defs.length - own.length; defs = own; if (rest) res.push(`[kr] ${rest} more named ${last} outside ${owner}: kr def ${last}`); } else res.push(`[kr] no ${last} inside ${owner} itself (a parent or a trait may hold it); every ${last}:`); }
  if (!defs.length && /^[\w-]+(\.[\w-]+)+$/.test(name)) { const h = rgLines([...flags, ...skip.flags, '-F', '-e', `'${name}'`, '-e', `"${name}"`, '--', ...at]); if (h.length) { res.push(`[kr] ${name} is a text here (a route, view or config name), not a definition:`); usage(printBlocks(res, h, { blocks: most }), res); return true; } }
  if (!hits.length && !defs.length) { res.push(`[kr] ${name}: not found${similar(last, flags, at, skip)}`); return false; }
  if (defs.length) { const rest = printBlocks(res, defs, { blocks: most }); if (rest.length) res.push(`[kr] ${rest.length} more definitions: ${rest.slice(0, 10).map((h) => `${h.file}:${h.n}`).join('  ')}${rest.length > 10 ? '  …' : ''}   (narrow with a path, or Class::${last})`); }
  else res.push(`[kr] no definition of ${name} recognised`);
  const D = new Set(defs.map((h) => h.file + ':' + h.n)); usage(hits.filter((h) => !D.has(h.file + ':' + h.n)), res); return true;
}
const NOT_CODE = /(\.(log|txt|csv|tsv|jsonl?|ya?ml|xml|svg|lock|map|diff|patch)|[_-]log)(\.\d+)?$/i; // text that may speak of a class or a type, and defines none
// The places of a name that define it. strong: with a body; otherwise a variable, or a promise without a body when there is nothing better.
function definitions(hits, N) {
  const files = new Map(), found = [], key = N.replace(/\s+/g, ''), e = esc(N); for (const h of hits) { if (!files.has(h.file)) files.set(h.file, []); files.get(h.file).push(h); }
  const is = [ // for languages blocks.js cannot read
    new RegExp(`\\b(function\\s*\\*?|class|struct|enum(\\s+class)?|interface|type|def|func|fn|trait|signal|namespace|module)\\s+([\\w$]+(::|[.:]))*${e}(?![\\w$])(?!\\s*;)`),
    new RegExp(`\\b(const|let|var|local)\\s+${e}\\s*=`), new RegExp(`^\\s*${e}\\s*\\(\\)\\s*\\{?\\s*$`), new RegExp(`^\\s*${e}\\s*\\(\\)\\s*\\{`)];
  for (const [file, hs] of files) {
    if (MD.test(file) || NOT_CODE.test(file)) continue; let L; try { L = blocks().family(file) ? load(file) : null; } catch { continue; } const t = L && treeOf(L, file);
    if (!t) { found.push(...hs.filter((h) => !/^\s*(\/\/|\*|#|--)/.test(h.text) && is.some((re) => re.test(h.text))).map((h) => ({ ...h, strong: 3, own: new Set() }))); continue; }
    for (const n of t.nodes) if (n.name === key && n.kind !== 'block') {
      const fn = n.kind === 'fn' || n.kind === 'class', own = new Set([n.own, path.basename(file).split('.')[0]]); let local = false; for (let p = n.parent; p; p = p.parent) { if (p.name) own.add(p.name); if (p.kind === 'fn') local = true; }
      const h = hs.find((x) => x.n - 1 >= n.a && x.n - 1 <= Math.max(n.a, fn ? n.body : n.a) + 2) || { file, n: n.a + 1, col: 0 };
      found.push({ ...h, file, node: n, own, strong: fn ? 3 : n.kind === 'data' ? (local ? 1 : 2) : 0 });
    }
  }
  const best = Math.max(0, ...found.map((d) => d.strong)), res = found.filter((d) => d.strong === best); if (best < 3) for (const d of res) d.strong = best === 2 ? 2 : 0;
  res.sort((x, y) => (y.node?.kind === 'class') - (x.node?.kind === 'class')); // a class before its constructor of the same name
  return res.filter((d) => !res.some((x) => x !== d && x.file === d.file && x.node && d.node && x.node.a === d.node.a && x.node.e === d.node.e && x.node.c < d.node.c));
}

// The nearest names, when nothing matched: another case, or a longer name round it.
function similar(name, flags, at, skip) {
  if (name.length < 3) return ''; const c = new Map(); for (const h of rgLines([...flags, ...skip.flags, '-i', '-e', `[\\w$]*${esc(name)}[\\w$]*`, '--', ...at])) for (const m of h.text.matchAll(new RegExp(`[\\w$]*${esc(name)}[\\w$]*`, 'gi'))) c.set(m[0], (c.get(m[0]) || 0) + 1);
  const top = [...c].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, k]) => `${n} (${k})`); return top.length ? `. Near it: ${top.join(', ')}` : `. No name holds it here either; try another folder, or kr grep -i with a part of it.`;
}

// calls: every call of a function with its arguments, one line each ("what does the player read", "who passes what").
function cmdCalls(args) {
  const [name, ...rest] = args; if (!name) throw new Error('usage: kr calls <name> [paths] [-g "*.js"]   (name may be U.toast, Class::method or ->method)');
  const { flags, where } = splitArgs(rest), skip = leaveOut(where), re = new RegExp(`${/^[\w$]/.test(name) ? '(?<![\\w$])' : ''}${esc(name)}\\s*\\(`, 'g'), N = name.split(/::|->|[.:]/).pop(), loaded = new Map(); let asText = 0;
  const res = []; for (const h of rgLines([...flags, ...skip.flags, '-F', '-e', name, '--', ...(where.length ? where : ['.'])])) for (const m of h.text.matchAll(re)) {
    if (!loaded.has(h.file)) { let L = null; try { L = load(h.file); } catch { /* gone */ } loaded.set(h.file, [L, L && treeOf(L, h.file)]); } const [L, t] = loaded.get(h.file);
    if (/\b(function|def|func)\s+$/.test(h.text.slice(0, m.index)) || (t && t.nodes.some((n) => n.name === N && /^(fn|decl)$/.test(n.kind) && h.n - 1 >= n.a && h.n - 1 <= Math.max(n.body, n.a) && m.index <= (L[h.n - 1] || '').search(/\{|$/)))) continue;
    if (t && t.strs) { if (!t.rows) t.rows = t.code.split('\n'); if (!(t.rows[h.n - 1] || '').slice(m.index, m.index + m[0].length).trim()) { asText++; continue; } }
    const text = L && h.n <= L.length ? [h.text, ...L.slice(h.n, h.n + 30)].join('\n') : h.text; let i = m.index + m[0].length, d = 1, q = ''; const a = i;
    for (; i < text.length && d; i++) { const ch = text[i]; if (q) { if (ch === '\\') i++; else if (ch === q) q = ''; } else if (ch === '"' || ch === "'" || ch === '`') q = ch; else if ('([{'.includes(ch)) d++; else if (')]}'.includes(ch)) d--; }
    res.push(`${h.file}:${h.n}\t${cut(text.slice(a, d ? h.text.length : i - 1).replace(/\s*\n\s*/g, ' ').trim(), 160)}${d ? ' …' : ''}`); }
  const notes = [asText ? `[kr] ${asText} more in comments or strings` : null, skip.note].filter(Boolean);
  if (!res.length) { out([`[kr] no calls of ${name}${asText ? '' : similar(N, flags, where.length ? where : ['.'], skip)}`, ...notes].join('\n'), 'calls', 0); process.exitCode = 1; return; }
  const max = 200, n = res.length; if (n > max) { const id = saveLog(res.join('\n'), 'kr calls ' + args.join(' ')); res.length = max; res.push(`[kr] ${n - max} more. Full: kr show ${id}   (or narrow with a path)`); }
  out([...res, ...notes].join('\n'), 'calls', 0);
}

// strings: every text in the code with its line, comments and patterns left out. For text checks, translations, "what does the player read".
function cmdStrings(args) {
  const m = args.indexOf('--min'), min = m >= 0 ? +args[m + 1] : 12, { flags, where } = splitArgs(args.filter((a, i) => m < 0 || (i !== m && i !== m + 1))); if (!where.length) throw new Error('usage: kr strings <file|folder>... [--min 12] [-g "*.ts"]');
  const skip = leaveOut(where), files = where.flatMap((f) => fs.existsSync(f) && fs.statSync(f).isDirectory() ? listFiles([...flags, ...skip.flags, '--', f]).filter((x) => blocks().family(x)) : [f]), res = [], not = []; let n = 0;
  for (const f of files) { const t = treeOf(load(f), f); if (!t || !t.strs) { not.push(f); continue; } const at = [0]; for (let i = 0; (i = t.text.indexOf('\n', i) + 1);) at.push(i); const rows = []; let line = 0;
    for (const [s, e] of t.strs.sort((a, b) => a[0] - b[0])) { while (line + 1 < at.length && at[line + 1] <= s) line++; const before = t.code.slice(at[line], s); if (/^\s*(#\s*include|import\b|(export|import)\b.*\bfrom|from|use)\b|\brequire(_once)?\s*\(?\s*$/.test(before)) continue;
      const x = t.text.slice(s, e).replace(/^R?["'`@<]+(\w+\n)?|["'`@]+$/g, '').replace(/\$\{[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, '{..}').replace(/\s+/g, ' ').trim(); if (x.length >= min && /\p{L}/u.test(x)) rows.push(`${line + 1}\t${cut(x, 300)}`); }
    if (rows.length) { if (files.length > 1) res.push(f); res.push(...rows); n += rows.length; } }
  if (not.length) res.push(`[kr] no reader for: ${not.slice(0, 5).join('  ')}${not.length > 5 ? ' …' : ''} (kr grep works there)`); if (skip.note && files.length > 1) res.push(skip.note);
  if (!n) { res.unshift(`[kr] no strings of ${min}+ characters; --min 4 shows shorter ones`); process.exitCode = 1; }
  if (res.length > 400) { const id = saveLog(res.join('\n'), 'kr strings ' + args.join(' ')), k = res.length; res.length = 400; res.push(`[kr] ${k - 400} more lines. Full: kr show ${id}   (or name fewer files)`); }
  out(res.join('\n'), 'strings', 0);
}

// grep: ripgrep, grouped by file, capped per file and in total; the full result is saved.
function cmdGrep(args) {
  let perFile = 8, total = 120; const rest = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--per-file') perFile = +args[++i]; else if (args[i] === '--max') total = +args[++i]; else if (args[i] !== '--body') rest.push(args[i]);
  }
  if (!rest.length) throw new Error('usage: kr grep <pattern> [paths] [rg flags: -i -F -w -g "*.cpp" -C 2] [--per-file 8] [--max 120] [--body]');
  const given = splitArgs(rest), hasE = given.flags.some((f) => /^(-e|-f|--regexp|--file)/.test(f)), skip = leaveOut(hasE ? given.where : given.where.slice(1)), notes = [skip.note].filter(Boolean), k = hasE ? rest.findIndex((x) => x === '-e') + 1 || -1 : rest.indexOf(given.where[0]);
  const list = given.flags.some((f) => /^(-(?![gtTe])[a-zA-Z]*[lc]|--files\S*|--count\S*)$/.test(f)), kept = (a) => { const d = a.indexOf('--'); return d < 0 ? [...a, ...skip.flags] : [...a.slice(0, d), ...skip.flags, ...a.slice(d)]; }; // the last glob that fits decides, so ours come last
  const look = (a) => rg(['--line-number', '--no-heading', '--color', 'never', '--max-columns', '300', '--max-columns-preview', ...(list ? [] : ['--null']), ...kept(a)]), other = (p, ...f) => [...f, ...rest.map((x, i) => (i === k ? p : x))]; let used = rest, r = look(rest);
  // The two slips that cost a second call: \| as in grep, and a pattern that is not a regex.
  if (r.status === 2 && !r.out && /regex|unclosed|repetition/.test(r.err)) { used = ['-F', ...rest]; r = look(used); if (r.status !== 2) notes.push(`[kr] ${rest[k]} is not a valid pattern, so it was searched as plain text (-F)`); }
  else if (!r.out && k >= 0 && /\\[|+(){}?]/.test(rest[k]) && !rest.includes('-F')) { const p = rest[k].replace(/\\([|+(){}?])/g, '$1'); let t = null; try { t = look(other(p)); } catch { /* not a pattern */ } if (t && t.out) { r = t; used = other(p); notes.push(`[kr] ${rest[k]} matches nothing; this is ${p} (here | + ( ) need no backslash)`); } }
  if (r.status === 2 && !r.out) { process.stderr.write(`[kr] ${r.err}\n`); process.exitCode = 2; return; }
  const raw = r.out.replace(/\r\n/g, '\n').trimEnd();
  if (!raw) {
    const n = (a) => { const t = rg(['-c', '--with-filename', '--color', 'never', ...a]).out.trim().split('\n').filter(Boolean); return t.length ? `${t.reduce((s, l) => s + +l.split(':').pop(), 0)} matches in ${t.length} file${t.length > 1 ? 's' : ''}, first ${t[0].replace(/:\d+$/, '')}` : ''; };
    let hint = ''; for (const [a, say] of [[['-i', ...kept(used)], 'with -i'], [['-F', ...kept(rest)], 'as plain text (-F)']]) { const t = n(a); if (t) { hint = `. But ${say}: ${t}`; break; } }
    const f = given.flags.filter((x, i) => given.flags[i - 1] === '-g'); out([`[kr] no matches${hint || (f.length ? `. Files looked at: ${f.join(' ')}; try without -g` : '. Try a shorter part of it or another folder; -uu also looks in ignored and hidden files')}`, ...notes].join('\n'), 'grep', 0); process.exitCode = 1; return;
  }
  if (args.includes('--body')) { const res = []; usage(printBlocks(res, rgLines(kept(used))), res); return out([...res, ...notes].join('\n'), 'grep', 0); } // the whole function round each match
  const by = new Map();
  for (const l of raw.split('\n')) {
    const m = list ? null : l.match(/^(?:([^\0]*)\0)?(\d+)[:-](.*)$/);
    const [f, n, t] = m ? [m[1] || '', m[2], m[3]] : ['', '', l];
    if (!by.has(f)) by.set(f, []); by.get(f).push(n ? `  ${n}: ${cut(t.trim(), 220)}` : cut(l, 220));
  }
  const res = []; let shown = 0, hidden = 0; const hiddenFiles = [];
  for (const [f, ls] of by) {
    if (shown >= total) { hidden += ls.length; hiddenFiles.push(`${f} (${ls.length})`); continue; }
    if (f || !list) res.push(f || given.where[given.where.length - 1] || '(stdin)');
    const take = Math.min(ls.length, perFile, total - shown);
    res.push(...ls.slice(0, take)); shown += take;
    if (ls.length > take) { res.push(`  [kr] +${ls.length - take} more in this file`); hidden += ls.length - take; }
  }
  const matches = raw.split('\n').length;
  if (hidden) {
    const id = saveLog(raw.replace(/\0/g, ':'), 'kr grep ' + rest.join(' '));
    res.push(`[kr] ${matches} matches in ${by.size} files, ${hidden} not shown. Full: kr show ${id}  (or narrow with -g / a path)`);
    if (hiddenFiles.length) res.push(`[kr] files not shown: ${hiddenFiles.slice(0, 30).join(', ')}${hiddenFiles.length > 30 ? ', …' : ''}`);
  } else if (by.size > 1) res.push(`[kr] ${matches} matches in ${by.size} files`);
  res.push(...notes); out(res.join('\n'), 'grep', raw.length);
}

// log: what went wrong and what happened last, for game logs (Unreal, Godot), build logs, any text log.
// An error header plus its indented stack trace is one block; a block is counted by the frame and exception that name the culprit.
const LOG_PREFIX = [/^\[\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d:\d+\]\[\s*\d+\]/, /^\[\d\d-\d\d-\d\d \d\d:\d\d:\d\d\.\d+\]\s*/, /^\[?\d\d:\d\d:\d\d(\.\d+)?\]?\s*/];
function shortPath(s) {
  return s.replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+[\\/]/gi, '~/')
    .replace(/(~\/)([^\s"']*)/g, (m, a, b) => a + b.replace(/\\/g, '/'));
}
const FRAME_NOISE = /^\s*(at\s+)?(java\.base\/|java\.|jdk\.|sun\.)/;
// Count by the text before the first quote: "broken modid \"A\" in …" and "… \"B\" in …" are one problem with two names.
function logKey(s) { const q = s.indexOf('"'); return shape((q > 0 ? s.slice(0, q) : s).replace(/\bf:\d+/g, '')); }
// "unknown item tag: lamp_a" and "unknown item tag: lamp_b" are one problem when three or more lines differ only in one name. Every name is listed with its line, so nothing is
// lost. A name has a _ or / or a file ending, or stands alone after "word word word: "; words in CAPITALS, exceptions and calls() are what went wrong, never a name.
const NAME = /(?<![\w"'(./\\-])(?=[\w./\\-]*(?:_|[/\\]|\.[a-z]\w{1,4}(?![\w.])))(?![A-Z][A-Z0-9_]+(?![\w.]))[\w./\\-]{3,}(?![\w(])|(?<=\S+\s+\S+\s+\S+:\s)[a-z][\w-]{2,}$/;
function mergeNames(gs) {
  const by = new Map(), res = []; for (const g of gs) { const m = NAME.exec(g.text), k = m && !/(Exception|Error)$/.test(m[0]) && !g.exc ? shape(g.text.slice(0, m.index) + '\0' + g.text.slice(m.index + m[0].length)) + '|' + (g.frame || '') : null; if (!k) { res.push(g); continue; } g.name = m[0]; if (!by.has(k)) by.set(k, []); by.get(k).push(g); }
  for (const l of by.values()) { if (l.length < 3) { res.push(...l); continue; } res.push({ ...l[0], n: l.reduce((s, g) => s + g.n, 0), last: Math.max(...l.map((g) => g.last)), all: l }); }
  return res;
}
// A pattern from the command line. -F: plain text. grepIn looks through all lines at once, under the time limit, and then only remembers which matched.
const limit = (re, work) => require('./limit.js').timed(re.source, work);
const userRe = (args, k) => { if (args[k + 1] === undefined) throw new Error(`${args[k]} needs a pattern`); return new RegExp(args.includes('-F') ? esc(args[k + 1]) : args[k + 1], 'i'); };
const grepIn = (re, lines) => { let hit = null; return re && { test: (l) => (hit = hit || limit(re, () => new Set(lines.filter((x) => re.test(x))))).has(l) }; };
// In a log where nearly every line repeats, a line of a kind that comes only once or twice may be the one that matters, though it holds no error word.
// items: [{ n: line, text, key, skip }]. When a log is varied this means nothing, and nothing is said.
function rare(items, max = 5) {
  const c = new Map(); for (const x of items) if (x.key) c.set(x.key, (c.get(x.key) || 0) + 1); const odd = items.filter((x) => x.key && c.get(x.key) < 3), l = odd.filter((x) => !x.skip);
  if (items.length < 40 || !l.length || odd.length > Math.max(max, items.length * .05)) return [];
  return [`[kr] ${l.length} line${l.length > 1 ? 's' : ''} of a kind seen only once or twice, without an error word${l.length > max ? `, the first ${max}` : ''}:`, ...l.slice(0, max).map((x) => `line ${x.n}: ${cut(x.text, 200)}`)];
}
function cmdLog(args) {
  let tail = null, re = null, shapes = false, ips = false; const rest = [];
  for (let i = 0; i < args.length; i++) { if (args[i] === '--tail') tail = +args[++i]; else if (args[i] === '--grep') re = userRe(args, i++); else if (args[i] === '-F') continue; else if (args[i] === '--shape') shapes = true; else if (args[i] === '--ips') ips = true; else rest.push(args[i]); }
  const piped = !rest[0] || rest[0] === '-', text = piped ? sys().stdin() : readText(rest[0], true), rawLines = clean(text).split('\n'), name = piped ? 'stdin' : shortPath(rest[0]);
  if (piped && !text.trim()) { out('[kr] nothing came through the pipe: the command before it printed nothing, or only to stderr', 'log', 0); process.exitCode = 1; return; }
  while (rawLines.length && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
  // The last line of every answer: how much is not in it, and the way there. Piped text cannot be asked for again, so it is kept (without a label: the line numbers stay right).
  const rest_ = (shown) => { const left = rawLines.length - shown, id = piped && left > 0 ? saveLog(text, '') : '', f = piped ? id : q(rest[0]); return left > 0 ? [`[kr] ${left} of ${rawLines.length} lines are not shown. ${piped ? `A copy is kept for ${KEEP_DAYS} days: kr show ${f} --grep <word>, or kr show ${f} 1-80. Delete all copies now: kr reset --copies` : `kr log ${f} --grep <word>, or kr read ${f} 1-80`}`] : []; };
  if (!shapes) { const srv = require('./logs.js'), o = { grep: grepIn(re, rawLines), tail: tail ?? 5, ips, cut, rare }, r = srv.access(rawLines, o) || srv.app(rawLines, o); if (r) return out([`[kr] ${name}: ${rawLines.length} lines, ` + r.lines[0], ...r.lines.slice(1), ...rest_(r.shown)].join('\n'), 'log', text.length); }
  if (tail === null) tail = 40;
  const lines = rawLines.map((l) => { for (const re of LOG_PREFIX) l = l.replace(re, ''); return shortPath(ips ? l : l.replace(/\[client [^\]]*\]/g, '[client]')); });
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const res = [`[kr] ${name}: ${lines.length} lines`], grep = shapes ? null : grepIn(re, lines);
  if (shapes) { // the shape of the whole log: digits become N, most common first
    const c = new Map(); for (const l of lines) { if (/^\s*(-{3,}|STACK TRACE|Stack trace:)\s*$/.test(l) || FRAME_NOISE.test(l)) continue; const k = l.replace(/\d+/g, 'N').trim(); if (k) c.set(k, (c.get(k) || 0) + 1); }
    const top = [...c].sort((a, b) => b[1] - a[1]); res.push(...top.slice(0, 30).map(([k, n]) => `${String(n).padStart(6)}  ${cut(k, 200)}`)); if (top.length > 30) res.push(`[kr] … ${top.length - 30} rarer patterns`);
    res.push(...rest_(top.slice(0, 30).reduce((s, [, n]) => s + n, 0)));
    return out(res.join('\n'), 'log', text.length);
  }
  const groups = new Map(), byFrame = new Map();
  const isCont = (l) => /^\s+\S/.test(l) || /^-{3,}\s*$/.test(l) || /^(STACK TRACE|Stack trace:|Caused by:|Traceback)/.test(l.trim());
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i]; if (!s.trim() || (isCont(s) && !grep)) continue;
    const hit = grep ? grep.test(s) : IMPORTANT.test(s) && !/\b(0 errors?|no errors?|0 warnings?|errors: 0)\b/i.test(s);
    if (!hit) continue;
    // Gather the block under this line, plus a following "Exception thrown" header that belongs to the same error.
    let j = i + 1; const block = [];
    while (j < lines.length && (isCont(lines[j]) || (/Exception thrown/.test(lines[j]) && block.length && j - i < 60))) block.push(lines[j++]);
    const frame = block.find((l) => /^\s*(at\s+)?[\w$.]+\(.*:\d+\)/.test(l) && !FRAME_NOISE.test(l)) || block.filter((l) => /File ".*", line \d+/.test(l)).pop();
    const exc = block.find((l) => /\b[\w.]*(Exception|Error)\b:/.test(l) && !/^\s*at\s/.test(l)) || '';
    const k = logKey(s) + '|' + (frame || '').trim() + '|' + shape(exc);
    const quoted = [...s.matchAll(/"([^"]{1,60})"/g)].map((m) => m[1]);
    // Some programs dump a trace a second time without the exception: count it with the error that has the same frame.
    const twin = !exc && frame && byFrame.get(frame.trim());
    const g = twin || groups.get(k);
    if (twin) { twin.last = Math.max(twin.last, i + 1); if (!grep) i = j - 1; continue; }
    if (g) { g.n++; g.last = i + 1; quoted.forEach((q, p) => { (g.pos[p] || (g.pos[p] = new Set())).size < 13 && g.pos[p].add(q); }); }
    else { const ng = { first: i + 1, last: i + 1, n: 1, text: cut(s.trim(), 240), frame: frame && cut(frame.trim(), 200), exc: exc && cut(exc.trim(), 240), pos: quoted.map((q) => new Set([q])) };
      groups.set(k, ng); if (frame && exc) byFrame.set(frame.trim(), ng); }
    if (!grep) i = j - 1;
  }
  const gs = mergeNames([...groups.values()]).sort((x, y) => x.first - y.first);
  res[0] += `, ${gs.length} distinct ${grep ? 'matches' : 'problems'}`;
  for (const g of gs.slice(0, 60)) {
    const names = g.pos.reduce((best, set) => (set.size > (best ? best.size : 1) ? set : best), null); // the quoted part that varies
    res.push(`${g.first}${g.n > 1 ? ` (×${g.n}, last ${g.last})` : ''}: ${g.text}${names ? `  [names: ${[...names].slice(0, 12).join(', ')}${names.size > 12 ? ', …' : ''}]` : ''}`);
    if (g.all) res.push(`    [${g.all.length} lines that differ in one name: ${g.all.slice(0, 12).map((x) => `${x.name}${x.n > 1 ? ` ×${x.n}` : ''} (${x.first})`).join(', ')}${g.all.length > 12 ? `, … kr log --grep shows the rest` : ''}]`);
    if (g.frame) res.push(`    at ${g.frame.replace(/^Lua\(Vanilla\)/, 'Lua')}`); // the game says Vanilla for a mod's file too: the file name next to it is what counts
    if (g.exc) res.push(`    ${g.exc}`);
  }
  if (gs.length > 60) res.push(`[kr] … ${gs.length - 60} more distinct lines; narrow with --grep`);
  const from = tail > 0 ? Math.max(0, lines.length - tail) : lines.length, seen = new Set(gs.slice(0, 60).flatMap((g) => [g.first, ...(g.all || []).slice(0, 12).map((x) => x.first)])); for (let i = from; i < lines.length; i++) seen.add(i + 1);
  const odd = grep ? [] : rare(lines.map((l, i) => ({ n: i + 1, text: l.trim(), key: shape(l), skip: !l.trim() || isCont(l) || seen.has(i + 1) || IMPORTANT.test(l) }))); res.push(...odd); for (const o of odd.slice(1)) seen.add(parseInt(o.slice(5), 10));
  res.push(`[kr] — last ${tail} lines`, ...collapse(lines.slice(from).map((l) => cut(l))), ...rest_(seen.size));
  out(res.join('\n'), 'log', text.length);
}

// Per-tool noise removal before squeezing.
// Lines of one kind in a row become the first one and a count.
const fold = (ls, re, what) => { const res = []; for (let i = 0; i < ls.length;) { let j = i; while (j < ls.length && re.test(ls[j])) j++; if (j - i > 3) { res.push(ls[i], `[kr] … and ${j - i - 1} more ${what}`); i = j; } else { res.push(...ls.slice(i, Math.max(j, i + 1))); i = Math.max(j, i + 1); } } return res; };
const KINDS = {
  composer: (ls) => fold(fold(ls.filter((l) => !/^\s*(\d+\/\d+ \[|\S+ suggests installing|Use `?composer (suggest|fund)|\d+ packages you are using are looking for funding)/.test(l)), /^\s*- (Locking|Downloading|Installing|Upgrading|Syncing) .*(\)|archive|cache)\s*$/, 'packages'), /^\s*\S+\/\S+ \.{3,}.* DONE\s*$|^Discovered Package:/, 'packages found'),
  phpunit: (ls) => fold(fold(ls.filter((l) => !/^[.\s]+\d+ \/ \d+ \(\s*\d+%\)\s*$/.test(l) || !/^\s*\.+\s/.test(l)), /^\s*(✓|✔) /, 'passing tests'), /^\s*(at |#\d+ |\d+\s+)?\S*vendor[\\/]\S+/, 'vendor frames'),
  artisan: (ls) => fold(fold(ls, /^\s*\S.*\.{4,}.*\bDONE\s*$/, 'steps done'), /^\s*(at |#\d+ |\d+\s+)?\S*vendor[\\/]\S+/, 'vendor frames'),
  ffmpeg: (ls) => ls.filter((l) => !/^\s*(built with|configuration:|lib\w+\s+\d|Copyright|ffmpeg version|ffprobe version)/.test(l) && !/^(frame|size)=\s*\S+.*(time|speed)=/.test(l) || l === ls[ls.length - 1]),
  ue: (ls) => ls.filter((l) => !/^\s*\[\d+\/\d+\]\s+(Compile|Link|Resource)\b/.test(l) || IMPORTANT.test(l)),
  npm: (ls) => ls.filter((l) => !/^(npm (WARN deprecated|notice|fund)|\s*\d+ packages? (are|is) looking for funding|\s*run `npm fund`|added \d+ packages, and audited)/i.test(l) || /added|removed|changed/.test(l) && !/funding/.test(l)),
  pip: (ls) => ls.filter((l) => !/^\s*(Requirement already satisfied|Collecting|Downloading|Using cached|━|Obtaining)/.test(l)),
  git: (ls) => ls,
};
function guessKind(cmd) {
  if (/\bartisan\s+test\b|\b(phpunit|pest|paratest)\b/.test(cmd)) return 'phpunit';
  if (/\bartisan\b/.test(cmd)) return 'artisan';
  if (/\bcomposer\b/.test(cmd)) return 'composer';
  if (/\bff(mpeg|probe)\b/.test(cmd)) return 'ffmpeg';
  if (/\b(UnrealBuildTool|Build\.bat|RunUAT|UnrealEditor-Cmd|UBT)\b/i.test(cmd)) return 'ue';
  if (/\b(npm|pnpm|yarn|npx)\b/.test(cmd)) return 'npm';
  if (/\bpip3?\b|\bpython\S* -m pip\b/.test(cmd)) return 'pip';
  if (/^\s*git\b/.test(cmd)) return 'git';
  return null;
}
// Compiler warnings/errors (javac, gcc/clang, tsc, MSVC/UBT): the first of each message in full, the rest as one line of places.
const DIAG = [/^(?:.*[\\/])?([\w.-]+):(\d+)(?::\d+)?:\s*(warning|error|note)\b:?\s*(.*)$/i, /^(?:.*[\\/])?([\w.-]+)\((\d+)(?:,\d+)?\)\s*:\s*(warning|error)\s*([\w]+)?:?\s*(.*)$/i];
function groupDiag(ls) {
  const seen = new Map(), outL = [];
  for (let i = 0; i < ls.length; i++) {
    let m = null, re = 0; for (; re < DIAG.length && !(m = ls[i].match(DIAG[re])); re++);
    if (!m) { outL.push(ls[i]); continue; }
    const msg = (m[3] + ' ' + (re ? (m[4] || '') + ' ' + m[5] : m[4])).trim().toLowerCase(), place = m[1] + ':' + m[2];
    const g = seen.get(msg);
    if (!g) { const ng = { places: [], at: outL.length }; seen.set(msg, ng); outL.push(ls[i]); continue; }
    if (!g.places.includes(place)) g.places.push(place); g.count = (g.count || 1) + 1;
    // the code line and the ^ caret javac/gcc print under a repeat go too
    while (i + 1 < ls.length && /^\s+(\S.*|\^\s*)$/.test(ls[i + 1]) && !ls.slice(i + 1, i + 2).some((l) => DIAG.some((d) => d.test(l)))) { if (/^\s*\^/.test(ls[i + 1])) { i++; break; } i++; }
  }
  for (const g of seen.values()) if (g.places.length) outL[g.at] += `   [kr ×${g.count} in all, also at: ${g.places.slice(0, 15).join(', ')}${g.places.length > 15 ? ', …' : ''}]`;
  return outL;
}
function filterText(text, kind, label) {
  let ls = groupDiag(clean(text).split('\n').map(shortPath));
  if (kind && KINDS[kind]) ls = KINDS[kind](ls);
  const s = squeeze(ls.join('\n'), { label, orig: text }); // lines were joined or left out and nothing was saved yet: keep the whole text too
  return /kr show \w+$/m.test(s) || !/^\[kr\] … (and )?\d+ more /m.test(s) ? s : `${s}\n[kr] every line: kr show ${saveLog(text, label)}`;
}
function cmdFilter(args) {
  const k = args.indexOf('--kind'); const kind = k >= 0 ? args[k + 1] : null; if (kind && !KINDS[kind]) throw new Error(`no kind ${kind}. Kinds: ${Object.keys(KINDS).join(', ')}`);
  const text = sys().stdin();
  out(filterText(text, kind, 'filter ' + (kind || '')), 'filter', text.length);
}
// One argument is a whole shell command; several are one command's words, so words with spaces or signs get their quotes back.
const joinArgs = (a) => a.length < 2 ? a.join('') : a.map((w) => /^[\w@%+=:,.\/-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`).join(' ');
const noShell = (r, shell) => { if (r.error) throw new Error(`cannot start ${shell}: ${r.error.code || r.error.message}. Set KR_SHELL to a bash or sh.`); };
function cmdRun(args) {
  const dd = args.indexOf('--'); let kind = null;
  const k = args.indexOf('--kind'); if (k >= 0 && (dd < 0 || k < dd)) kind = args[k + 1];
  const cmd = joinArgs(dd >= 0 ? args.slice(dd + 1) : args.filter((a, i) => k < 0 || (i !== k && i !== k + 1)));
  if (!cmd) throw new Error(`usage: kr run [--kind ${Object.keys(KINDS).join('|')}] -- <command>`);
  if (kind && !KINDS[kind]) throw new Error(`no kind ${kind}. Kinds: ${Object.keys(KINDS).join(', ')}`);
  const shell = sys().shell(), far = /(^|&&|;)\s*(\w+=\S+\s+)*(git|ssh|scp|sftp|rsync)\s/.exec(cmd); // git and ssh say what went wrong on stderr: kept whole when they fail
  const r = cp.spawnSync(shell, ['-c', far ? cmd : cmd + ' 2>&1'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['inherit', 'pipe', 'pipe'] });
  noShell(r, shell); const text = (r.stdout || '') + (r.stderr || '');
  process.exitCode = sys().code(r);
  const body = far && r.status && r.stderr ? [r.stdout && filterText(r.stdout, kind || guessKind(cmd), 'kr run ' + cmd), clean(r.stderr).trimEnd()].filter(Boolean).join('\n') : filterText(text, kind || guessKind(cmd), 'kr run ' + cmd);
  const lost = far && far[3] !== 'git' && r.status === 255 || (far && r.status && /^(ssh: |kex_exchange|Host key verification failed|.*Permission denied \((publickey|password)|Connection (to \S+ )?(closed|reset|timed out|refused))/m.test(r.stderr || ''));
  out(body + (process.exitCode ? `\n[kr] exit code ${process.exitCode}${lost ? ': the connection failed, so the remote command did not run or was cut off' : far && far[3] === 'ssh' ? ': from the remote command, the connection was fine' : ''}` : ''), 'run', text.length);
}

// cache: a deterministic test or sim run again on unchanged code gives the saved result at once.
// The key is the command, the folder, node's version and every file (path, size, time) under the --dep folders.
// Only for runs whose result depends on nothing else: not for timings, browsers, the clock or the network.
function fingerprint(dirs) {
  const h = crypto.createHash('md5'), seen = new Set(); let n = 0;
  const walk = (d) => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      let st; try { st = fs.statSync(p); } catch { h.update(p + '|gone\n'); continue; } // a link to nothing
      if (st.isDirectory()) { const r = fs.realpathSync(p); if (!seen.has(r)) { seen.add(r); walk(p); } } else { h.update(p + '|' + st.size + '|' + st.mtimeMs + '\n'); n++; }
    } };
  for (const d of dirs) walk(path.resolve(d));
  return [h.digest('hex'), n];
}
function cmdCache(args) {
  let dd = args.indexOf('--'); if (dd < 0) { let i = 0; while (args[i] === '--fresh' || args[i] === '--dep') i += args[i] === '--dep' ? 2 : 1; if (i < args.length) { args = [...args.slice(0, i), '--', ...args.slice(i)]; dd = i; } } // PowerShell takes the -- out
  if (dd < 0) throw new Error('usage: kr cache [--dep src,test] [--fresh] -- <command>');
  const opts = args.slice(0, dd), cmd = joinArgs(args.slice(dd + 1));
  const di = opts.indexOf('--dep'); const deps = (di >= 0 ? opts[di + 1] : 'src,test').split(',').filter(Boolean);
  const [fp, nfiles] = fingerprint(deps);
  const key = md5([cmd, process.cwd(), process.version, fp].join('\n'));
  const dir = path.join(STATE, 'cache'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, key + '.json');
  if (!opts.includes('--fresh') && fs.existsSync(f)) {
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    out(`[kr] cached: same command, same ${nfiles} files in ${deps.join(', ')}. Ran ${new Date(c.at).toISOString().slice(0, 16).replace('T', ' ')} UTC, took ${(c.ms / 1000).toFixed(1)} s, exit ${c.code}. --fresh runs it again.\n` + filterText(c.out, guessKind(cmd), 'kr cache ' + cmd), 'cache-hit', c.out.length);
    process.exitCode = c.code; return;
  }
  const shell = sys().shell();
  const t0 = Date.now();
  const r = cp.spawnSync(shell, ['-c', cmd + ' 2>&1'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['inherit', 'pipe', 'pipe'] });
  noShell(r, shell); const text = (r.stdout || '') + (r.stderr || ''), code = sys().code(r), ms = Date.now() - t0;
  // Only a finished run is kept; a timeout or kill is not a result.
  if (r.signal == null && r.status < 256 && code !== 124 && code !== 75) fs.writeFileSync(f, JSON.stringify({ cmd, at: t0, ms, code, out: text }));
  out(filterText(text, guessKind(cmd), 'kr cache ' + cmd) + `\n[kr] took ${(ms / 1000).toFixed(1)} s, exit ${code}${code ? '' : ', result kept'}`, 'cache-miss', text.length);
  process.exitCode = code;
}

// wait: one call that waits for a file, a word in a file, or a lock folder to go, then shows the end of the file.
// Replaces sleep/until/for polling loops. Exit 0 when it happened or when it is still waiting (the text says which), 124 when a --timeout the caller gave ran out.
// 170 s by default: Claude Code cuts a subagent's command at 180 s, and its prompt cache dies after 5 minutes, which costs about 20 more calls.
function cmdWait(args) {
  let own = false, file = null, re = null, gone = false, timeout = 170, tail = 15;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--for') re = userRe(args, i++); else if (args[i] === '-F') continue; else if (args[i] === '--gone') gone = true;
    else if (args[i] === '--timeout') { timeout = +args[++i]; own = true; } else if (args[i] === '--tail') tail = +args[++i]; else file = args[i];
  }
  if (!file) throw new Error('usage: kr wait <file> [--for "ended with|FAILED"] [--gone] [--timeout 170] [--tail 15]');
  // Who holds a lock: the text in it (or in the files of a lock folder), and since when. A long queue then does not look like a hang.
  const holder = () => { try { const st = fs.statSync(file), fl = st.isDirectory() ? fs.readdirSync(file).slice(0, 3).map((f) => path.join(file, f)) : [file]; const t = fl.map((f) => { try { return fs.statSync(f).size < 4096 ? fs.readFileSync(f, 'utf8').trim().replace(/\s+/g, ' ') : ''; } catch { return ''; } }).filter(Boolean).join('; ');
    const at = st.isDirectory() ? Math.min(...fl.map((f) => fs.statSync(f).mtimeMs), st.mtimeMs) : st.mtimeMs, m = (Date.now() - at) / 6e4; return { t: cut(t, 200), at, age: m < 1.5 ? `${Math.round(m * 60)} s` : m < 90 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h` }; } catch { return null; } };
  const held = new Set(); let last = null;
  const t0 = Date.now(), sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const done = () => { const ex = fs.existsSync(file); if (gone) return !ex; if (!ex) return false; if (!re) return true;
    try { const text = fs.statSync(file).isFile() && sys().text(file); return text !== false && limit(re, () => re.test(text)); } catch (e) { if (e.slow) throw e; return false; } };
  let ok; while (!(ok = done())) { if (gone) { last = holder() || last; if (last) held.add(last.t + last.at); } if (Date.now() - t0 >= timeout * 1000) break; sleep(1000); }
  const who = gone && last && !ok ? `\n[kr] held ${last.t ? `by: ${last.t}` : '(it does not say by whom)'}, for ${last.age} (since ${new Date(last.at).toTimeString().slice(0, 5)})${held.size > 1 ? `. It changed hands ${held.size - 1}× while waiting: the queue moves` : ''}` : '', lostDir = !ok && !gone && !fs.existsSync(path.dirname(path.resolve(file))) ? `\n[kr] its folder is not there either: check the path` : '';
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  let body = ''; try { if (fs.statSync(file).isFile()) { const ls = clean(sys().text(file)).trimEnd().split('\n'); body = collapse(ls.slice(-tail).map((l) => cut(l))).join('\n'); } } catch { /* gone or a folder */ }
  out(`[kr] ${ok ? 'done' : 'still waiting'} after ${secs} s: ${file}${re ? ' ' + re : ''}${gone ? (ok ? ' is gone' : ' is still there') : ''}` + who + lostDir + (ok ? '' : `\n[kr] Call the same command again, in a new message.${own ? '' : ' It stops at 170 s because a subagent\'s cache dies after 5 minutes; a main session whose cache lasts an hour may pass --timeout 540.'}`) + (body && !who ? '\n' + body : ''), 'wait', 0);
  process.exitCode = ok || !own ? 0 : 124;
}

function cmdShow(args) {
  let id = args[0]; if (!id) throw new Error('usage: kr show <id|last> [120-180] [--grep re]');
  const kept = (f) => fs.readFileSync(path.join(LOGS, f), 'utf8'); let text;
  try { if (id === 'last') id = kept('last').trim(); text = kept(id.replace(/\W/g, '') + '.log'); } catch {
    let l = []; try { l = fs.readdirSync(LOGS).filter((f) => f.endsWith('.log')).map((f) => [f, fs.statSync(path.join(LOGS, f)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(0, 5); } catch { /* none yet */ }
    throw new Error(`no saved output ${args[0]}. Copies are deleted after ${KEEP_DAYS} days, or when 200 newer ones came: run the command that made it again (for a server log: ssh host "cat x.log" | kr log -). ${l.length ? 'Newest: ' + l.map(([f]) => `${f.slice(0, -4)} ${cut(kept(f).split('\n')[0].replace(/^# /, ''), 50)}`).join('  |  ') : 'None is kept now'}`); }
  const lines = text.split('\n');
  const g = args.indexOf('--grep');
  if (g >= 0) { const re = grepIn(userRe(args, g), lines); return out(lines.map((l, i) => re.test(l) ? `${i + 1}: ${cut(l)}` : null).filter(Boolean).slice(0, 300).join('\n') || '[kr] no matching lines', 'show', 0); }
  const rg = args.find((a) => /^\d|^-\d/.test(a));
  const [a, b] = parseRange(rg, lines.length) || [1, Math.min(lines.length, 400)];
  out(lines.slice(a - 1, b).map((l, i) => `${a + i}: ${cut(l)}`).join('\n') + (b < lines.length ? `\n[kr] ${lines.length} lines in all; ask for a range to see more` : ''), 'show', 0);
}

// gain: what was taken off output the agent would otherwise have read. Commands with no such comparison are only counted.
function cmdGain() {
  const bill = require('./bill.js'), rows = (() => { try { return fs.readFileSync(path.join(STATE, 'ledger.jsonl'), 'utf8').split('\n').flatMap((l) => { try { const r = JSON.parse(l); return r && r.kind ? [r] : []; } catch { return []; } }); } catch { return []; } })();
  const say = { hook: 'hook, outputs it trimmed', run: 'kr run', filter: 'kr filter', 'cache-miss': 'kr cache, first runs', grep: 'kr grep' }, by = {}, plain = {}; for (const r of rows) { const f = bill.fair(r); if (!f && r.kind in say) continue; if (!f) { plain[r.kind] = (plain[r.kind] || 0) + 1; continue; } const k = by[r.kind] || (by[r.kind] = { n: 0, before: 0, after: 0 }); k.n++; k.before += f.before; k.after += f.after; }
  const K = (n) => (Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : Math.round(n / 1e3) + 'k').padStart(6);
  const lines = []; let sum = 0; for (const k of Object.keys(say)) if (by[k]) { const v = by[k]; sum += v.before - v.after; lines.push(`${say[k].padEnd(25)} ${String(v.n).padStart(5)} times  ${K(v.before)} -> ${K(v.after)} chars`); }
  lines.unshift(rows.length ? `[kr] about ${Math.round(sum / bill.CPT / 1e3)}k tokens less to read (chars / ${bill.CPT}, each trim counted once). Compared with the output as the terminal would have shown it, at most ${bill.SHOWN / 1e3}k chars a call:` : '[kr] nothing recorded yet');
  const s = bill.hookShare(rows, path.join(STATE, 'audit-cache.json')); if (rows.length) lines.push(s ? `The hook took off ${s.pct}% of ALL terminal output (${K(s.saved).trim()} of ${K(s.all).trim()} chars, ${s.from} to ${s.to}, from the last kr audit).` : 'Share of ALL terminal output: not known. kr audit counts it from the transcripts (the first run takes minutes), then it stands here.');
  const p = Object.entries(plain).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', '); if (p) lines.push(`Only counted, because nobody knows what would have been read instead: ${p}.`);
  console.log(lines.join('\n'));
}

function cmdReset(args) {
  // Forget what a session has seen (after a compact or clear): `kr reset <session-id-prefix>`. --copies deletes the saved outputs, --all does both.
  mkdirs();
  const p = (args[0] || '').replace(/[^\w.-]/g, '_');
  const all = args.includes('--all');
  if (!p && !all) throw new Error('usage: kr reset <session-id> | --copies | --all');
  if (all || args.includes('--copies')) { let n = 0; for (const f of fs.readdirSync(LOGS)) { fs.rmSync(path.join(LOGS, f), { force: true }); if (f.endsWith('.log')) n++; } console.log(`[kr] deleted ${n} saved outputs`); if (!all) return; }
  let n = 0; for (const f of fs.readdirSync(SESS)) if (all || f.startsWith(p)) { fs.rmSync(path.join(SESS, f), { force: true }); n++; }
  console.log(`[kr] forgot ${n} files`);
}

const HELP = `kr: terminal commands that give the same facts in fewer tokens.
  kr def <name>[,<name>] [paths]                 the whole definition + every place it is used (instead of grep, read, grep)
  kr def <name> --up 2                           the same, and who uses its users; tests apart
  kr map [folder|file]                           how a project hangs together: parts, what uses what, the most used names; or one file's neighbours
  kr map --changed[=<commit>]                    what you changed, who uses it, which tests reach it, what is gone but still used
  kr read <file> [120-180|-40]... [<file> ...]   numbered lines, long lines cut; several files and ranges in one call; big files: outline + top (--full, --raw)
  kr calls <name> [paths]                        every call of a function with its arguments, one line each
  kr outline <file>...                           functions, classes, routes, tests, headings with first and last line (read only what you need next)
  kr strings <file|folder>... [--min 12]         every text in the code with its line, comments left out
  kr at <file> <line>[:col] [--around 3]        one long line as statements, the one at that column marked
  kr grep <pattern> [paths] [rg flags] [--body]  ripgrep grouped by file, capped; full result saved. --body: the whole function round each match
  kr log <file|-> [--grep re] [--tail 40] [--shape]  problems once with ×N + culprit frame, then the last lines; --shape: line patterns by count. Also Laravel, PHP and access logs (--ips), and ssh host "cat x.log" | kr log -
  kr run [--kind k] -- <command>                 run a command; noise removed, head/tail/errors kept, exit code kept, full output saved
  cmd 2>&1 | kr filter [--kind k]                same, for a pipe (kinds: ffmpeg ue npm pip composer artisan phpunit)
  kr show <id|last> [120-180] [--grep re]        open the full output a command saved
  kr cache [--dep src,test] [--fresh] -- <cmd>   same command on unchanged files: the saved result at once (deterministic tests only)
  kr wait <file> [--for re] [--gone] [--timeout s]  wait up to 170 s for a file, a word in it, or a lock to go (says who holds it); then its last lines (give the Bash tool timeout 180000)
  kr gain                                        what kr saved so far
  kr audit                                       your whole bill at list prices, and what the terminal took off it
  kr reset <session>|--copies|--all              forget what a session has seen; --copies: delete the saved outputs (kept 3 days at most); --all: both`;

const [cmd, ...given] = process.argv.slice(2);
// /d/x/y from Git Bash is D:/x/y for Windows, and a path with spaces that lost its quotes is put together again. Only when that path is there.
function tidyPaths(a) {
  const real = (x) => { if (fs.existsSync(x)) return x; const m = process.platform === 'win32' && /^\/([a-z])(\/.*)$/i.exec(x), w = m ? `${m[1].toUpperCase()}:${m[2]}` : /^~[\\/]/.test(x) && path.join(require('os').homedir(), x.slice(2)); return w && fs.existsSync(w) ? w : null; }, res = [];
  for (let i = 0; i < a.length; i++) { let hit = a[i].length > 1 && a[i][0] !== '-' ? real(a[i]) : null; if (!hit && a[i][0] !== '-') for (let j = i + 1; j < a.length && j < i + 6 && a[j][0] !== '-'; j++) { const t = a.slice(i, j + 1).join(' '); hit = /[\\/]/.test(t) && real(t); if (hit) { i = j; break; } } res.push(hit || a[i]); }
  return res;
}
const first = /^(read|outline|at|log|wait|strings|map)$/.test(cmd) ? 0 : /^(def|calls|grep)$/.test(cmd) ? 1 : Infinity, args = require.main === module ? [...given.slice(0, first).map((a) => sys().unmsys(a)), ...tidyPaths(given.slice(first))] : given;
const table = { map: cmdMap, strings: cmdStrings, def: cmdDef, calls: cmdCalls, at: cmdAt, cache: cmdCache, wait: cmdWait, read: cmdRead, outline: cmdOutline, grep: cmdGrep, log: cmdLog, run: cmdRun, filter: cmdFilter, show: cmdShow, gain: cmdGain, reset: cmdReset, audit: (a) => require('./audit.js').main(a) }; // audit loads only when asked: the hook requires this file on every call
const fail = (e) => { process.stderr.write(`[kr] ${e.message}\n`); process.exitCode = 2; };
if (require.main === module) {
  process.stdout.on('error', (e) => { if (e.code === 'EPIPE' || e.code === 'EOF') process.exit(); throw e; }); // `kr grep x | head -3` closes the pipe early; Node 18 on Windows calls that EOF
  try {
    if (!table[cmd]) { console.log(HELP); process.exitCode = cmd && cmd !== 'help' && cmd !== '--help' ? 2 : 0; }
    else Promise.resolve(table[cmd](args)).catch(fail);
  } catch (e) { fail(e); }
}
module.exports = { missing, blockAt, clean, collapse, squeeze, cut, parseRange, outline, filterText, guessKind, shape, saveLog, IMPORTANT, STATE, SESS, ledger };
