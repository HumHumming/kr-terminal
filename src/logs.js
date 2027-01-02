// Server logs for `kr log`: Laravel (storage/logs/laravel.log), PHP's error_log, and access logs of Apache, nginx and LiteSpeed.
// Each gives { lines to print, shown: how many lines of the log they stand for }, or null when the text is another kind of log.
'use strict';
const HEAD = [/^\[(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d)[^\]]*\] ([\w.-]+)\.(DEBUG|INFO|NOTICE|WARNING|ERROR|CRITICAL|ALERT|EMERGENCY): ?(.*)$/, /^\[(\d\d-\w{3}-\d{4} \d\d:\d\d:\d\d)[^\]]*\] (PHP )?(Fatal error|Parse error|Recoverable fatal error|Warning|Notice|Deprecated|User \w+|Strict Standards): +(.*)$/i];
const head = (l) => { let m = HEAD[0].exec(l); if (m) return { t: m[1].replace('T', ' '), level: m[3], msg: m[4] }; m = HEAD[1].exec(l); return m ? { t: m[1], level: m[3].toUpperCase(), msg: m[4] } : null; };
const LOUD = /^(ERROR|CRITICAL|ALERT|EMERGENCY|WARNING|FATAL ERROR|PARSE ERROR|RECOVERABLE)/;
const hide = (s) => s.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<mail>').replace(/\b(Bearer\s+|(?:password|passwd|secret|token|api_?key|authorization)["'\s:=>]+)[^\s"',)}]+/gi, '$1<hidden>');
// SQL with its values left out: the same query for two customers is one problem. The names in `…` or "…" tell two queries apart.
const sqlText = (s) => s.replace(/(\bvalues\s*)\(.*$/is, '$1(…)').replace(/(\bin\s*)\((?!\s*select)[^)]*\)/gi, '$1(…)').replace(/(\s(?:=|<=|>=|<>|!=|<|>|(?:not )?i?like)\s)(?![`"(]).*?(?=\s+(?:and|or|order by|group by|limit|having|for update|union|where)\b|\)|,\s*[`"]|$)/gis, '$1?');
const split = (msg) => { const k = msg.search(/\((?:Connection: [^)]*?, )?SQL: /); return k < 0 ? [msg, ''] : [msg.slice(0, k).trim(), msg.slice(k).replace(/^\((?:Connection: [^)]*?, )?SQL: /, '').replace(/\)\s*$/, '')]; };
const loose = (s) => s.replace(/'[^']*'|"[^"]*"/g, "'…'").replace(/0x[0-9a-f]+|\b[0-9a-f]{8,}(-[0-9a-f]{4,})*\b|\d+([.:,]\d+)*/gi, '#').replace(/<mail>|\s+/g, ' ');
const key = (msg) => { const [m, sql] = split(msg); return loose(m) + (sql ? '|' + sql.trim().slice(0, 6).toLowerCase() + (sql.match(/`[^`]+`|"[^"]+"/g) || []).join('') : ''); };

function app(lines, { grep = null, tail = 5, cut, rare }) {
  const at = []; lines.forEach((l, i) => { const h = l[0] === '[' && head(l); if (h) at.push({ ...h, i }); }); if (!at.length || (lines.length > 50 && at.length < lines.length / 2000)) return null;
  const roots = new Map(); for (const l of lines) { const m = /([A-Za-z]:)?[\\/][^\s"'(]*?(?=[\\/]vendor[\\/])/.exec(l); if (m) roots.set(m[0], (roots.get(m[0]) || 0) + 1); } const root = [...roots].sort((a, b) => b[1] - a[1]).map((r) => r[0])[0];
  const rel = (p) => { p = p.replace(/\\\\/g, '\\'); const r = root && root.replace(/\\\\/g, '\\'); return (r && p.startsWith(r) ? p.slice(r.length + 1) : p.replace(/^.*[\\/]public_html[\\/]/, '').replace(/^([A-Za-z]:)?[\\/](Users|home)[\\/][^\\/]+[\\/]/i, '~/')).replace(/\\/g, '/'); };
  const groups = new Map(), levels = new Map(), seen = [];
  at.forEach((h, n) => {
    const body = lines.slice(h.i + 1, n + 1 < at.length ? at[n + 1].i : lines.length); levels.set(h.level, (levels.get(h.level) || 0) + 1);

    const stop = body.findIndex((l) => /^(\[stacktrace\]|Stack trace:|#\d+ )/i.test(l)), more = (stop < 0 ? body : body.slice(0, stop)).join(' ').trim(), full = (h.msg + (more ? ' ' + more : ''));
    const ctx = full.search(/ \{"(?:[\w.-]+)":/), ex = /"exception":"\[object\] \(([\w\\]+)\(code: [^)]*\)+: /.exec(full) || /^Uncaught ([\w\\]+)(?:: )/.exec(full), where = /\bat ((?:[A-Za-z]:)?[\\/][^"]*?):(\d+)\)/.exec(full) || /\bin ((?:[A-Za-z]:)?[\\/]\S*?)(?::| on line )(\d+)/.exec(full);
    const type = ex ? ex[1].split('\\').pop() : '', msg = (ctx > 0 ? full.slice(0, ctx) : full).replace(/^Uncaught [\w\\]+: /, ''), extra = ctx > 0 && !ex ? full.slice(ctx + 1) : ctx > 0 ? full.slice(ctx + 1).replace(/,?"exception":".*$/s, '}').replace(/^\{\}$/, '') : '';
    const frames = body.map((l) => /^#\d+ (.*?)\((\d+)\): (.*)$/.exec(l)).filter(Boolean), outside = (f) => /[\\/]vendor[\\/]|[\\/]public[\\/]index\.php$|[\\/](artisan|server\.php)$/.test(f);
    const vendor = frames.filter((f) => outside(f[1])).length, own = where && !outside(where[1]) ? [where[1], where[2], ''] : (frames.find((f) => !outside(f[1])) || []).slice(1);
    const [m, sql] = split(msg);
    const text = hide(`${type ? type + ': ' : ''}${m.replace(/ in ((?:[A-Za-z]:)?[\\/]\S*?)(?::| on line )\d+.*$/, '')}${sql ? ' SQL: ' + sqlText(sql) : ''}`); seen.push([h, text, `${h.level}|${type}|${key(text)}|${loose(extra)}`]);
    if (grep ? ![lines[h.i], ...body].some((l) => grep.test(l)) : !LOUD.test(h.level)) return;
    const k = [h.level, type, key(hide(msg)), own[0] || '', own[0] ? own[1] : ''].join('|'), g = groups.get(k);
    if (g) { g.n++; g.last = h.t; g.lastLine = h.i + 1; g.vendor = Math.max(g.vendor, vendor); return; }
    groups.set(k, { n: 1, line: h.i + 1, first: h.t, last: h.t, level: h.level, text, extra: hide(extra), vendor, own: own[0] ? `${rel(own[0])}:${own[1]}${own[2] ? ` (called ${own[2].replace(/\\\\/g, '\\').replace(/\(.*$/, '').split('\\').pop()})` : ''}` : '', at: !own[0] && where ? `${rel(where[1])}:${where[2]}` : '' });
  });
  const quiet = [...levels].filter(([l]) => !LOUD.test(l)).map(([l, n]) => `${n} ${l}`).join(', '), gs = [...groups.values()].sort((a, b) => (/^WARN|^NOTICE|^DEPR/.test(a.level) - /^WARN|^NOTICE|^DEPR/.test(b.level)) || b.n - a.n || a.line - b.line), res = [];
  res.push(`${at.length} entries from ${at[0].t} to ${at[at.length - 1].t}, ${gs.length} distinct ${grep ? 'matches' : 'problems'}${!grep && quiet ? ` (${quiet} not listed: use --grep)` : ''}`);
  for (const g of gs.slice(0, 40)) {
    res.push(`line ${g.line}${g.n > 1 ? ` (×${g.n}, ${g.first} to ${g.last}, last at line ${g.lastLine})` : ` (${g.first})`} ${g.level}: ${cut(g.text, 300)}${g.extra ? '  ' + cut(g.extra, 160) : ''}`);
    if (g.own || g.at || g.vendor) res.push(`    at ${g.own || g.at || 'no frame of the app itself'}${g.vendor ? `   [${g.vendor} vendor frames]` : ''}`); }
  if (gs.length > 40) res.push(`[kr] … ${gs.length - 40} more, each rarer than these; narrow with --grep`);
  const out = new Set(gs.slice(0, 40).map((g) => g.line)); if (tail > 0) for (const [h] of seen.slice(-tail)) out.add(h.i + 1);
  const odd = grep ? [] : rare(seen.map(([h, t, k]) => ({ n: h.i + 1, text: `${h.t} ${h.level}: ${t}`, key: k, skip: LOUD.test(h.level) || out.has(h.i + 1) }))); res.push(...odd); for (const o of odd.slice(1)) out.add(parseInt(o.slice(5), 10));
  if (tail > 0) res.push(`[kr] the last ${Math.min(tail, seen.length)} entries (values and mail addresses left out; kr read <file> <line> shows one in full)`, ...seen.slice(-tail).map(([h, t]) => `line ${h.i + 1} ${h.t} ${h.level}: ${cut(hide(t), 160)}`));
  return { lines: res, shown: out.size };
}

const ACCESS = /^(?:"?[\w.:*-]+"? )?"?([\da-fA-F.:]{3,}|[\w.-]+)"? \S+ (?:"[^"]*"|\S+) \[([^\]]+)\] "([^"]*)" (\d{3}) /;
function access(lines, { grep = null, ips = false, cut }) {
  const some = lines.filter((l) => l.trim()).slice(0, 60); if (!some.length || some.filter((l) => ACCESS.test(l)).length < some.length * .6) return null;
  const by = new Map(), people = new Set(), classes = {}; let n = 0, other = 0, from = '', to = '';
  lines.forEach((l, i) => { if (!l.trim() || (grep && !grep.test(l))) return; const m = ACCESS.exec(l); if (!m) { other++; return; } const [, ip, t, req, status] = m, [verb, url = ''] = req.split(' '); n++; from = from || t; to = t; people.add(ip); classes[status[0]] = (classes[status[0]] || 0) + 1;
    const p = hide((/^[A-Z]{3,8}$/.test(verb) ? verb + ' ' : '') + url.replace(/[?#].*$/, '').replace(/\/(\d+|[0-9a-f]{12,}(-[0-9a-f]+)*|[0-9a-f]{8}-[0-9a-f-]{27}|[\w-]{32,})(?=\/|$)/gi, '/#')) || '(no request)', k = status + ' ' + p; const g = by.get(k) || { status, p, n: 0, who: new Map(), line: i + 1, first: t }; by.set(k, g); g.n++; g.last = t; g.who.set(ip, (g.who.get(ip) || 0) + 1); });
  const short = (t) => t.replace(/ [+-]\d{4}$/, ''), res = [`${n} requests from ${short(from)} to ${short(to)}, ${people.size} visitors. ${Object.keys(classes).sort().reverse().map((c) => `${c}xx: ${classes[c]}`).join(', ')}${other ? `. ${other} lines of another form` : ''}`];
  const show = (c, max, title) => { const g = [...by.values()].filter((x) => c.test(x.status)).sort((a, b) => b.n - a.n); if (!g.length) return; res.push(`[kr] ${title}`, ...g.slice(0, max).map((x) => `${x.status} ×${x.n}  ${cut(x.p, 160)}   ${ips ? [...x.who].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([ip, k]) => `${ip} ×${k}`).join(', ') + (x.who.size > 5 ? ` and ${x.who.size - 5} more` : '') : `${x.who.size} visitor${x.who.size > 1 ? 's' : ''}`}${x.n > 1 ? `, ${short(x.first)} to ${short(x.last)}` : `, ${short(x.first)}`}, line ${x.line}`)); if (g.length > max) res.push(`[kr] … ${g.length - max} more (${g.slice(max).reduce((s, x) => s + x.n, 0)} requests); narrow with --grep`); };
  show(/^5/, 30, 'server errors (5xx)'); show(/^4/, 25, 'not found, refused (4xx)'); show(/^[123]/, 10, 'the rest, most asked for first');
  if (!ips) res.push('[kr] visitors are counted, not named: --ips shows the addresses'); return { lines: res, shown: n ? by.size : 0 };
}
module.exports = { app, access, hide };
