// Search for kr def, calls and grep. With ripgrep on the PATH it runs that; without it, the plain Node search below gives the same answers.
//   search(args) -> { status, stdout, stderr } in rg's words: 0 found, 1 nothing, 2 error. Loaded only by the commands that search.
// The search knows the flags in SHORT and LONG and says so for any other. Paths come with forward slashes, files in order of their path.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process'), sys = require('./sys.js'), { timed } = require('./limit.js');

function search(args) {
  const rg = sys.which('rg'); if (!rg) return find(args);
  const r = cp.spawnSync(rg, ['--no-config', '--crlf', ...(sys.WIN ? ['--path-separator', '/'] : []), ...args], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error && r.error.code === 'ENOBUFS') throw new Error('over 256 MB of matches: narrow the pattern or the path');
  return r.error ? find(args) : r;
}

// ---------- patterns: rg's (Rust) to JavaScript's ----------
const WIDE = '\\w\\u00aa-\\u00ba\\u00c0-\\u02af\\u0370-\\u1fff\\u3040-\\ud7a3'; // shortcut: letters of most scripts by range, not every one
const SPACE = ' \\t\\r\\f\\v\\u00a0\\u2000-\\u200a\\u3000', POSIX = { alpha: 'a-zA-Z', digit: '0-9', alnum: 'a-zA-Z0-9', upper: 'A-Z', lower: 'a-z', space: SPACE, blank: ' \\t', xdigit: '0-9a-fA-F', punct: '!-\\/:-@\\[-`{-~', word: '\\w' };
function translate(p, W) { // nothing in it may cross a line: the pattern runs over the whole text
  const start = `(?<![${W}])`, end = `(?![${W}])`; let out = '';
  for (let i = 0; i < p.length; i++) { const c = p[i];
    if (c === '\\') { const d = p[++i]; if (d === undefined) throw new Error('the pattern ends in a backslash');
      if (d === 'x' && p[i + 1] === '{') { const e = p.indexOf('}', i); out += '\\u' + p.slice(i + 2, e).padStart(4, '0'); i = e; continue; }
      out += { w: `[${W}]`, W: `[^${W}\\n]`, s: '[^\\S\\n]', D: '[^\\d\\n]', A: '^', z: '$', h: '[ \\t]', '<': start + `(?=[${W}])`, '>': `(?<=[${W}])` + end, b: W === '\\w' ? '\\b' : `(?:(?<=[${W}])${end}|${start}(?=[${W}]))` }[d] || '\\' + d; continue; }
    if (c === '[') { let k = i + 1, s = '['; const not = p[k] === '^'; if (not) { s += '^'; k++; } if (p[k] === ']') { s += '\\]'; k++; }
      for (; k < p.length && p[k] !== ']'; k++) { const m = /^\[:(\w+):\]/.exec(p.slice(k, k + 12));
        if (m && POSIX[m[1]]) { s += POSIX[m[1]]; k += m[0].length - 1; } else if (p[k] === '\\') { const d = p[++k]; s += d === 'w' ? W : d === 's' ? SPACE : '\\' + d; } else s += p[k] === '[' ? '\\[' : p[k]; }
      if (k >= p.length) throw new Error('unclosed [ in the pattern'); out += s + (not ? '\\n]' : ']'); i = k; continue; }
    if (c === '(' && p.startsWith('(?P<', i)) { out += '(?<'; i += 3; continue; }
    out += c; }
  return out;
}
function compile(o) {
  let flags = 'gm', ps = o.patterns; if (o.i || (o.S && !/[A-Z]/.test(ps.join('').replace(/\\./g, '')))) flags += 'i';
  ps = ps.map((p) => o.F ? p : p.replace(/^\(\?([ims]+)\)/, (m, f) => { if (f.includes('i') && !flags.includes('i')) flags += 'i'; return ''; }));
  if (!o.F && ps.some((p) => /\\p\{/i.test(p))) flags += 'u';
  const make = (W) => { const s = ps.map((p) => `(?:${o.F ? p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') : translate(p, W)})`).join('|'); return new RegExp(o.x ? `^(?:${s})$` : o.w ? `(?<![${W}])(?:${s})(?![${W}])` : s, flags); };
  return { ascii: make('\\w'), wide: make(WIDE) };
}

// ---------- which files: .gitignore, .ignore, -g, hidden ----------
function globRe(g) {
  let r = '', deep = 0;
  for (let i = 0; i < g.length; i++) { const c = g[i];
    if (c === '*' && g[i + 1] === '*' && (i === 0 || g[i - 1] === '/') && (i + 2 >= g.length || g[i + 2] === '/')) { if (i + 2 >= g.length) { r += '.+'; i++; } else { r += '(?:.*/)?'; i += 2; } }
    else if (c === '*') { r += '[^/]*'; while (g[i + 1] === '*') i++; } else if (c === '?') r += '[^/]';
    else if (c === '[') { const e = g.indexOf(']', i + 2); if (e < 0) { r += '\\['; continue; } r += '[' + g.slice(i + 1, e).replace(/^!/, '^').replace(/\\(?!.)/g, '\\\\') + ']'; i = e; }
    else if (c === '{') { deep++; r += '(?:'; } else if (c === '}' && deep) { deep--; r += ')'; } else if (c === ',' && deep) r += '|';
    else { const d = c === '\\' && i + 1 < g.length ? g[++i] : c; r += d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); } }
  return r + ')'.repeat(deep);
}
function rule(l, base) { // one line of a .gitignore, or one -g
  l = l.replace(/\r$/, '').replace(/(?<!\\)\s+$/, ''); if (!l || l[0] === '#') return [];
  const not = l[0] === '!'; if (not) l = l.slice(1); const dir = l.endsWith('/'); if (dir) l = l.slice(0, -1); const fixed = l.includes('/'); if (l[0] === '/') l = l.slice(1);
  try { return l ? [{ not, dir, base, re: new RegExp(`^${fixed ? '' : '(?:.*/)?'}${globRe(l)}$`) }] : []; } catch { return []; }
}
const rules = (f, base) => { try { return sys.text(f).split('\n').flatMap((l) => rule(l, base)); } catch { return []; } };
const last = (rs, p, isDir) => { for (let i = rs.length - 1; i >= 0; i--) { const r = rs[i]; if ((isDir || !r.dir) && p.startsWith(r.base) && r.re.test(p.slice(r.base.length))) return r; } return null; };
const slash = sys.WIN ? (p) => p.replace(/\\/g, '/') : (p) => p, under = (d) => d.endsWith('/') ? d : d + '/';
function globalIgnore(cwd) {
  const conf = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'); let f = path.join(conf, 'git', 'ignore');
  for (const c of [path.join(conf, 'git', 'config'), path.join(os.homedir(), '.gitconfig')]) try { const m = /^\s*excludesfile\s*=\s*"?([^"\n]+?)"?\s*$/im.exec(sys.text(c)); if (m) f = m[1].replace(/^~(?=\/)/, os.homedir()); } catch { /* none */ }
  return rules(f, cwd);
}
function enter(c, dir, names) { // what holds from this folder down. A .gitignore counts inside a git repo only, as in rg
  const has = (n) => !names || names.has(n), b = under(dir); let { git, lists: [gi, ex, ig, rg] } = c;
  if (has('.git') && (names || fs.existsSync(b + '.git'))) { git = true; gi = []; ex = rules(b + '.git/info/exclude', b); }
  if (has('.gitignore')) gi = [...gi, ...rules(b + '.gitignore', b)]; if (has('.ignore')) ig = [...ig, ...rules(b + '.ignore', b)]; if (has('.rgignore')) rg = [...rg, ...rules(b + '.rgignore', b)];
  return { git, lists: [gi, ex, ig, rg] };
}
const EXT = { js: 'js cjs mjs jsx vue', ts: 'ts cts mts tsx', php: 'php php3 php4 php5 php7 php8 pht phtml', py: 'py pyi', css: 'css scss', html: 'htm html ejs', json: 'json sarif', md: 'md markdown mdown mdwn mdx mkd mkdn', cpp: 'cpp cc cxx c h hpp hh hxx inl C H', c: 'c h C H cats', cs: 'cs', go: 'go', rust: 'rs', java: 'java jsp jspx properties', kotlin: 'kt kts', swift: 'swift', lua: 'lua', ruby: 'rb rbw rake gemspec', sh: 'sh bash zsh ksh csh tcsh', sql: 'sql psql', yaml: 'yaml yml', toml: 'toml', xml: 'xml xsd xsl xslt dtd xhtml', vue: 'vue', txt: 'txt' };
const typeRules = (t) => { const x = EXT[{ markdown: 'md', csharp: 'cs', typescript: 'ts', python: 'py' }[t] || t]; if (!x) throw new Error(`unknown file type ${t}`); return new RegExp(`\\.(${x.split(' ').join('|')})$`); };

function* files(o, root, shown, errors) {
  const cwd = under(slash(process.cwd())), abs = slash(path.resolve(root)); let st; try { st = fs.statSync(root); } catch (e) { errors.push(`rg: ${root}: ${e.code}`); return; }
  if (!st.isDirectory()) { yield [root, shown, true]; return; } // a file that was named is searched no matter what the rules say
  const globs = o.globs.flatMap((g) => rule(g, cwd)), only = globs.some((g) => !g.not), global = o.noIgnore ? [] : globalIgnore(cwd), types = o.t.map(typeRules), not = o.T.map(typeRules);
  let c = { git: false, lists: [[], [], [], []] }; if (!o.noIgnore) { const up = []; for (let d = path.posix.dirname(abs); ; d = path.posix.dirname(d)) { up.unshift(d); if (d === path.posix.dirname(d) || /^[A-Za-z]:\/?$/.test(d)) break; } for (const d of up) c = enter(c, d); }
  const kept = (p, name, isDir, c) => {
    const g = last(globs, p.startsWith(cwd) ? p : cwd + p, isDir); if (g) return !g.not; if (only && !isDir) return false;
    let white = false; if (!o.noIgnore) { const [gi, ex, ig, rg] = c.lists, r = last(rg, p, isDir) || last(ig, p, isDir) || (c.git && (last(gi, p, isDir) || last(ex, p, isDir) || last(global, p, isDir))) || null; if (r && !r.not) return false; white = !!r; }
    return (white || o.hidden || name[0] !== '.') && (isDir || ((!types.length || types.some((t) => t.test(name))) && !not.some((t) => t.test(name))));
  };
  const walk = function* (dir, show, c) {
    let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { errors.push(`rg: ${show}: ${e.code}`); return; }
    if (!o.noIgnore) c = enter(c, dir, new Set(es.map((e) => e.name)));
    for (const e of es.sort((a, b) => (a.name < b.name ? -1 : 1))) { const isDir = e.isDirectory(); if (!isDir && !e.isFile()) continue; // links are not followed, as in rg
      const p = under(dir) + e.name; if (!kept(p, e.name, isDir, c)) continue; if (isDir) yield* walk(p, show + e.name + '/', c); else yield [p, show + e.name, false]; }
  };
  yield* walk(abs, shown && under(shown), c);
}

// ---------- the search ----------
const SHORT = { i: 'i', F: 'F', w: 'w', x: 'x', v: 'v', c: 'c', l: 'l', o: 'o', S: 'S', s: '', n: 'n', H: 'H', I: 'I', N: 'N', P: '', 0: 'null', e: 1, g: 1, m: 1, A: 1, B: 1, C: 1, t: 1, T: 1, M: 1, j: 1 };
const LONG = { 'ignore-case': 'i', 'fixed-strings': 'F', 'word-regexp': 'w', 'line-regexp': 'x', 'invert-match': 'v', count: 'c', 'files-with-matches': 'l', 'only-matching': 'o', 'smart-case': 'S', 'case-sensitive': '', 'line-number': 'n', 'no-line-number': 'N', 'with-filename': 'H', 'no-filename': 'I', null: 'null', pcre2: '', hidden: 'hidden', 'no-ignore': 'noIgnore', column: 'column', 'no-heading': '', 'max-columns-preview': '', crlf: '', 'no-config': '', 'no-messages': '',
  regexp: 'e=', glob: 'g=', 'max-count': 'm=', 'after-context': 'A=', 'before-context': 'B=', context: 'C=', type: 't=', 'type-not': 'T=', 'max-columns': 'M=', threads: 'j=', color: '=', sort: '=', 'path-separator': '=' };
function options(args) {
  const o = { e: [], globs: [], t: [], T: [], rest: [] }, unknown = (a) => { throw new Error(`ripgrep (rg) is not installed, and kr's own search does not know ${a}`); };
  const value = (k, v, a) => { if (v === undefined) throw new Error(`${a} needs a value`); if (k === 'e' || k === 't' || k === 'T') o[k].push(v); else if (k === 'g') o.globs.push(v); else if (/^[mABCM]$/.test(k)) { if (!/^\d+$/.test(v)) throw new Error(`${a} needs a number`); o[k] = +v; } };
  for (let i = 0; i < args.length; i++) { const a = args[i];
    if (a === '--') { o.rest.push(...args.slice(i + 1)); break; }
    if (a.startsWith('--')) { const [, n, v] = /^--([^=]*)(?:=([\s\S]*))?$/.exec(a), k = LONG[n]; if (k === undefined) unknown(a); if (k.endsWith('=')) value(k.slice(0, -1), v === undefined ? args[++i] : v, a); else if (k) o[k] = true; }
    else if (a[0] === '-' && a.length > 1) for (let j = 1; j < a.length; j++) { const k = SHORT[a[j]]; if (a[j] === 'u') { o.hidden = !!o.noIgnore; o.noIgnore = true; } else if (k === undefined) unknown('-' + a[j]); else if (k === 1) { value(a[j], j + 1 < a.length ? a.slice(j + 1).replace(/^=/, '') : args[++i], '-' + a[j]); break; } else if (k) o[k] = true; }
    else o.rest.push(a); }
  o.patterns = o.e.length ? o.e : [o.rest.shift()]; if (o.patterns[0] === undefined) throw new Error('a pattern is needed');
  return o;
}
const HEAD = Buffer.allocUnsafe(65536);
function bytes(f, named) { // null for a binary file: a NUL near its start, so a big one is not read to the end
  const fd = fs.openSync(f, 'r'); try { const n = fs.readSync(fd, HEAD, 0, HEAD.length, 0), h = HEAD.subarray(0, n); if (!named && h.includes(0) && !(h[0] === 0xff && h[1] === 0xfe) && !(h[0] === 0xfe && h[1] === 0xff)) return null; return n < HEAD.length ? Buffer.from(h) : fs.readFileSync(f); } finally { fs.closeSync(fd); }
}
function find(args) {
  const out = [], errors = []; let found = false;
  try {
    const o = options(args), re = compile(o), roots = o.rest.length ? o.rest : [''], before = o.B ?? o.C ?? 0, after = o.A ?? o.C ?? 0, ctx = before || after;
    let one = roots.length === 1 && roots[0]; if (one) try { one = !fs.statSync(one).isDirectory(); } catch { one = false; }
    const name = o.H || (!o.I && !one), sep = (ch) => (name ? (o.null ? '\0' : ch) : ''), num = o.n || o.column;
    const all = (function* () { for (const root of roots) yield* files(o, root || '.', slash(root), errors); })(), work = function* () { for (const [f, shown, named] of all) { yield;
      let b; try { b = bytes(f, named); if (!b) continue; } catch (e) { errors.push(`rg: ${shown}: ${e.code}`); continue; } // shortcut: a file is read whole, so one over 2 GB (text over 512 MB) is reported and left out
      let text; const wide16 = (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff), nul = wide16 ? -1 : b.indexOf(0); if (nul >= 0 && !named) continue;
      try { text = sys.decode(b); } catch (e) { errors.push(`rg: ${shown}: ${e.code}`); continue; }
      const r = text.length === b.length ? re.ascii : re.wide, line = (a) => { let e = text.indexOf('\n', a); if (e < 0) e = text.length; return [text.slice(a, text[e - 1] === '\r' && e > a ? e - 1 : e), e + 1]; };
      const hits = []; let at = 0, n = 1, pos = 0; // pos: start of line n
      while (pos < text.length && hits.length < (o.l ? 1 : o.m ?? Infinity)) {
        if (!o.v) { r.lastIndex = at; const m = r.exec(text); if (!m) break; for (let e; (e = text.indexOf('\n', pos)) >= 0 && e < m.index; n++) pos = e + 1; if (pos >= text.length) break; }
        const [l, next] = line(pos); r.lastIndex = 0; const m = r.exec(l); if (!!m !== !!o.v) hits.push([n, l, m ? m.index : 0]); at = pos = next; n++; }
      if (!hits.length) continue; found = true; const pre = name ? shown : '';
      if (o.l) { out.push(shown); continue; } if (o.c) { out.push(pre + sep(':') + hits.length); continue; }
      if (nul >= 0) { out.push(`${pre}${name ? ': ' : ''}binary file matches (found "\\0" byte around offset ${nul})`); continue; }
      const put = (n, l, col, ch) => out.push(pre + sep(ch) + (num && !o.N ? n + ch : '') + (o.column && ch === ':' ? Buffer.byteLength(l.slice(0, col)) + 1 + ch : '') + (o.M && l.length > o.M ? l.slice(0, o.M) + ' [... omitted end of long line]' : l));
      if (o.o) { for (const [n, l] of hits) { r.lastIndex = 0; for (const m of l.matchAll(r)) if (m[0]) put(n, m[0], 0, ':'); } continue; }
      if (!ctx) { for (const [n, l, c] of hits) put(n, l, c, ':'); continue; }
      const L = text.split('\n').map((l) => l.replace(/\r$/, '')); if (L[L.length - 1] === '') L.pop(); const is = new Map(hits.map((h) => [h[0], h[2]])); let done = 0; if (out.length) out.push('--');
      hits.forEach(([n], i) => { const a = Math.max(done + 1, n - before), z = Math.min(L.length, n + after, i + 1 < hits.length ? hits[i + 1][0] - 1 : Infinity); if (done && a > done + 1) out.push('--'); for (let k = a; k <= z; k++) put(k, L[k - 1], is.get(k) || 0, is.has(k) ? ':' : '-'); done = Math.max(done, z); });
    } }, run = work();
    // A pattern like (a+)+$ may never end. The limit is set about once a second and not per file, so it costs nothing that can be measured.
    for (let more = true; more;) more = timed(o.patterns.join(' | '), () => { const t = Date.now(); while (Date.now() - t < 1000) if (run.next().done) return false; return true; });
  } catch (e) { errors.push(e instanceof SyntaxError ? `regex parse error: ${e.message}` : `rg: ${e.message}`); }
  return { status: errors.length ? 2 : found ? 0 : 1, stdout: out.length ? out.join('\n') + '\n' : '', stderr: errors.length ? errors.join('\n') + '\n' : '' };
}
module.exports = { search, find };
