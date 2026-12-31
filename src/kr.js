#!/usr/bin/env node
// kr: terminal commands that give an AI agent the same facts in fewer tokens.
// Commands: read, def, calls, outline, at, grep, log, run, filter, show, gain, audit, reset. `kr help` lists them.
// Zero dependencies (Node 18+). State lives in ../state.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');

const HOME = path.resolve(__dirname, '..');
const STATE = process.env.KR_STATE || path.join(HOME, 'state');
const LOGS = path.join(STATE, 'logs'), SESS = path.join(STATE, 'sessions');
const WIDTH = +process.env.KR_WIDTH || 400;      // longer lines are cut, with a marker
const BIG_FILE = 600;                            // a whole-file read above this many lines shows outline + head
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex').slice(0, 12);
const mkdirs = () => { for (const d of [LOGS, SESS]) fs.mkdirSync(d, { recursive: true }); };

// ---------- shared helpers ----------
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
function clean(s) {
  // Strip colours, keep only the last redraw of \r progress lines, unify newlines.
  return s.replace(ANSI, '').replace(/\r\n/g, '\n').split('\n').map((l) => l.includes('\r') ? l.split('\r').filter(Boolean).pop() || '' : l).join('\n');
}
const cut = (l, w = WIDTH) => l.length > w ? l.slice(0, w) + ` …[+${l.length - w} chars]` : l;
// Lines that differ only in numbers, times, hex, paths' digits count as "the same kind".
const shape = (l) => l.replace(/0x[0-9a-f]+/gi, '#').replace(/\d+([.:,]\d+)*/g, '#').replace(/\s+/g, ' ').trim();
const IMPORTANT = /\b(error|errors|fatal|exception|traceback|failed|failure|fail|panic|assert|cannot|could not|not found|denied|warning|warn|undefined|segfault|crash)\b|^\s*at\s|^E\s/i;

function saveLog(text, label) {
  mkdirs();
  const id = md5(text + Date.now()).slice(0, 6);
  fs.writeFileSync(path.join(LOGS, id + '.log'), (label ? `# ${label}\n` : '') + text);
  fs.writeFileSync(path.join(LOGS, 'last'), id);
  // Keep the 200 newest logs.
  const all = fs.readdirSync(LOGS).filter((f) => f.endsWith('.log')).map((f) => [f, fs.statSync(path.join(LOGS, f)).mtimeMs]).sort((a, b) => b[1] - a[1]);
  for (const [f] of all.slice(200)) fs.rmSync(path.join(LOGS, f), { force: true });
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
    const s = shapes ? shape(lines[i]) : null;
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
  const lines = collapse(clean(text).split('\n').map((l) => cut(l)));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length <= head + tail + 20) return lines.join('\n');
  const mid = lines.slice(head, lines.length - tail);
  const imp = mid.map((l, k) => [l, k + head + 1]).filter(([l]) => IMPORTANT.test(l));
  const id = saveLog(orig || text, label);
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

const load = (f) => { const l = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n'); if (l.length > 1 && l[l.length - 1] === '') l.pop(); return l; };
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
    let lines; try { lines = load(file); } catch (e) { if (jobs.length === 1) throw e; res.push(`[kr] ${file}: ${e.code || e.message}`); process.exitCode = 2; continue; }
    const n = lines.length; if (jobs.length > 1) res.push(`[kr] ${file} (${n} lines)`);
    const show = (a, b) => { res.push(...lines.slice(a - 1, b).map((l, k) => raw ? cut(l) : `${a + k}\t${cut(l)}`)); before += lines.slice(a - 1, b).join('\n').length; };
    if (ranges.length) { ranges.forEach((r, i) => { if (i) res.push('…'); show(...parseRange(r, n)); }); continue; }
    if (n <= BIG_FILE || full) { show(1, n); continue; }
    const ol = outline(lines);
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
  /^\s*(public|private|protected|static|internal|override|virtual|final|abstract|sealed|\s)*\s*[\w<>\[\],:*&~ ]+\s+[\w:~]+\s*\([^;]*\)\s*(const)?\s*(override)?\s*\{?\s*$/, // c-like functions
  /^\s*(UCLASS|USTRUCT|UENUM|UFUNCTION|namespace|struct|class)\b/,
  /^\s*(func|static func|signal|class_name|extends)\s+\w+/,                                 // gdscript
  /^\s*[\w-]+\s*\(\)\s*\{/,                                                                 // shell functions
];
const NOT_FN = /^\s*(if|for|while|switch|return|else|catch|do|case|using|#|\/\/|\*|\/\*)/;
// definitions inside one long line (minified-style code): name and column, so `kr at file line:col` can open one
const INNER = /(?:\bfunction\s*\*?\s*([\w$]+)|\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^)]{0,80}\)|[\w$]+)\s*=>|\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s+)?function\b|\bclass\s+([\w$]+))/g;
function outline(lines) {
  const res = [];
  lines.forEach((l, i) => {
    let hit = false; if (!NOT_FN.test(l) || /^#{1,4}\s/.test(l)) for (const re of OUTLINE) if (re.test(l)) { res.push(`${i + 1}\t${cut(l.trim(), 160)}`); hit = true; break; }
    if (l.length > WIDTH) { const names = [...l.matchAll(INNER)].map((m) => `${m[1] || m[2] || m[3] || m[4]}@${m.index + 1}`).slice(hit ? 1 : 0);
      if (names.length) res.push(`${i + 1}\t  [${l.length} cols] ${cut(names.join(' '), 300)}`); }
  });
  return res;
}
function cmdOutline(args) {
  if (!args[0]) throw new Error('usage: kr outline <file>...');
  const res = [];
  for (const f of args) {
    const lines = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n');
    res.push(`[kr] ${f}: ${lines.length} lines`, ...outline(lines));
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
  const lines = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n'), n = +m[1], l = lines[n - 1];
  if (l === undefined) throw new Error(`${f} has ${lines.length} lines`);
  const st = statements(l), col = m[2] ? +m[2] - 1 : 0, k = Math.max(0, st.findIndex(([a, t]) => col >= a && col < a + t.length));
  const res = [`[kr] ${f}:${n}, ${l.length} cols, ${st.length} statements${m[2] ? `; column ${m[2]} is in statement ${k + 1}` : ''}`];
  for (let j = Math.max(0, k - around); j <= Math.min(st.length - 1, k + around); j++) res.push(`${j === k && m[2] ? '>' : ' '} col ${st[j][0] + 1}\t${cut(st[j][1].trim(), 300)}`);
  out(res.join('\n'), 'at', l.length);
}

// The function (or class, or markdown section) around a line, as [first, last] line indexes, by indentation.
// shortcut: a line at column 0 inside a body (a multi-line string) ends the block early; count brackets if that ever hides something.
const MD = /\.(md|markdown)$/i, indent = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
const JS_METHOD = /^\s*(?:(?:async|static|get|set)\s+)*[\w$#]+\s*\([^;]*\)\s*\{\s*$/;
const isHeader = (l) => !NOT_FN.test(l) && (OUTLINE.slice(1).some((re) => re.test(l)) || JS_METHOD.test(l) || /[\w.$]+\s*[=:]\s*(async\s*)?(function\b|(\([^)]*\)|[\w$]+)\s*=>\s*[{(]\s*$)/.test(l));
function blockAt(lines, i, file = '') {
  if (MD.test(file)) {
    const lv = (l) => (l.match(/^(#{1,6})\s/) || ['', ''])[1].length; let a = i; while (a > 0 && !lv(lines[a])) a--;
    const L = lv(lines[a]) || 9; let b = a + 1; while (b < lines.length && !(lv(lines[b]) && lv(lines[b]) <= L)) b++; return [a, b - 1];
  }
  let a = -1; if (isHeader(lines[i])) a = i;
  else for (let k = i, min = lines[i].trim() ? indent(lines[i]) : 999; k >= 0 && min > 0; k--) { if (!lines[k].trim()) continue; const d = indent(lines[k]); if (d < min) { min = d; if (isHeader(lines[k])) { a = k; break; } } }
  if (a < 0) return [Math.max(0, i - 4), Math.min(lines.length - 1, i + 6)];
  const base = indent(lines[a]); let b = a;
  for (let k = a + 1; k < lines.length; k++) { const l = lines[k], t = l.trim(); if (!t) continue;
    if (indent(l) > base || /^#\s*(if|ifdef|ifndef|else|elif|endif|pragma|define|region|endregion)\b/.test(t) || /^(public|private|protected)\s*:/.test(t)) { b = k; continue; }
    if (/^[{)\]]/.test(t)) { b = k; continue; }
    if (/^(\}|end\b)/.test(t)) b = k; break; }
  return [a, b];
}
const BLOCK = 90; // a longer block shows its first line and the part round the match
const near = (l, col) => l.length <= WIDTH ? l : `${col > 60 ? `…[${col - 60}] ` : ''}${l.slice(Math.max(0, col - 60), col + 540)}${l.length > col + 540 ? ` …[+${l.length - col - 540} chars]` : ''}`;
// hits: [{file, n (1-based), col}] -> printed blocks; returns the hits that did not fit
function printBlocks(res, hits, { blocks = 6, total = 260 } = {}) {
  const files = new Map(), left = []; let used = 0, shown = 0, done = null, head = '';
  for (const h of hits) {
    if (!files.has(h.file)) { try { files.set(h.file, load(h.file)); } catch { files.set(h.file, null); } }
    const L = files.get(h.file); if (!L || h.n > L.length) { left.push(h); continue; }
    if (done && done.file === h.file && h.n - 1 >= done.a && h.n - 1 <= done.b) continue;
    let [a, b] = blockAt(L, h.n - 1, h.file), top = -1; if (b - a >= BLOCK) { top = a; a = Math.max(a, h.n - 1 - 12); b = Math.min(b, h.n - 1 + 24); if (a === top) top = -1; }
    if (shown >= blocks || used + b - a > total) { left.push(h); continue; }
    if (head !== h.file) res.push(head = h.file); else res.push('  …'); if (top >= 0) res.push(`  ${top + 1}\t${cut(L[top], 200)}`, '  …');
    const cols = new Map(hits.filter((x) => x.file === h.file).map((x) => [x.n - 1, x.col || 0]));
    for (let k = a; k <= b; k++) res.push(`${cols.has(k) ? '>' : ' '} ${k + 1}\t${near(L[k], cols.get(k) || 0)}`);
    used += b - a + 1; shown++; done = { file: h.file, a, b };
  }
  return left;
}
function rgLines(args) { // [{file, n, col, text}]
  const r = cp.spawnSync('rg', ['--line-number', '--column', '--with-filename', '--no-heading', '--color', 'never', '--null', '--sort', 'path', ...args], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw new Error('ripgrep (rg) is not on PATH'); if (r.status === 2 && !r.stdout) throw new Error(r.stderr.trim());
  return r.stdout.split('\n').flatMap((l) => { const m = l.match(/^([^\0]*)\0(\d+):(\d+):(.*)$/); return m ? [{ file: m[1].replace(/\\/g, '/').replace(/^\.\//, ''), n: +m[2], col: +m[3] - 1, text: m[4].replace(/\r$/, '') }] : []; });
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const usage = (hits, res, max = 25) => { const by = new Map(); for (const h of hits) { if (!by.has(h.file)) by.set(h.file, []); by.get(h.file).push(h.n); }
  const all = [...by].map(([f, ns]) => `${f}:${[...new Set(ns)].slice(0, 12).join(',')}${ns.length > 12 ? '…' : ''}`); if (all.length) res.push(`[kr] also in: ${all.slice(0, max).join('  ')}${all.length > max ? `  … +${all.length - max} files` : ''}`); };

// def: where a name is defined, with the whole body, and where it is used. One call instead of grep, read, grep.
function cmdDef(args) {
  const name = args[0], paths = args.slice(1); if (!name) throw new Error('usage: kr def <name> [paths] [-g "*.cpp"]');
  const N = esc(name.split(/::|[.:]/).pop()), is = [
    new RegExp(`\\b(function\\s*\\*?|class|struct|enum(\\s+class)?|interface|type|def|func|fn|trait|signal|namespace)\\s+(\\w+_API\\s+)?([\\w$]+(::|[.:]))*${N}(?![\\w$])(?!\\s*;)`),
    new RegExp(`\\b(const|let|var|local)\\s+${N}\\s*=`), new RegExp(`(^|[\\s;{(,.])${N}\\s*[=:]\\s*(async\\s*)?(function\\b|(\\([^)]*\\)|[\\w$]+)\\s*=>)`),
    new RegExp(`^\\s*(async\\s+|static\\s+|get\\s+|set\\s+)*${N}\\s*\\([^;]*\\)\\s*\\{`), new RegExp(`^\\s*${N}\\s*\\(\\)\\s*\\{`)];
  const c = new RegExp(`^(?!\\s*(return|new|else|await|throw|delete|case|goto|echo)\\b)\\s*[\\w<>,:*&\\[\\]~ ]*[\\w>*&\\]]\\s+[*&]?(\\w+::)*~?${N}\\s*\\([^;=]*$`), ctor = new RegExp(`^\\s*(\\w+::)+~?${N}\\s*\\([^;]*$`);
  const flags = [], where = []; for (let i = 0; i < paths.length; i++) if (paths[i].startsWith('-')) { flags.push(paths[i]); if (/^-(g|t|T)$/.test(paths[i])) flags.push(paths[++i]); } else where.push(paths[i]);
  const hits = rgLines([...flags, '-e', `(^|[^\\w$])${N}($|[^\\w$])`, '--', ...(where.length ? where : ['.'])]);
  if (!hits.length) { out(`[kr] ${name}: not found`, 'def', 0); process.exitCode = 1; return; }
  const code = (h) => !/^\s*(\/\/|\*|#(?!\w)|--)/.test(h.text), defs = hits.filter((h) => !MD.test(h.file) && code(h) && (is.some((re) => { const m = re.exec(h.text); if (m) h.col = m.index; return m; }) || c.test(h.text) || ctor.test(h.text)));
  const res = [], D = new Set(defs); let rest = [];
  if (defs.length) { rest = printBlocks(res, defs); if (rest.length) res.push(`[kr] ${rest.length} more definitions: ${rest.slice(0, 10).map((h) => `${h.file}:${h.n}`).join('  ')}`); } else res.push(`[kr] no definition of ${name} recognised`);
  usage(hits.filter((h) => !D.has(h)), res); out(res.join('\n'), 'def', 0);
}

// calls: every call of a function with its arguments, one line each.
function cmdCalls(args) {
  const [name, ...rest] = args; if (!name) throw new Error('usage: kr calls <name> [paths] [-g "*.js"]   (name may be app.notify)');
  const re = new RegExp(`(?<![\\w$])${esc(name)}\\s*\\(`, 'g'), paths = rest.some((a, i) => !a.startsWith('-') && !/^-(g|t|T)$/.test(rest[i - 1] || '')) ? rest : [...rest, '.'];
  const res = []; for (const h of rgLines(['-F', '-e', name, ...paths])) for (const m of h.text.matchAll(re)) {
    if (/\b(function|def|func)\s+$/.test(h.text.slice(0, m.index))) continue; let i = m.index + m[0].length, d = 1, q = ''; const a = i;
    for (; i < h.text.length && d; i++) { const ch = h.text[i]; if (q) { if (ch === '\\') i++; else if (ch === q) q = ''; } else if (ch === '"' || ch === "'" || ch === '`') q = ch; else if ('([{'.includes(ch)) d++; else if (')]}'.includes(ch)) d--; }
    res.push(`${h.file}:${h.n}\t${cut(h.text.slice(a, d ? i : i - 1).trim(), 160)}${d ? ' …' : ''}`); }
  if (!res.length) { out(`[kr] no calls of ${name}`, 'calls', 0); process.exitCode = 1; return; }
  const max = 200, n = res.length; if (n > max) { const id = saveLog(res.join('\n'), 'kr calls ' + args.join(' ')); res.length = max; res.push(`[kr] ${n - max} more. Full: kr show ${id}`); }
  out(res.join('\n'), 'calls', 0);
}

// grep: ripgrep, grouped by file, capped per file and in total; the full result is saved.
function cmdGrep(args) {
  let perFile = 8, total = 120; const rest = [];
  if (args.includes('--body')) { // the whole function round each match
    const a = args.filter((x) => x !== '--body'), hits = rgLines(a), res = []; if (!hits.length) { out('[kr] no matches', 'grep', 0); process.exitCode = 1; return; }
    usage(printBlocks(res, hits), res); return out(res.join('\n'), 'grep', 0);
  }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--per-file') perFile = +args[++i]; else if (args[i] === '--max') total = +args[++i]; else rest.push(args[i]);
  }
  if (!rest.length) throw new Error('usage: kr grep <pattern> [paths] [rg flags: -i -F -w -g "*.cpp" -C 2] [--per-file 8] [--max 120] [--body]');
  const r = cp.spawnSync('rg', ['--line-number', '--no-heading', '--color', 'never', '--max-columns', '300', '--max-columns-preview', ...rest], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw new Error('ripgrep (rg) is not on PATH');
  if (r.status === 2 && !r.stdout) { process.stderr.write(r.stderr); process.exitCode = 2; return; }
  const raw = r.stdout.replace(/\r\n/g, '\n').trimEnd();
  if (!raw) { out('[kr] no matches', 'grep', 0); process.exitCode = 1; return; }
  const by = new Map();
  for (const l of raw.split('\n')) {
    const m = l.match(/^(.*?)[:-](\d+)[:-](.*)$/);
    const [f, n, t] = m ? [m[1], m[2], m[3]] : ['', '', l];
    if (!by.has(f)) by.set(f, []); by.get(f).push(n ? `  ${n}: ${cut(t.trim(), 220)}` : cut(l, 220));
  }
  const res = []; let shown = 0, hidden = 0; const hiddenFiles = [];
  for (const [f, ls] of by) {
    if (shown >= total) { hidden += ls.length; hiddenFiles.push(`${f} (${ls.length})`); continue; }
    res.push(f || '(stdin)');
    const take = Math.min(ls.length, perFile, total - shown);
    res.push(...ls.slice(0, take)); shown += take;
    if (ls.length > take) { res.push(`  [kr] +${ls.length - take} more in this file`); hidden += ls.length - take; }
  }
  const matches = raw.split('\n').length;
  if (hidden) {
    const id = saveLog(raw, 'kr grep ' + rest.join(' '));
    res.push(`[kr] ${matches} matches in ${by.size} files, ${hidden} not shown. Full: kr show ${id}  (or narrow with -g / a path)`);
    if (hiddenFiles.length) res.push(`[kr] files not shown: ${hiddenFiles.slice(0, 30).join(', ')}${hiddenFiles.length > 30 ? ', …' : ''}`);
  } else if (by.size > 1) res.push(`[kr] ${matches} matches in ${by.size} files`);
  out(res.join('\n'), 'grep', raw.length);
}

// log: what went wrong and what happened last, for game logs (Unreal, Godot), build logs, any text log.
// An error header plus its indented stack trace is one block; a block is counted by the frame and exception that name the culprit.
const LOG_PREFIX = [/^\[\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d:\d+\]\[\s*\d+\]/, /^\[\d\d-\d\d-\d\d \d\d:\d\d:\d\d\.\d+\]\s*/, /^\[?\d\d:\d\d:\d\d(\.\d+)?\]?\s*/];
function shortPath(s) {
  return s.replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+[\\/]/gi, '~/')
    .replace(/(~\/)([^\s"']*)/g, (m, a, b) => a + b.replace(/\\/g, '/'));
}
const FRAME_NOISE = /^\s*(at\s+)?(java\.base\/|java\.|jdk\.|sun\.)/;
// Count by the text before the first quote, so the same problem with two names is one problem.
function logKey(s) { const q = s.indexOf('"'); return shape((q > 0 ? s.slice(0, q) : s).replace(/\bf:\d+/g, '')); }
function cmdLog(args) {
  let tail = 40, grep = null, shapes = false; const rest = [];
  for (let i = 0; i < args.length; i++) { if (args[i] === '--tail') tail = +args[++i]; else if (args[i] === '--grep') grep = new RegExp(args[++i], 'i'); else if (args[i] === '--shape') shapes = true; else rest.push(args[i]); }
  const text = rest[0] && rest[0] !== '-' ? fs.readFileSync(rest[0], 'utf8') : fs.readFileSync(0, 'utf8');
  const lines = clean(text).split('\n').map((l) => { for (const re of LOG_PREFIX) l = l.replace(re, ''); return shortPath(l); });
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const res = [`[kr] ${rest[0] ? shortPath(rest[0]) : 'stdin'}: ${lines.length} lines`];
  if (shapes) { // the shape of the whole log: digits become N, most common first
    const c = new Map(); for (const l of lines) { if (/^\s*(-{3,}|STACK TRACE|Stack trace:)\s*$/.test(l) || FRAME_NOISE.test(l)) continue; const k = l.replace(/\d+/g, 'N').trim(); if (k) c.set(k, (c.get(k) || 0) + 1); }
    res.push(...[...c].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, n]) => `${String(n).padStart(6)}  ${cut(k, 200)}`));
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
  const gs = [...groups.values()].sort((x, y) => x.first - y.first);
  res[0] += `, ${gs.length} distinct ${grep ? 'matches' : 'problems'}`;
  for (const g of gs.slice(0, 60)) {
    const names = g.pos.reduce((best, set) => (set.size > (best ? best.size : 1) ? set : best), null); // the quoted part that varies
    res.push(`${g.first}${g.n > 1 ? ` (×${g.n}, last ${g.last})` : ''}: ${g.text}${names ? `  [names: ${[...names].slice(0, 12).join(', ')}${names.size > 12 ? ', …' : ''}]` : ''}`);
    if (g.frame) res.push(`    at ${g.frame}`);
    if (g.exc) res.push(`    ${g.exc}`);
  }
  if (gs.length > 60) res.push(`[kr] … ${gs.length - 60} more distinct lines; narrow with --grep`);
  res.push(`[kr] — last ${tail} lines`, ...collapse((tail > 0 ? lines.slice(-tail) : []).map((l) => cut(l))));
  out(res.join('\n'), 'log', text.length);
}

// Per-tool noise removal before squeezing.
const KINDS = {
  ffmpeg: (ls) => ls.filter((l) => !/^\s*(built with|configuration:|lib\w+\s+\d|Copyright|ffmpeg version|ffprobe version)/.test(l) && !/^(frame|size)=\s*\S+.*(time|speed)=/.test(l) || l === ls[ls.length - 1]),
  ue: (ls) => ls.filter((l) => !/^\s*\[\d+\/\d+\]\s+(Compile|Link|Resource)\b/.test(l) || IMPORTANT.test(l)),
  npm: (ls) => ls.filter((l) => !/^(npm (WARN deprecated|notice|fund)|\s*\d+ packages? (are|is) looking for funding|\s*run `npm fund`|added \d+ packages, and audited)/i.test(l) || /added|removed|changed/.test(l) && !/funding/.test(l)),
  pip: (ls) => ls.filter((l) => !/^\s*(Requirement already satisfied|Collecting|Downloading|Using cached|━|Obtaining)/.test(l)),
  git: (ls) => ls,
};
function guessKind(cmd) {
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
  return squeeze(ls.join('\n'), { label, orig: text });
}
function cmdFilter(args) {
  const k = args.indexOf('--kind'); const kind = k >= 0 ? args[k + 1] : null;
  const text = fs.readFileSync(0, 'utf8');
  out(filterText(text, kind, 'filter ' + (kind || '')), 'filter', text.length);
}
// One argument is a whole shell command; several are one command's words, so words with spaces or signs get their quotes back.
const joinArgs = (a) => a.length < 2 ? a.join('') : a.map((w) => /^[\w@%+=:,.\/-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`).join(' ');
const noShell = (r, shell) => { if (r.error) throw new Error(`cannot start ${shell}: ${r.error.code || r.error.message}. Set KR_SHELL to a bash or sh.`); };
function cmdRun(args) {
  const dd = args.indexOf('--'); let kind = null;
  const k = args.indexOf('--kind'); if (k >= 0 && (dd < 0 || k < dd)) kind = args[k + 1];
  const cmd = joinArgs(dd >= 0 ? args.slice(dd + 1) : args.filter((a, i) => k < 0 || (i !== k && i !== k + 1)));
  if (!cmd) throw new Error('usage: kr run [--kind ffmpeg|ue|npm|pip|git] -- <command>');
  const shell = process.env.KR_SHELL || (process.platform === 'win32' ? 'bash' : '/bin/sh');
  const r = cp.spawnSync(shell, ['-c', cmd + ' 2>&1'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['inherit', 'pipe', 'pipe'] });
  noShell(r, shell); const text = (r.stdout || '') + (r.stderr || '');
  const body = filterText(text, kind || guessKind(cmd), 'kr run ' + cmd);
  out(body + (r.status ? `\n[kr] exit code ${r.status}` : ''), 'run', text.length);
  process.exitCode = r.status == null ? 1 : r.status;
}

// cache: a deterministic test or sim run again on unchanged code gives the saved result at once.
// The key is the command, the folder, node's version and every file (path, size, time) under the --dep folders.
// Only for runs whose result depends on nothing else: not for timings, browsers, the clock or the network.
function fingerprint(dirs) {
  const h = crypto.createHash('md5'); let n = 0;
  const walk = (d) => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else { const st = fs.statSync(p); h.update(p + '|' + st.size + '|' + st.mtimeMs + '\n'); n++; }
    } };
  for (const d of dirs) walk(path.resolve(d));
  return [h.digest('hex'), n];
}
function cmdCache(args) {
  const dd = args.indexOf('--'); if (dd < 0) throw new Error('usage: kr cache [--dep src,test] [--fresh] -- <command>');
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
  const shell = process.env.KR_SHELL || (process.platform === 'win32' ? 'bash' : '/bin/sh');
  const t0 = Date.now();
  const r = cp.spawnSync(shell, ['-c', cmd + ' 2>&1'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['inherit', 'pipe', 'pipe'] });
  noShell(r, shell); const text = (r.stdout || '') + (r.stderr || ''), code = r.status == null ? 1 : r.status, ms = Date.now() - t0;
  // Only a finished run is kept; a timeout or kill is not a result.
  if (r.signal == null && code !== 124 && code !== 75) fs.writeFileSync(f, JSON.stringify({ cmd, at: t0, ms, code, out: text }));
  out(filterText(text, guessKind(cmd), 'kr cache ' + cmd) + `\n[kr] took ${(ms / 1000).toFixed(1)} s, exit ${code}${code ? '' : ', result kept'}`, 'cache-miss', text.length);
  process.exitCode = code;
}

// wait: one call that waits for a file, a word in a file, or a lock folder to go, then shows the end of the file.
// Replaces sleep/until/for polling loops. Exit 0 when it happened or when it is still waiting (the text says which), 124 when a --timeout the caller gave ran out.
// 170 s by default: Claude Code cuts a subagent's command at 180 s, and its prompt cache dies after 5 minutes, which costs about 20 more calls.
function cmdWait(args) {
  let own = false, file = null, re = null, gone = false, timeout = 170, tail = 15;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--for') re = new RegExp(args[++i], 'i'); else if (args[i] === '--gone') gone = true;
    else if (args[i] === '--timeout') { timeout = +args[++i]; own = true; } else if (args[i] === '--tail') tail = +args[++i]; else file = args[i];
  }
  if (!file) throw new Error('usage: kr wait <file> [--for "ended with|FAILED"] [--gone] [--timeout 170] [--tail 15]');
  const t0 = Date.now(), sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const done = () => { const ex = fs.existsSync(file); if (gone) return !ex; if (!ex) return false; if (!re) return true;
    try { return fs.statSync(file).isFile() && re.test(fs.readFileSync(file, 'utf8')); } catch { return false; } };
  let ok; while (!(ok = done()) && Date.now() - t0 < timeout * 1000) sleep(1000);
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  let body = ''; try { if (fs.statSync(file).isFile()) { const ls = clean(fs.readFileSync(file, 'utf8')).trimEnd().split('\n'); body = collapse(ls.slice(-tail).map((l) => cut(l))).join('\n'); } } catch { /* gone or a folder */ }
  out(`[kr] ${ok ? 'done' : 'still waiting'} after ${secs} s: ${file}${re ? ' ' + re : ''}${gone ? (ok ? ' is gone' : ' is still there') : ''}` + (ok ? '' : `\n[kr] Call the same command again, in a new message.${own ? '' : ' It stops at 170 s because a subagent\'s cache dies after 5 minutes; a main session may pass --timeout 540.'}`) + (body ? '\n' + body : ''), 'wait', 0);
  process.exitCode = ok || !own ? 0 : 124;
}

function cmdShow(args) {
  let id = args[0]; if (!id) throw new Error('usage: kr show <id|last> [120-180] [--grep re]');
  if (id === 'last') id = fs.readFileSync(path.join(LOGS, 'last'), 'utf8').trim();
  const lines = fs.readFileSync(path.join(LOGS, id.replace(/\W/g, '') + '.log'), 'utf8').split('\n');
  const g = args.indexOf('--grep');
  if (g >= 0) { const re = new RegExp(args[g + 1], 'i'); return out(lines.map((l, i) => re.test(l) ? `${i + 1}: ${cut(l)}` : null).filter(Boolean).slice(0, 300).join('\n') || '[kr] no matching lines', 'show', 0); }
  const rg = args.find((a) => /^\d|^-\d/.test(a));
  const [a, b] = parseRange(rg, lines.length) || [1, Math.min(lines.length, 400)];
  out(lines.slice(a - 1, b).map((l, i) => `${a + i}: ${cut(l)}`).join('\n') + (b < lines.length ? `\n[kr] ${lines.length} lines in all; ask for a range to see more` : ''), 'show', 0);
}

function cmdGain() {
  let rows = []; try { rows = fs.readFileSync(path.join(STATE, 'ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { /* none yet */ }
  const by = {};
  for (const r of rows) { const k = by[r.kind] || (by[r.kind] = { n: 0, before: 0, after: 0 }); k.n++; k.before += r.before || 0; k.after += r.after || 0; }
  const lines = ['kind        calls  before→after (chars)  saved'];
  let B = 0, A = 0;
  for (const [k, v] of Object.entries(by)) { if (!v.before) { lines.push(`${k.padEnd(11)} ${String(v.n).padStart(5)}  (no baseline)`); continue; } B += v.before; A += v.after; lines.push(`${k.padEnd(11)} ${String(v.n).padStart(5)}  ${v.before}→${v.after}  ${(100 - 100 * v.after / v.before).toFixed(0)}%`); }
  lines.push(`total saved: ${B - A} chars (~${((B - A) / require("./bill.js").CPT) | 0} tokens), ${B ? (100 - 100 * A / B).toFixed(0) : 0}%`);
  console.log(lines.join('\n'));
}

function cmdReset(args) {
  // Forget what a session has seen (after a compact or clear). `kr reset <session-id-prefix>` or all with --all.
  mkdirs();
  const p = (args[0] || '').replace(/[^\w.-]/g, '_');
  const all = args.includes('--all');
  if (!p && !all) throw new Error('usage: kr reset <session-id> | --all');
  let n = 0; for (const f of fs.readdirSync(SESS)) if (all || f.startsWith(p)) { fs.rmSync(path.join(SESS, f), { force: true }); n++; }
  console.log(`[kr] forgot ${n} files`);
}

const HELP = `kr: terminal commands that give the same facts in fewer tokens.
  kr def <name> [paths]                          the whole definition + every place it is used (instead of grep, read, grep)
  kr read <file> [120-180|-40]... [<file> ...]   numbered lines, long lines cut; several files and ranges in one call; big files: outline + top (--full, --raw)
  kr calls <name> [paths]                        every call of a function with its arguments, one line each
  kr outline <file>...                           functions, classes, headings with line numbers (read only what you need next)
  kr at <file> <line>[:col] [--around 3]        one long line as statements, the one at that column marked
  kr grep <pattern> [paths] [rg flags] [--body]  ripgrep grouped by file, capped; full result saved. --body: the whole function round each match
  kr log <file|-> [--grep re] [--tail 40] [--shape]  problems once with ×N + culprit frame, then the last lines; --shape: line patterns by count
  kr run [--kind k] -- <command>                 run a command; noise removed, head/tail/errors kept, exit code kept, full output saved
  cmd 2>&1 | kr filter [--kind k]                same, for a pipe (kinds: ffmpeg ue npm pip git)
  kr show <id|last> [120-180] [--grep re]        open the full output a command saved
  kr cache [--dep src,test] [--fresh] -- <cmd>   same command on unchanged files: the saved result at once (deterministic tests only)
  kr wait <file> [--for re] [--gone] [--timeout s]  wait up to 170 s for a file, a word in it, or a lock to go; then its last lines (give the Bash tool timeout 180000)
  kr gain                                        what kr saved so far
  kr audit                                       your whole bill at list prices, and what the terminal took off it
  kr reset <session>|--all                       forget what a session has seen`;

const [cmd, ...args] = process.argv.slice(2);
const table = { def: cmdDef, calls: cmdCalls, at: cmdAt, cache: cmdCache, wait: cmdWait, read: cmdRead, outline: cmdOutline, grep: cmdGrep, log: cmdLog, run: cmdRun, filter: cmdFilter, show: cmdShow, gain: cmdGain, reset: cmdReset, audit: (a) => require('./audit.js').main(a) }; // audit loads only when asked: the hook requires this file on every call
const fail = (e) => { process.stderr.write(`[kr] ${e.message}\n`); process.exitCode = 2; };
if (require.main === module) {
  try {
    if (!table[cmd]) { console.log(HELP); process.exitCode = cmd && cmd !== 'help' && cmd !== '--help' ? 2 : 0; }
    else Promise.resolve(table[cmd](args)).catch(fail);
  } catch (e) { fail(e); }
}
module.exports = { blockAt, clean, collapse, squeeze, cut, parseRange, outline, filterText, guessKind, shape, saveLog, IMPORTANT, STATE, SESS, ledger };
