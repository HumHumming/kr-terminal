// Where a definition starts and ends: a small reader of brackets, strings and comments, not a parser. Loaded only by the commands that need it.
//   read(text, file) -> { nodes, bad } or null for a language it does not know. Lines count from 0.
//   node: { a, c: first line and column, body: line of the opening bracket (-1: none), e: last line, kind, name, own (Foo:: before the name), parent }
//   kind: fn class data decl (a promise without a body) call (route, test) block. bad: the brackets do not add up, so an end may be wrong.
'use strict';
const path = require('path');
const FAMILY = {}; for (const [f, x] of Object.entries({ c: 'c cc cpp cxx h hpp hh inl cs java m mm glsl hlsl usf ush go rs kt swift scala dart css scss less', js: 'js mjs cjs jsx ts tsx mts cts vue svelte astro html htm', php: 'php phtml', ps: 'ps1 psm1', py: 'py pyi', gd: 'gd', lua: 'lua' })) for (const e of x.split(' ')) FAMILY[e] = f;
const family = (file) => /\.blade\.php$/i.test(file) ? 'blade' : FAMILY[path.extname(file).slice(1).toLowerCase()] || null;
const blank = (s) => s.replace(/[^\n]/g, ' ');
const quoted = (s) => s.length < 2 ? blank(s) : '"' + blank(s.slice(1, -1)) + '"';

// Comments and the insides of strings become spaces; every line and column stays where it was. strs: [start, end, kind] of each string.
const NEXT = {
  c: /\/[/*]|R"|@\$?"|["'`]/g, js: /\/|["'`{}]/g, php: /\/[/*]|#(?!\[)|<<<|\?>|["'`]/g, ps: /<#|#|@["']|["']|`./g,
  py: /#|"""|'''|["']/g, gd: /#|"""|'''|["']/g, lua: /--\[=*\[|--|\[=*\[|["']/g,
};
function mask(text, fam, ext = '') {
  const out = [], strs = []; let p = 0, open = false;
  const re = new RegExp(NEXT[fam].source, 'g'), upTo = (r, from) => { r.lastIndex = from; const m = r.exec(text); return m ? m.index + m[0].length : (open = true, text.length); };
  const eol = (from) => { const k = text.indexOf('\n', from); return k < 0 ? text.length : k; };
  const html = () => { const k = text.slice(p).search(/<\?(php\b|=)/), e = k < 0 ? text.length : p + k + (text[p + k + 2] === '=' ? 3 : 5); out.push(blank(text.slice(p, e))); p = e; };
  const tpl = []; // open `${`: how many { are open inside
  const back = (from) => { // the rest of a JS template string, up to ` or ${
    let k = from; for (; k < text.length; k++) { if (text[k] === '\\') k++; else if (text[k] === '`') return [k + 1, false]; else if (text[k] === '$' && text[k + 1] === '{') return [k + 2, true]; } open = true; return [text.length, false]; };
  if (fam === 'php') html();
  while (p < text.length) {
    re.lastIndex = p; const m = re.exec(text); if (!m) break; const s = m.index, t = m[0]; let e, str = true;
    out.push(text.slice(p, s));
    if (fam === 'js' && (t === '{' || t === '}')) {
      if (t === '{') { if (tpl.length) tpl[tpl.length - 1].n++; } else if (tpl.length && !tpl[tpl.length - 1].n--) {
        const from = tpl.pop().s, [k, more] = back(s + 1); if (more) tpl.push({ n: 0, s: from }); else strs.push([from, k, '`']);
        out.push(blank(text.slice(s, k - 1)), more ? ' ' : '"'); p = k; continue; }
      out.push(t); p = s + 1; continue;
    }
    if (t === '//' || t === '/*' || t === '#' || t === '--' || t === '<#' || t.startsWith('--[') || (fam === 'js' && t === '/' && /[/*]/.test(text[s + 1] || ''))) {
      str = false; const two = text.slice(s, s + 2);
      if (two === '/*') e = upTo(/\*\//g, s + 2); else if (t === '<#') e = upTo(/#>/g, s + 2); else if (t.startsWith('--[')) e = upTo(new RegExp(`\\]${t.slice(3, -1)}\\]`, 'g'), s + t.length);
      else { e = eol(s); if (fam === 'php') { const q = text.slice(s, e).indexOf('?>'); if (q >= 0) e = s + q; } }
    } else if (fam === 'js' && t === '/') { // a regex only where a value can start
      let before = ''; for (let k = out.length - 1; k >= 0 && before.trim().length < 12; k--) before = out[k] + before; before = before.trimEnd(); const rx = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/y; rx.lastIndex = s;
      const ok = !before || /[(,=:[!&|?{};+\-*%~^<>]$/.test(before) || /(^|[^\w$.])(return|typeof|case|in|of|do|else|yield|await|void|throw)$/.test(before), r = ok && rx.exec(text);
      if (!r) { out.push('/'); p = s + 1; continue; } e = s + r[0].length; out.push(quoted(r[0])); p = e; continue;
    } else if (t === '<<<') { const h = /<<<[ \t]*(["']?)(\w+)\1[^\n]*\n/y; h.lastIndex = s; const r = h.exec(text); if (!r) { out.push(t); p = s + 3; continue; } e = upTo(new RegExp(`^[ \\t]*${r[2]}\\b`, 'gm'), s + r[0].length); }
    else if (t === '?>') { p = s; html(); out[out.length - 1] = ';' + out[out.length - 1].slice(1); continue; }
    else if (t === 'R"') { const r = /R"([^()\\\s]{0,16})\(/y; r.lastIndex = s; const d = r.exec(text); if (d) { e = text.indexOf(`)${d[1]}"`, s); if (e < 0) { open = true; e = text.length; } else e += d[1].length + 2; } else { out.push('R'); p = s + 1; continue; } }
    else if (fam === 'ps' && t[0] === '@') { e = upTo(new RegExp(`^${t[1]}@`, 'gm'), s + 2); }
    else if (t[0] === '@') e = upTo(/"(?!")/g, s + t.length);
    else if (fam === 'ps' && t[0] === '`') { out.push('  '); p = s + 2; continue; }
    else if (t === '"""' || t === "'''") { e = upTo(t[0] === '"' ? /(?<!\\)"""/g : /(?<!\\)'''/g, s + 3); }
    else if (fam === 'lua' && t[0] === '[') e = upTo(new RegExp(`\\]${t.slice(1, -1)}\\]`, 'g'), s + t.length);
    else if (fam === 'js' && t === '`') { const [k, more] = back(s + 1); if (more) tpl.push({ n: 0, s }); else strs.push([s, k, '`']); out.push('"' + blank(text.slice(s + 1, k - 1)), more ? ' ' : '"'); p = k; continue; }
    else if (t === '`') { if (fam === 'c' && ext !== 'go') { out.push(' '); p = s + 1; continue; } e = upTo(/`/g, s + 1); }
    else if (fam === 'c' && t === "'") { const r = /'(?:\\[^'\n]+|\\'|[^'\\\n])'/y; r.lastIndex = s; const q = /[0-9a-fA-F]/.test(text[s - 1] || '') ? null : r.exec(text); if (!q) { out.push(' '); p = s + 1; continue; } e = s + q[0].length; str = false; out.push(quoted(q[0])); p = e; continue; }
    else if (fam === 'ps') { e = s + 1; for (; e < text.length; e++) { if (t === '"' && text[e] === '`') { e++; continue; } if (t === '"' && text[e] === '$' && text[e + 1] === '(') { let d = 0; for (e++; e < text.length; e++) { if (text[e] === '(') d++; else if (text[e] === ')' && !--d) break; } continue; } if (text[e] === t) { if (text[e + 1] === t) e++; else break; } } if (e >= text.length) open = true; e = Math.min(text.length, e + 1); }
    else { e = s + 1; for (; e < text.length && text[e] !== t; e++) { if (text[e] === '\\') e++; else if (text[e] === '\n' && fam !== 'php') break; } if (fam === 'php' && e >= text.length) open = true; if (text[e] === '\n' && fam !== 'php') { strs.push([s, e, t]); out.push('"' + blank(text.slice(s + 1, e))); p = e; continue; } e = Math.min(text.length, e + 1); }
    if (str) { strs.push([s, e, t]); out.push(quoted(text.slice(s, e))); } else out.push(blank(text.slice(s, e))); p = e;
  }
  out.push(text.slice(p)); return { code: out.join(''), strs, open: open || tpl.length > 0 };
}

// C: lines starting with # are taken out. When the branches of an #if do not each close what they open, only the first is read.
function preprocessor(code, defs) {
  const L = code.split('\n'), net = (a, b) => { let n = 0; for (let k = a; k < b; k++) for (const ch of L[k]) n += ch === '{' ? 1 : ch === '}' ? -1 : 0; return n; }, ifs = [];
  for (let i = 0; i < L.length; i++) {
    const m = /^\s*#\s*(\w+)/.exec(L[i]); if (!m) continue; let e = i; while (/\\\s*$/.test(L[e]) && e + 1 < L.length) e++;
    const d = /^\s*#\s*define\s+(\w+)/.exec(L[i]); if (d) defs.push({ a: i, c: 0, body: i, e, kind: 'fn', name: d[1], own: '', parent: null });
    const off = /^\s*#\s*if\s+0\b/.test(L[i]); for (let k = i; k <= e; k++) L[k] = ' '.repeat(L[k].length);
    if (/^if/.test(m[1])) ifs.push({ from: [i], off }); else if (/^el/.test(m[1]) && ifs.length) ifs[ifs.length - 1].from.push(i);
    else if (m[1] === 'endif' && ifs.length) { const { from, off: zero } = ifs.pop(), parts = from.map((a, k) => [a, from[k + 1] || i]);
      parts.forEach(([a, b], k) => { if (k ? parts.some(([x, y]) => net(x, y)) : zero) for (let q = a; q < b; q++) parts[k].wipe = true; });
      for (const x of parts) if (x.wipe) for (let q = x[0]; q < x[1]; q++) L[q] = ' '.repeat(L[q].length); }
    i = e;
  }
  return L.join('\n');
}

// What a statement is, from its text with the insides of brackets left out: "void AFoo::Tick() const", "const f = () =>".
const ATTR = /^(?:\s*(?:@[\w.]+\s*(?:\(\))?|#?\[\]|template\s*<(?:[^<>]|<(?:[^<>]|<[^<>]*>)*>)*>|(?:UFUNCTION|UPROPERTY|UCLASS|USTRUCT|UENUM|UINTERFACE|UMETA)\s*\(\)|GENERATED\w*\(\)|[A-Z][A-Z0-9_]{4,}\s*\(\)(?=\s*[\w~])))+\s*/;
const CONTROL = /^(if|else|for|foreach|while|switch|do|try|catch|finally|return|case|throw|elseif|elif|goto|using\s*\(|use\b|import|package|echo|await|yield|param|begin|process|trap)\b/;
const MODS = '(?:(?:export|default|declare|abstract|final|readonly|public|private|protected|internal|static|sealed|partial|typedef|const|pub|async|override|inline|unsafe|data|open)\\s+)*';
const CLASS = new RegExp(`^${MODS}(class|struct|union|enum|interface|trait|record|protocol|extension|impl)\\b(?:\\s+(?:class|struct)\\b)?\\s*(.*)$`, 'i');
const NOTNAME = /^(alignas|__declspec|__attribute__|decltype|noexcept|explicit|requires|if|while|for|switch|catch|sizeof|new|throw|function|fn|async|get|set|void|await|return|super|this|parent|self|__construct\b.)$/;
function describe(n, fam) {
  const s = n.head.replace(/\s+/g, ' ').replace(ATTR, '').replace(/\b(public|private|protected)\s*\(\)/g, '$1').trim(), has = n.body >= 0, is = (kind, name = '', own = '') => { n.kind = kind; n.name = name.replace(/\s+/g, ''); n.own = own.replace(/(::|[.:]|->)$/, '').split(/::|[.:]/).filter((x) => x !== 'prototype').pop() || ''; return n; };
  let m; if (n.init) return is('block');
  if (/^(namespace|extern|declare (global|module)|module)\b/.test(s)) return is('space');
  if (/\bnew (#?\[\] )?(readonly )?class\b/.test(s)) return is('class');
  if (fam === 'php' && /^(get|set)\b/.test(s)) return is('block'); // property hooks
  if (CONTROL.test(s)) { if (fam === 'php' && !has && (m = /^case (\w+)/.exec(s))) return is('data', m[1]); return is('block'); }
  if (fam === 'ps' && (m = /^(?:function|filter|workflow)\s+(?:\w+:)?([\w-]+)/i.exec(s))) return is('fn', m[1]);
  if (has && (m = CLASS.exec(s)) && !/=/.test(m[2].replace(/<[^{]*>/g, ''))) { const r = m[2].replace(/\b(alignas|__declspec)\s*\(\)|\[\]|\b[A-Z0-9_]+_API\b/g, ' ').trim(); if (fam !== 'c' || !/^[\w\s*&]+\(\)/.test(r)) return is('class', (/^[\w$]+/.exec(r) || [''])[0]); }
  if (fam === 'js' && (m = new RegExp(`^${MODS}type\\s+([\\w$]+)[^=]*=`).exec(s))) return is('fn', m[1]);
  if (fam === 'c' && (m = /^using\s+(\w+)\s*=/.exec(s) || /^typedef\b.*?\(\)\s*\(\)$/.exec(s) && /\*\s*(\w+)/.exec(n.raw || '') || /^typedef\b.*?(\w+)$/.exec(s))) return is('fn', m[1]);
  if (fam !== 'c' && (m = /\b(?:function|fun|func)\b\s*[&*]{0,2}\s*([\w$]+)/.exec(s)) && !/=/.test(s.slice(0, m.index))) return is(has ? 'fn' : 'decl', m[1]);
  if (fam !== 'c' && (m = /^([^=(]*?)([#$]?[\w$-]+)\s*(?:!|\?)?(?::[^=]*?)?\s*=(?![=>])\s*(.*)$/.exec(s) || /^(.*?)([\w$]+)\??\s*:\s*((?:async\s*)?(?:function\b|.*=>).*)$/.exec(s))) {
    const fn = /^(async\s*)?(static\s+)?(function\b|fn\b|(\(\)|<[^(]*>\s*\(\)|[\w$]+)\s*(:.*?)?=>|[\w$.]+\(\)$)/.test(m[3]) && (!/^[\w$.]+\(\)$/.test(m[3]) || n.cb) || (fam === 'ps' && m[3] === '');
    const own = /[\w$]\.$/.test(m[1]) ? m[1] : ''; return is(fn ? 'fn' : 'data', m[2].replace(/^[$#]/, ''), own); }
  if (fam === 'c' && /=/.test(s.replace(/\boperator\s*[^\w\s(]+/g, '').split('()')[0]) && (m = /([\w$]+)\s*(?:\[\]\s*)*=/.exec(s))) return is('data', m[1]);
  const re = /((?:[\w$]+(?:<[^()]*?>)?\s*(?:::|\.)\s*)*)(operator\s*(?:\(\)|\[\]|"" ?\w+|[^\s\w(]+|[\w:]+[\w:<>*& ]*)|[~#]?[\w$-]+)\s*(?:<[^()]*>)?\s*\(\)/g;
  while ((m = re.exec(s))) { if (NOTNAME.test(m[2])) continue; if (!has && !/[\w>*&\]]\s+[*&]*$/.test(s.slice(0, m.index))) break; if (!has && fam === 'js') break;
    if (/\[\]\s*$/.test(s.slice(0, m.index)) && /=/.test(s.slice(0, m.index))) break; return is(has ? 'fn' : 'decl', m[2].replace(/^#/, ''), m[1].replace(/<.*?>/g, '').trim()); }
  if (has && (m = /([\w$]+)\s*$/.exec(s)) && fam !== 'js') return is('fn', m[1].replace(/^\$/, ''));
  if (!has && (m = fam === 'php' ? /^(?:[\w?|\\]+\s+)+\$([\w]+)$/.exec(s) : /^(?:[\w:<>,*& ]+[\s*&])(\w+)$/.exec(s))) return is('data', m[1]);
  return is('block');
}

// Statements of a language with brackets. lines end a statement in JS and PowerShell, when the next one does not go on with it.
function brackets(code, fam) {
  const nodes = [], stack = [], ENDS = fam === 'js' || fam === 'ps', re = /[{}()[\];,:\n]/g; let line = 0, start = 0, p = 0, bad = false;
  let F = { t: '{', owner: null, cur: null, H: '', last: 0 };
  const begin = (at) => { if (!F.cur) { F.cur = { a: line, c: at - start, init: F.init, body: -1, e: line, head: '', parent: F.owner }; F.H = ''; } F.last = line; };
  const flush = (e) => { const n = F.cur; F.cur = null; if (!n) return; n.e = e; if (n.body < 0) n.head = F.H; if (F.t === '{' || n.body >= 0) { n.top = F.t === '{'; nodes.push(n); } };
  const next = (from) => { const r = /\s*/y; r.lastIndex = from; r.exec(code); return r.lastIndex; };
  const pop = () => { flush(F.last); F = stack.pop(); F.last = line; };
  while (true) {
    re.lastIndex = p; const m = re.exec(code), s = m ? m.index : code.length, part = code.slice(p, s), k = part.search(/\S/);
    if (k >= 0) { begin(p + k); if (F.H.length < 3000) F.H += part; } else if (F.cur && part) F.H += ' ';
    if (!m) break; p = s + 1; const ch = m[0];
    if (ch === '\n') {
      if (F.cur) { F.H += ' '; const h = F.H.trim(), q = next(p), nx = code[q] || '', rest = code.slice(q, q + 12);
        if (ENDS && F.t === '{' && !/(=>|[=+\-*/%&|^<?:,.!~])$/.test(h.replace(/(\+\+|--)$/, '')) && !/\b(extends|implements)$/.test(h) && !(ATTR.exec(h) || [''])[0].trim().startsWith(h) && !/^(\[\])+$/.test(h)
          && !(/[{.?:=&|+/,)\]]/.test(nx) || (nx === '*' && !/\w/.test(code[q + 1])) || (fam === 'js' && (nx === '(' || nx === '[')) || /^(extends|implements|instanceof|in|as|satisfies|catch|finally|else|elseif)\b/.test(rest))) flush(F.last); }
      line++; start = p; continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      begin(s); const n = F.cur; if (ch === '{') { n.body = line; n.head = F.H; for (let f = F, d = stack.length - 1; f && f.t !== '{'; f = stack[d--]) if (stack[d] && stack[d].cur && /=>\s*$|\bfunction\b/.test(n.head)) stack[d].cur.cb = true; }
      if (ch === '(' && n.str === undefined) n.str = code[next(p)] === '"';
      const init = F.init || (ch === '{' && fam === 'c' && /(=|\breturn|,)\s*$/.test(F.H)); // a list of values: nothing in it is a definition
      stack.push(F); F = { t: ch, init, owner: n, cur: null, H: '', last: line }; continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const want = ch === ')' ? '(' : ch === ']' ? '[' : '{';
      if (F.t !== want || !stack.length) { bad = true; if (want !== '{' || !stack.some((f) => f.t === '{') && F.t !== '{' ) continue; while (F.t !== '{' && stack.length) pop(); if (!stack.length) continue; }
      pop(); F.H += want + ch; if (!F.cur) continue; F.cur.e = line; if (ch !== '}' || F.t !== '{') continue;
      const q = next(p), nx = code[q] || '', same = !code.slice(p, q).includes('\n'), word = /^(catch|finally|else|elseif|while|as|satisfies)\b/.test(code.slice(q, q + 12)), h = F.cur.head;
      if (nx && (word || (ENDS ? /[{=.;,)\]:?&|>]/.test(nx) || (same && nx === '(') : /[{,.;)=>]/.test(nx) || (same && /[\w*]/.test(nx) && /\b(struct|class|union|enum|typedef)\b/.test(h) && !/\(\)/.test(h))))) continue;
      flush(line); continue;
    }
    if (ch === ';') { if (F.t === '{') { if (F.cur) F.last = line; flush(line); } continue; }
    if (ch === ',') { const h = F.H; if (F.cur && (F.t !== '{' || F.init || (fam === 'js' && !/\b(class|interface|type|import|export)\b/.test(h) && (h.match(/</g) || []).length <= (h.replace(/=>/g, '').match(/>/g) || []).length))) { F.last = line; flush(line); } else if (F.cur) F.H += ','; continue; }
    if (ch === ':') { if (fam === 'c' && F.t === '{' && code[s + 1] !== ':' && code[s - 1] !== ':' && /^\s*(public|private|protected|signals|(public|private|protected) slots|default|\w+|case\s.*)\s*$/.test(F.H)) { F.cur = null; F.H = ''; } else { begin(s); F.H += ':'; } }
  }
  if (stack.length) { bad = true; while (stack.length) { if (F.cur) F.cur.open = true; F.owner.open = true; pop(); } } flush(F.last);
  return { nodes, bad };
}

const width = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
// Python and GDScript: a block ends at the first line that starts a statement no deeper than its header.
function indented(code, fam, strs, text) {
  const L = code.split('\n'), inside = new Set(), nodes = [], stack = []; let d = 0, deco = -1, last = 0;
  const at = []; { let n = 0; for (const l of L) { at.push(n); n += l.length + 1; } } const lineOf = (pos) => { let a = 0, b = at.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (at[m] <= pos) a = m; else b = m - 1; } return a; };
  for (const [s, e] of strs) for (let k = lineOf(s) + 1, z = lineOf(Math.max(s, e - 1)); k <= z; k++) inside.add(k);
  for (let i = 0; i < L.length; i++) {
    const l = L[i], goes = inside.has(i) || d > 0 || (i > 0 && /\\\s*$/.test(L[i - 1])); for (const ch of l) d += '([{'.includes(ch) ? 1 : ')]}'.includes(ch) ? -1 : 0; if (d < 0) d = 0;
    if (!goes) {
      if (!l.trim()) continue; const w = width(l);
      while (stack.length && w <= stack[stack.length - 1].w) stack.pop().e = last;
      const s = l.trim(), t = s.replace(/^(@\w+(\([^)]*\))?\s*)+/, ''), first = deco >= 0 ? deco : i; let m;
      if (s[0] === '@' && (!t || d > 0)) { if (deco < 0) deco = i; last = i; continue; } deco = -1;
      const n = (kind, name) => { const x = { a: first, c: 0, body: i, e: i, kind, name, own: '', parent: stack.length ? stack[stack.length - 1] : null, w, top: true }; nodes.push(x); stack.push(x); };
      if ((m = /^(?:async\s+|static\s+)?(?:def|func)\s+(\w+)/.exec(t))) n('fn', m[1]); else if ((m = /^(?:class|enum|signal|class_name)\s+(\w+)/.exec(t))) n('class', m[1]);
      else if (fam === 'gd' && (m = /^(?:static\s+)?(?:var|const)\s+(\w+)/.exec(t))) n('data', m[1]); else if (fam === 'py' && (m = /^(\w+)\s*(:[^=]+)?=(?!=)/.exec(t))) n(/=\s*lambda\b/.test(t) ? 'fn' : 'data', m[1]);
    }
    if (l.trim() || inside.has(i)) last = i;
  }
  for (const n of stack) n.e = last; return { nodes, bad: d > 0 };
}
function lua(code) {
  const nodes = [], stack = [], L = code.split('\n'); let bad = false, n = null;
  L.forEach((l, i) => { for (const m of l.matchAll(/\b(function|do|if|repeat|end|until)\b|[{}]/g)) { const t = m[0];
    if (t === 'end' || t === 'until' || t === '}') { const o = stack.pop(); if (!o || (t === '}') !== (o.t === '{')) { bad = true; if (o && t === '}') stack.push(o); continue; } o.n.e = i; continue; }
    const before = l.slice(0, m.index), named = t === 'function' && /^function\s+((?:\w+[.:])*)(\w+)/.exec(l.slice(m.index)), set = /((?:\w+[.:])*)(\w+)\s*=\s*$/.exec(before) || (!before.trim() && i && /((?:\w+[.:])*)(\w+)\s*=\s*$/.exec(L[i - 1]));
    const q = named || set; n = { a: i, c: m.index, body: i, e: i, kind: t === 'function' ? (q ? 'fn' : 'block') : t === '{' && q ? 'data' : 'block', name: q ? q[2] : '', own: q ? q[1].replace(/[.:]$/, '') : '', parent: stack.length ? stack[stack.length - 1].n : null, top: true };
    if (t === 'function' && !q && !stack.some((x) => x.n.kind === 'fn') && /^[\w.:]+\s*\(/.test(before)) n.kind = 'call'; nodes.push(n); stack.push({ t, n }); } });
  for (const o of stack) { bad = true; o.n.open = true; o.n.e = L.length - 1; } return { nodes, bad };
}
// Blade: @section, @push, @if ... with their @end, and the PHP or script in between left alone.
function blade(text) {
  const nodes = [], stack = [], code = text.replace(/\{\{--[\s\S]*?--\}\}|<!--[\s\S]*?-->|@verbatim[\s\S]*?@endverbatim/g, blank); let bad = false;
  code.split('\n').forEach((l, i) => { for (const m of l.matchAll(/(?<![\w@])@(end)?(section|push|prepend|pushOnce|component|slot|fragment|once|if|foreach|forelse|for|while|switch|auth|guest|can|unless|isset|env|error|hasSection|show|stop|overwrite|append)\b(?:\s*\(\s*['"]([^'"]*)['"]\s*(,)?)?/gi)) {
    const [, end, w, name, comma] = m; if (!end && /^(show|stop|overwrite|append)$/i.test(w) || end) { const t = end ? w : 'section', k = stack.findLastIndex((o) => o.w === t); if (k < 0) { bad = end && !/^empty$/.test(w) ? true : bad; continue; } if (k < stack.length - 1) bad = true; stack.length = k + 1; stack.pop().n.e = i; continue; }
    const big = /^(section|push|prepend|pushOnce|component|slot|fragment)$/.test(w), n = { a: i, c: m.index, body: i, e: i, kind: big ? 'fn' : 'block', name: big ? name || '' : '', own: '', parent: stack.length ? stack[stack.length - 1].n : null, top: true }; nodes.push(n);
    if (!(w === 'section' && comma)) stack.push({ w, n }); } });
  for (const o of stack) { bad = true; o.n.open = true; o.n.e = o.n.a; } return { nodes, bad };
}

function read(text, file) {
  const fam = family(file); if (!fam) return null; text = text.replace(/\r\n/g, '\n'); if (fam === 'blade') return { ...blade(text), fam, code: text };
  const ext = path.extname(file).slice(1).toLowerCase(); if (/^(vue|svelte|astro|html?)$/.test(ext)) { let p = 0, t = ''; for (const m of text.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/gi)) { const a = m.index + m[1].length; t += blank(text.slice(p, a)) + m[2]; p = a + m[2].length; } text = t + blank(text.slice(p)); }
  const M = mask(text, fam, ext); let r;
  if (fam === 'py' || fam === 'gd') r = indented(M.code, fam, M.strs, text); else if (fam === 'lua') r = lua(M.code);
  else { const defs = [], code = fam === 'c' ? preprocessor(M.code, defs) : M.code, L = text.split('\n'); r = brackets(code, fam);
    for (const n of r.nodes) { n.raw = /^\s*typedef/.test(n.head) ? L[n.a] : ''; describe(n, fam); }
    for (const n of r.nodes) if (n.kind === 'block' && n.top && (n.str || /^\s*(Route::|beforeEach|afterEach|beforeAll|afterAll|describe|it|test)\b/.test(n.head || '')) && (n.cb || /^\s*(Route::|it\b|test\b|todo\b)/.test(n.head)) && /^\s*[\w$:\\.]+\s*\(/.test(n.head) && !/^\s*(\$|this\b)/.test(n.head)) { let q = n.parent; while (q && !(q.kind === 'fn' && q.name) && !(q.kind === 'class' && q.name)) q = q.parent; if (!q) n.kind = 'call'; }
    r.nodes.push(...defs); }
  return { ...r, bad: r.bad || M.open, fam, code: M.code, strs: M.strs, text };
}

// The smallest named thing round a line: a function, class, route, test, or a list outside any function. Null when there is none.
function around(tree, i) {
  const size = (n) => n.e - n.a, inner = (x, y) => size(x) - size(y) || y.c - x.c, here = tree.nodes.filter((n) => n.a <= i && i <= n.e);
  const inFn = (n) => { for (let q = n.parent; q; q = q.parent) if (q.kind === 'fn') return true; return false; };
  const arrowArg = (n) => !n.top && !n.parent?.top; // `get: fn () =>` handed to a call belongs to the function round it
  return here.filter((n) => (n.kind === 'class' && n.body >= 0) || (n.kind === 'fn' && !(tree.fam !== 'js' && !n.top) && !(arrowArg(n))) || n.kind === 'call' || (n.kind === 'data' && n.top && n.e > n.a && !inFn(n))).sort(inner)[0] || null;
}
module.exports = { read, around, mask, family, width };
