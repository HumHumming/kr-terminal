// How a project hangs together, worked out from the files as they are now. Loaded only by `kr map` and `kr def --up`.
// What was read from a file is kept with its size and time; every file is checked on every call and a changed one is read again, so there is
// nothing to refresh. Links go by name, as in a search, not by types as in a compiler: a name with many definitions links nothing.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const blocks = require('./blocks.js'), sys = require('./sys.js');
const VERSION = 11, MAX_FILES = 6000, MAX_SIZE = 1.5e6;
const TEST = /(^|\/)(tests?|specs?|__tests__)\/|[._-](test|spec)s?\.\w+$|(^|\/)test_[^/]*\.py$|Tests?\.(php|java|cs|kt|cpp|cc|h|swift)$|(^|\/)(self)?test[^/]*\.\w+$/i;
// Methods of every language's own lists, texts and streams: x.push() says nothing about a push() in the project.
const COMMON = new Set('add all any append apply at bind call catch clear clone close concat contains copy count create delete each empty end entries equals error every exec exists exit fill filter find first flush format forEach from get has includes index indexOf init insert is isEmpty items join keys last length list load log make map match max merge min name next now num off on open parse pop post print push put query range read reduce remove render replace reset resolve run save search send set show size slice some sort split start stop sum test text then toString trim type update value values where with write'.split(' '));

const TYPES = /^(u?int\d*(_t)?|s?byte|bool(ean)?|float\d*|double|char|void|string|size_t|auto|object|number|self|this|static|parent|true|false|null|default)$/i;
const LANG = [[/\.(h|hh|hpp|hxx|c|cc|cpp|cxx|inl|mm?)$/i, 'c'], [/\.([mc]?[jt]sx?|vue|svelte|html?)$/i, 'js'], [/\.pyw?$/i, 'py'], [/\.php$/i, 'php'], [/\.(java|kts?|scala|groovy)$/i, 'jvm']], lang = (f) => (LANG.find(([re]) => re.test(f)) || [0, path.extname(f).toLowerCase()])[1];
const TESTS = /AUTOMATION_(\w+_)?TEST|\bextends \w*TestCase\b|^\s*(describe|it|test)(\.\w+)?\(|^\s*@Test\b|#\[(Test|test)\]|^\s*def test_|^TEST(_F|_P)?\(/m;
// JavaScript and Python ('=module': its names must be brought in; plain scripts share theirs): the files a file brings in, by their last name. A name from a file it does not bring in is another thing of the same name.
const brings = (text) => { const res = new Set(), put = (p) => { const x = p.replace(/^@?\.*\/?/, '').replace(/\.(jsx?|tsx?|[mc][jt]s|vue|svelte)$/, '').split(/[/.]/).filter(Boolean); if (x.length) { res.add(x.pop().toLowerCase()); if (x.length) res.add(x.pop().toLowerCase() + '/'); } };
  for (const m of text.matchAll(/(?:\brequire\(|\bimport\(|\bfrom|\bimport)\s*['"`]([^'"`\n]+)['"`]/g)) put(m[1]); for (const m of text.matchAll(/^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+)?import[ \t]+\(?([\w., \t]+)/gm)) { if (m[1]) put(m[1]); for (const n of m[2].split(',')) put(n.trim().split(/\s/)[0]); } return [...res]; };
// One file: what it defines and which names it uses, with the line of each.
function facts(text, file) {
  const t = blocks.read(text, file), L = text.split('\n').length; if (!t) return { lines: L, defs: [], refs: {} };
  const src = t.code.split('\n'), isC = lang(file) === 'c', defs = [], inner = new Set(), owner = new Int32Array(L + 2).fill(-1), seen = new Map();
  for (const n of t.nodes) {
    if (!n.name || n.kind === 'block' || n.kind === 'decl' || TYPES.test(n.name) || /\.rs$/.test(file) && /^(Clone|Copy|Debug|Default|Display|Drop|From|Into|Iterator|Some|None|Ok|Err|Error)$/.test(n.name) || isC && n.kind !== 'fn' && new RegExp(`\\b(class|struct|enum|union)\\s+${n.name}\\s*[;*&]|\\bfriend\\b`).test(src[n.a])) continue;
    let own = n.own || '', inside = false;
    for (let p = n.parent; p; p = p.parent) { if (p.kind === 'class' && p.name && !own) own = p.name; if (p.kind === 'fn') inside = true; }
    if (inside && n.kind === 'fn') inner.add(n.name);
    if (inside && n.kind !== 'class' || n.kind === 'data' && (!n.top || own)) continue; // a helper inside a function belongs to that function
    defs.push([n.name, own, n.kind === 'class' ? 'c' : n.kind === 'data' ? 'd' : n.kind === 'call' ? 't' : 'f', n.a + 1, n.e + 1]);
  }
  const bySize = defs.map((d, i) => [d[4] - d[3], i]).sort((a, b) => b[0] - a[0]); for (const [, i] of bySize) if (defs[i][2] !== 'd') owner.fill(i, defs[i][3], defs[i][4] + 1);
  const put = (name, kind, line) => { let r = seen.get(name); if (!r) seen.set(name, r = []); if (r.length < 120) r.push(kind, line, owner[line] ?? -1); };
  const page = /\.blade\.php$|\.html?$/i.test(file), brought = /^\s*(import\b(?!\s*\()|from\s+\S+\s+import\b|use\s+(function\s+)?[\w\\]+|export\b.*\bfrom\b|(const|let|var)\s.*=\s*require\()/; let line = 1, last = '', end = -1; const re = /\n|(->|::|\.|\$)?([A-Za-z_][\w]*)(\s*\()?(::)?/g; // kinds: c called, m called on something (with its name where the called name is a common one), q Name::, i brought in on that line, n only named
  for (let m; (m = re.exec(t.code));) { if (m[0] === '\n') { line++; continue; } const at = line; for (let i = m[0].indexOf('\n'); i >= 0; i = m[0].indexOf('\n', i + 1)) line++;
    const on = m[1] && m.index === end ? last : ''; last = m[2]; end = m.index + (m[1] || '').length + m[2].length;
    if (m[2].length < 3 || m[1] === '$' || page && !m[3] && !m[4]) continue; put(m[2], brought.test(src[at - 1]) ? 'i' : m[3] ? (m[1] && m[1] !== '::' ? 'm' + (COMMON.has(m[2]) ? on : '') : 'c') : m[4] ? 'q' : 'n', at); }
  if (/php|blade/.test(t.fam)) { // what Laravel reaches through a text
    text.split('\n').forEach((l, i) => { for (const m of l.matchAll(/::class\s*,\s*'(\w+)'/g)) put(m[1], 'c', i + 1); for (const m of l.matchAll(/(?:\bview\(|@include(?:If|When)?\(|@extends\(|@component\()\s*(?:\$\w+\s*,\s*)?['"]([\w.\-/]+)['"]/g)) put('view:' + m[1].replace(/\//g, '.'), 'c', i + 1); for (const m of l.matchAll(/\b(?:Inertia::render|inertia|Route::inertia\([^,]+,)\s*\(?\s*['"]([\w./-]+)['"]/g)) put('page:' + m[1], 'c', i + 1); });
    const v = /(?:^|\/)resources\/views\/(.+)\.blade\.php$/.exec(file.replace(/\\/g, '/')); if (v) defs.push(['view:' + v[1].replace(/\//g, '.'), '', 'c', 1, L]);
  }
  const sfc = /([^\\/]+)\.(vue|svelte)$/.exec(file), pg = /(?:^|\/)resources\/js\/pages\/(.+)\.(?:vue|svelte|[jt]sx?)$/i.exec(file.replace(/\\/g, '/')); if (sfc) defs.push([sfc[1], '', 'c', 1, L]); if (pg) defs.push(['page:' + pg[1], '', 'c', 1, L]); // a component is its file
  return { lines: L, defs, refs: Object.fromEntries(seen), inner: inner.size ? [...inner] : undefined, test: TESTS.test(t.code) || undefined, brings: /\.([mc]?[jt]sx?|vue|svelte|pyw?)$/i.test(file) ? [...brings(text), ...(/\.(pyw?|vue|svelte)$/i.test(file) || /^\s*export\b|\bexports\b/m.test(t.code) ? ['=module'] : [])] : lang(file) === 'c' ? [...text.matchAll(/^[ \t]*#[ \t]*include[ \t]*["<]([^">\n]+)/gm)].map((m) => base(m[1])) : undefined };
}

// Every code file under the folders, with its facts. list: kr's own file search, which leaves out ignored files.
function index(files, state) {
  const all = files.filter((f) => blocks.family(f) && !/\.min\.\w+$/.test(f)), used = all.slice(0, MAX_FILES), key = (f) => path.resolve(f).replace(/\\/g, '/');
  const dir = path.join(state, 'map'), at = path.join(dir, crypto.createHash('md5').update(key('.')).digest('hex').slice(0, 12) + '.json'); let old = {}; try { const j = JSON.parse(fs.readFileSync(at, 'utf8')); if (j.v === VERSION) old = j.files; } catch { /* first time here */ }
  const res = [], keep = { ...old }; let again = 0, big = 0;
  for (const f of used) { let s; try { s = fs.statSync(f); } catch { delete keep[key(f)]; continue; } if (s.size > MAX_SIZE) { big++; continue; } const k = key(f), o = old[k]; let x = o;
    if (!o || o.size !== s.size || o.time !== s.mtimeMs) { let text; try { text = sys.text(f).replace(/\r\n/g, '\n'); } catch { continue; } x = { size: s.size, time: s.mtimeMs, ...facts(text, f) }; keep[k] = x; again++; }
    res.push({ file: f.replace(/\\/g, '/').replace(/^\.\//, ''), ...x }); }
  if (again) try { for (const k of Object.keys(keep)) if (!fs.existsSync(k)) delete keep[k]; fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const tmp = `${at}.${process.pid}`; fs.writeFileSync(tmp, JSON.stringify({ v: VERSION, files: keep }), { mode: 0o600 }); fs.renameSync(tmp, at); } catch { /* it works without, only slower */ }
  const heads = new Set(res.filter((f) => /\.h\w*$/i.test(f.file)).map((f) => unitOf(f.file))); for (const f of res) if (f.test && lang(f.file) === 'c' && heads.has(unitOf(f.file))) f.test = 'part'; // a source file with a test of its own at the end
  return { files: res, again, left: all.length - used.length, big };
}

const unitOf = (f) => f.replace(/\.(h|hh|hpp|hxx|c|cc|cpp|cxx|inl|mm?)$/i, ''); // a header and its source are one thing
const base = (f) => unitOf(f).split('/').pop().replace(/\.\w+$/, '').toLowerCase();
const shared = (a, b) => { const x = a.split('/'), y = b.split('/'); let n = 0; while (n < x.length && x[n] === y[n]) n++; return n; };
const isTest = (f, d) => f.test === 'part' ? !!d && /Test/.test(d[0] + d[1]) : f.test || TEST.test(f.file) || !!d && /^(test|it)\b|AutomationTest/.test(d[0]);

// Who uses what. Every definition gets its users: [{ f, line, d }], d = the definition the use stands in.
function link(ix) {
  const by = new Map(); ix.files.forEach((f, i) => f.defs.forEach((d, j) => { if (d[2] === 't') return; let a = by.get(d[0]); if (!a) by.set(d[0], a = []); a.push({ i, j, d, f, users: [] }); }));
  const head = new Map(); for (const f of ix.files) if (lang(f.file) === 'c') { const b = base(f.file); if (!head.has(b)) head.set(b, new Set()); f.brings.forEach((x) => head.get(b).add(x)); } // C and C++: what a file includes, and what that includes
  const reach = new Map(), all = (b) => { if (reach.has(b)) return reach.get(b); const s = new Set([b]); for (const x of s) for (const y of head.get(x) || []) if (head.has(y)) s.add(y); reach.set(b, s); return s; };
  // A class may be spread over many files: its header counts for all of its functions.
  for (const f of ix.files) { const mine = lang(f.file), inc = mine === 'c' && f.brings.length ? all(base(f.file)) : null, has = !inc && f.brings ? new Set(f.brings) : null, fits = (x) => { if (/^(view|page):/.test(x.d[0])) return true; if (lang(x.f.file) !== mine) return false; if (inc) return x.d[2] === 'c' || inc.has(base(x.f.file)) || (by.get(x.d[1]) || []).some((c) => c.d[2] === 'c' && inc.has(base(c.f.file))); if (!has || x.f === f || !x.f.brings || !x.f.brings.includes('=module') && !f.brings.some((y) => y !== '=module')) return true; const p = x.f.file.split('/'), b = base(x.f.file); return has.has(b) || has.has(p[p.length - 2]?.toLowerCase()) || has.has(p[p.length - 2]?.toLowerCase() + '/') && (has.has('index') || has.has('__init__')); };
   for (const [name, r] of Object.entries(f.refs)) { let a = by.get(name); if (!a || f.inner && f.inner.includes(name) || !(a = a.filter(fits)).length) continue; const units = new Set(a.map((x) => unitOf(x.f.file))), here = a.filter((x) => unitOf(x.f.file) === unitOf(f.file));
    let real = false; for (let k = 0; k < r.length; k += 3) if (r[k] !== 'i') real = true;
    for (let k = 0; k < r.length; k += 3) { if (real && r[k] === 'i') continue; const kind = r[k], line = r[k + 1], o = r[k + 2], own = o >= 0 ? f.defs[o] : null; let to = here.length ? here : a;
      if (!here.length && units.size > 1) { // one file and its copies: the nearest copy is meant; otherwise nobody can say which
        if (new Set(a.map((x) => x.f.file.split('/').pop())).size > 1) continue; const near = Math.max(...a.map((x) => shared(x.f.file, f.file))); to = a.filter((x) => shared(x.f.file, f.file) === near); if (new Set(to.map((x) => unitOf(x.f.file))).size > 1) continue; }
      if (to.some((x) => x.f === f && (line === x.d[3] || line >= x.d[3] && line <= x.d[4] && own === x.d && x.d[2] !== 'f'))) continue; // where it is defined
      const cls = to.some((x) => x.d[2] === 'c'), vague = kind[0] === 'm' && COMMON.has(name) && !to.some((x) => kind.length > 1 && [base(x.f.file), x.d[1].toLowerCase()].includes(kind.slice(1).toLowerCase())); if (!here.length && !cls) { if (vague) continue; if ((kind === 'n' || kind === 'q') && !/[a-z\d][A-Z]|._./.test(name)) continue; }
      if (here.length && !cls && vague && to.every((x) => x.f !== f)) continue;
      if (to.length > 1) { const same = to.filter((x) => own && x.d[1] && x.d[1] === own[1]); if (same.length) to = same; }
      for (const x of to) if (own !== x.d && !(mine === 'c' && own && own[2] === 'c' && own[0] === x.d[1] && x.d[2] === 'f')) x.users.push({ f, line, d: own }); } } }
  return by;
}
const title = (x) => `${x.d[1] ? x.d[1] + '::' : ''}${x.d[0]}`;
const where = (f, line) => `${f.file}:${line}`;
const num = (n) => n.toLocaleString('en-US');
const places = (us, max = 6) => { const g = new Map(); for (const u of us) { const k = u.d && u.d[2] !== 't' ? u.d : u.f, x = g.get(k); if (x) x.lines.add(u.line); else g.set(k, { u, lines: new Set([u.line]), named: k !== u.f }); } // one place per function, with its lines
  const s = [...g.values()].map((x) => `${x.named ? title(x.u) + ' ' : ''}${x.u.f.file}:${[...x.lines].slice(0, 4).join(',')}${x.lines.size > 4 ? '…' : ''}`); return s.slice(0, max).join('  ') + (s.length > max ? `  +${s.length - max}` : ''); };

// The project on one screen: its parts and what they use, the most used definitions, where it starts.
function overview(ix, by, most = 20) {
  const units = new Map(), res = [], tests_ = new Set(ix.files.filter((f) => isTest(f)).map((f) => unitOf(f.file))); for (const f of ix.files) { const u = unitOf(f.file); if (!units.has(u)) units.set(u, { files: 0, lines: 0 }); const x = units.get(u); x.files++; x.lines += f.lines; }
  const ext = new Map(); for (const f of ix.files) { const u = unitOf(f.file); ext.set(u, ext.has(u) && ext.get(u) !== f.file ? u + '.*' : f.file); }
  // folders are split, the largest first, until about `most` parts stand there
  let parts = new Map([['', [...units.keys()]]]); for (let round = 0; round < 60; round++) { const c = [...parts].filter(([p, us]) => us.length > 1 && !p.endsWith('/*')).sort((a, b) => b[1].reduce((s, u) => s + units.get(u).lines, 0) - a[1].reduce((s, u) => s + units.get(u).lines, 0)); let done = false;
    for (const [p, us] of c) { const g = new Map(); for (const u of us) { const rest = p ? u.slice(p.length + 1) : u, k = rest.includes('/') ? (p ? p + '/' : '') + rest.split('/')[0] : (p ? p + '/*' : '*'); if (!g.has(k)) g.set(k, []); g.get(k).push(u); }
      const only = g.size === 1 && [...g.keys()][0].endsWith('*'), n = only ? new Map(us.map((u) => [ext.get(u), [u]])) : g; if (parts.size - 1 + n.size > (parts.size < 3 ? most * 1.5 : most)) continue; parts.delete(p); for (const [k, v] of n) parts.set(k, v); done = true; break; }
    if (!done) break; }
  const partOf = new Map(); for (const [p, us] of parts) for (const u of us) partOf.set(u, p || '(all)');
  const L = new Map(), count = (a, b) => { if (!L.has(a)) L.set(a, new Map()); L.get(a).set(b, (L.get(a).get(b) || 0) + 1); }, top = [], from = new Set();
  for (const a of by.values()) for (const x of a) { const u = new Set(x.users.map((y) => unitOf(y.f.file)).filter((y) => y !== unitOf(x.f.file))); for (const y of u) { from.add(unitOf(x.f.file)); const p = partOf.get(y), q = partOf.get(unitOf(x.f.file)); if (p !== q) count(p, q); } if (u.size > 1 && x.d[2] !== 'd' && x.d[0] !== x.d[1]) top.push([u.size, x]); }
  const dirs = new Map(); for (const f of ix.files) { const p = f.file.split('/'); for (let i = 1; i < p.length; i++) { const d = p.slice(0, i).join('/') + '/'; dirs.set(d, (dirs.get(d) || 0) + f.lines); } }
  const whole = ix.files.reduce((s, f) => s + f.lines, 0), long = [...dirs].filter(([d, n]) => n > whole * 0.8 && d.length > 4).sort((a, b) => b[0].length - a[0].length)[0], s = (p) => long && p.startsWith(long[0]) ? '…/' + p.slice(long[0].length) : p;
  let fns = 0, cls = 0; for (const f of ix.files) for (const d of f.defs) { if (d[2] === 'f') fns++; if (d[2] === 'c') cls++; }
  res.push(`[kr] ${num(ix.files.length)} code files, ${num(ix.files.reduce((s, f) => s + f.lines, 0))} lines, ${num(fns)} functions, ${num(cls)} classes${long ? `.  …/ = ${long[0]}` : ''}`);
  const size = (us) => us.reduce((s, u) => s + units.get(u).lines, 0), sorted = [...parts].sort((a, b) => size(b[1]) - size(a[1]));
  res.push('', 'Parts, and what each uses most (number of different names)');
  for (const [p, us] of sorted) { const t = [...(L.get(p || '(all)') || [])].sort((a, b) => b[1] - a[1]), n = us.reduce((s, u) => s + units.get(u).files, 0); res.push(`  ${s(p || '(all)')}  ${n > 1 ? n + ' files, ' : ''}${num(size(us))} lines${t.length ? `  -> ${t.slice(0, 5).map(([q, c]) => `${s(q)} ${c}`).join(', ')}${t.length > 5 ? `, +${t.length - 5}` : ''}` : ''}`); }
  const both = []; for (const [a, m] of L) for (const [b, c] of m) if (a < b && L.get(b) && L.get(b).has(a)) both.push([Math.min(c, L.get(b).get(a)), a, b]);
  if (both.length) res.push('', `Use each other: ${both.sort((a, b) => b[0] - a[0]).slice(0, 6).map(([, a, b]) => `${s(a)} <-> ${s(b)}`).join('   ')}${both.length > 6 ? `   +${both.length - 6} pairs` : ''}`);
  const hot = top.sort((a, b) => b[0] - a[0]).slice(0, 15); if (hot.length) res.push('', 'Used in most files (a change here reaches far)', ...hot.map(([n, x]) => `  ${String(n).padStart(3)}  ${title(x)}  ${s(where(x.f, x.d[3]))}`));
  const starts = [...units].filter(([u]) => !from.has(u) && !tests_.has(u)).sort((a, b) => b[1].lines - a[1].lines); if (starts.length && starts.length < units.size) res.push('', `Used by no other file (a start, a script, or reached in a way names don't show): ${starts.slice(0, 10).map(([u]) => s(ext.get(u))).join('  ')}${starts.length > 10 ? `  … +${starts.length - 10}` : ''}`);
  const tests = ix.files.filter((f) => isTest(f)).length; if (tests) res.push(`Tests: ${tests} files`);
  return res;
}

// One file: what it uses from others, and who uses what of it.
function oneFile(ix, by, file) {
  const u = unitOf(file), mine = [], uses = new Map(); let lines = 0; for (const f of ix.files) if (unitOf(f.file) === u) lines += f.lines;
  for (const a of by.values()) for (const x of a) { if (unitOf(x.f.file) === u) { const o = x.users.filter((y) => unitOf(y.f.file) !== u); if (o.length) mine.push([new Set(o.map((y) => y.f.file)).size, x, o]); } else if (x.users.some((y) => unitOf(y.f.file) === u)) { if (!uses.has(x.f.file)) uses.set(x.f.file, []); uses.get(x.f.file).push(title(x)); } }
  const res = [`[kr] ${file}: ${num(lines)} lines${unitOf(file) !== file ? ', header and source together' : ''}`, '', uses.size ? 'Uses' : 'Uses nothing of this project by name'];
  for (const [f, n] of [...uses].sort((a, b) => b[1].length - a[1].length).slice(0, 20)) res.push(`  ${f}: ${n.slice(0, 8).join(', ')}${n.length > 8 ? `, +${n.length - 8}` : ''}`); if (uses.size > 20) res.push(`  … +${uses.size - 20} files`);
  res.push('', mine.length ? 'Used by others' : 'Used by no other file (by name)'); for (const [, x, o] of mine.sort((a, b) => b[0] - a[0]).slice(0, 25)) res.push(`  ${title(x)} :${x.d[3]}  <- ${places(o, 4)}`); if (mine.length > 25) res.push(`  … +${mine.length - 25} names`);
  return res;
}

// Who uses these definitions, and who uses those, `deep` steps up. Each place once. Tests are named apart.
function up(by, starts, deep, max = 40) {
  const at = new Map(); for (const a of by.values()) for (const x of a) at.set(x.d, x); const res = [], tests = new Map(), seen = new Set(starts.map((x) => x.d)); let more = 0;
  const go = (x, step) => { const g = new Map(); for (const u of x.users) { if (isTest(u.f, u.d)) { const k = u.d ? title(u) + ' ' + where(u.f, u.d[3]) : where(u.f, u.line); tests.set(k, 1); continue; } const k = u.d || u.f; if (!g.has(k)) g.set(k, []); g.get(k).push(u); }
    for (const [k, us] of g) { if (Array.isArray(k) && seen.has(k)) continue; if (Array.isArray(k)) seen.add(k); const y = Array.isArray(k) && at.get(k), on = y && step < deep && k[2] !== 'c'; if (res.length >= max) { more++; if (on) go(y, step + 1); continue; } const ls = [...new Set(us.map((u) => u.line))];
      res.push(`${'  '.repeat(step)}<- ${us[0].d ? title(us[0]) + '  ' : ''}${us[0].f.file}:${ls.slice(0, 6).join(',')}${ls.length > 6 ? '…' : ''}`); if (on) go(y, step + 1); } };
  for (const x of starts) go(x, 1); if (more) res.push(`  … +${more} more places`);
  return { lines: res, tests: [...tests.keys()] };
}

const git = (input, ...a) => { const exe = sys.which('git'); if (!exe) throw new Error('git was not found'); const r = cp.spawnSync(exe, ['-c', 'core.quotepath=off', ...a], { input: input || '', maxBuffer: 1 << 29 }); if (r.error || r.status !== 0) throw new Error(String(r.error ? r.error.message : r.stderr || 'git failed').trim().split('\n')[0]); return r.stdout; };
// What was changed since a commit, which functions that touches, who uses them, which tests reach them, and what is gone but still used.
function changed(ix, by, ref, inside) {
  const exts = new Set(git('', 'diff', '--name-only', '--no-renames', '-z', ref, '--', ...inside).toString('utf8').split('\0').filter((n) => n && !blocks.family(n) && /\.\w+$/.test(n)).map((n) => path.extname(n))), heavy = [...exts].filter((e) => !['.md', '.txt', '.json'].includes(e)).slice(0, 200); // pictures and models are not compared line by line
  const diff = git('', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--relative', '-U0', ref, '--', ...(inside.length ? inside : ['.']), ...heavy.map((e) => `:(exclude)*${e}`)).toString('utf8'), hunks = new Map(), gone = new Map(); let f = null, before = null, lost = 0;
  for (const l of diff.split('\n')) { let m; if ((m = /^--- (?:a\/(.*?)|\/dev\/null)\t?$/.exec(l))) before = m[1] || null; else if ((m = /^\+\+\+ (?:b\/(.*?)|\/dev\/null)\t?$/.exec(l))) { f = m[1] || null; if (f) hunks.set(f, []); if (before && !f) { lost++; gone.set(before, 1); } } else if ((m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l)) && f) { hunks.get(f).push([+m[2], +m[2] + Math.max(1, m[3] === undefined ? 1 : +m[3]) - 1]); if (m[1] !== '0' && before) gone.set(before, 1); } }
  for (const n of git('', 'ls-files', '--others', '--exclude-standard', '--', ...(inside.length ? inside : ['.'])).toString('utf8').split('\n').filter(Boolean)) hunks.set(n, [[1, 1e9]]);
  const res = [], starts = [], files = new Map(ix.files.map((x) => [x.file, x])), other = []; let outside = 0;
  for (const [n, hs] of hunks) { const x = files.get(n); if (!x) { other.push(n); continue; } const hit = x.defs.filter((d) => d[2] !== 't' && hs.some(([a, b]) => a <= d[4] && b >= d[3])), fine = hit.filter((d) => d[2] !== 'c' || !hit.some((e) => e !== d && e[3] >= d[3] && e[4] <= d[4])); if (!fine.length) outside++; for (const d of fine) { const y = (by.get(d[0]) || []).find((z) => z.d === d); if (y) starts.push(y); } }
  const olds = [...gone.keys()].filter((o) => blocks.family(o)), names = new Map(), units = new Map(); for (const x of ix.files) { const u = unitOf(x.file); if (!units.has(u)) units.set(u, new Set()); for (const d of x.defs) units.get(u).add(d[0]); }
  if (olds.length) { const pre = git('', 'rev-parse', '--show-prefix').toString('utf8').trim(), b = git(olds.map((o) => `${ref}:${pre}${o}\n`).join(''), 'cat-file', '--batch'); let at = 0;
    for (const old of olds) { const nl = b.indexOf(10, at), m = / blob (\d+)$/.exec(b.toString('utf8', at, nl)); at = nl + 1; if (!m) continue; const text = b.toString('utf8', at, at + +m[1]).replace(/\r\n/g, '\n'); at += +m[1] + 1; if (+m[1] > MAX_SIZE) continue; const have = units.get(unitOf(old)) || new Set();
      for (const d of facts(text, old).defs) { if (d[2] === 't' || d[2] === 'd' || have.has(d[0]) || by.has(d[0]) || COMMON.has(d[0]) || names.has(d[0])) continue; names.set(d[0], 1); // a short method name may be anyone's: it counts where its class is named too
        const telling = d[2] === 'c' || !d[1] || /[a-z\d][A-Z]|._./.test(d[0]), us = ix.files.flatMap((x) => { if (!telling && !x.refs[d[1]] && !x.defs.some((e) => e[0] === d[1])) return []; const r = lang(x.file) === lang(old) && !(x.inner || []).includes(d[0]) && x.refs[d[0]] || [], o = []; for (let k = 0; k < r.length; k += 3) if (r[k] !== 'i' && (r[k] !== 'n' || d[2] === 'c')) o.push(r[k + 1]); return o.length ? [`${x.file}:${o.slice(0, 4).join(',')}`] : []; });
        res.push([us.length, `${d[1] ? d[1] + '::' : ''}${d[0]}`, old, us]); } } }
  const out = [`[kr] changed since ${ref}: ${hunks.size + lost} files, ${starts.length} functions and classes`]; const still = res.filter((x) => x[0]), no = res.filter((x) => !x[0]); if (still.length) out.push('', 'GONE BUT STILL USED', ...still.slice(0, 20).map(([, t, o, us]) => `  ${t} (was in ${o})  <- ${us.slice(0, 6).join('  ')}${us.length > 6 ? `  +${us.length - 6}` : ''}`));
  if (no.length) out.push('', `Gone, no use found: ${no.slice(0, 12).map((x) => x[1]).join(', ')}${no.length > 12 ? `, +${no.length - 12}` : ''}`);
  const tests = new Set(up(by, starts, 2, 0).tests), quiet = []; let shown = 0; if (starts.length) out.push('', 'Changed, and who uses it');
  for (const x of starts.sort((a, b) => b.users.length - a.users.length)) { const near = x.users.filter((u) => !isTest(u.f, u.d)); if (!near.length) { quiet.push(title(x)); continue; } if (shown++ < 20) { const r = up(by, [x], 2, 1e9); out.push(`  ${title(x)}  ${where(x.f, x.d[3])}  <- ${places(near, starts.length > 20 ? 3 : 5)}${r.lines.length > near.length ? `  (${r.lines.length} places two steps up)` : ''}`); } }
  if (shown > 20) out.push(`  … +${shown - 20} more`); if (quiet.length) out.push('', `Changed, used nowhere by name: ${quiet.slice(0, 12).join(', ')}${quiet.length > 12 ? `, +${quiet.length - 12}` : ''}`);
  out.push('', tests.size ? `Tests that reach it: ${[...tests].slice(0, 12).join('   ')}${tests.size > 12 ? `   +${tests.size - 12}` : ''}` : 'No test reaches it by name.'); if (other.length) out.push(`Other files: ${other.slice(0, 10).join('  ')}${other.length > 10 ? `  … +${other.length - 10}` : ''}`); return out;
}
module.exports = { index, link, overview, oneFile, up, changed, facts, title };
