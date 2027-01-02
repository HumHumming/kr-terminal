// The whole bill: every model call of every session, price-weighted, and how much of it the terminal really took off.
// Used by audit.js. Amounts are US dollars at Anthropic's list prices (platform.claude.com, about-claude/pricing; check them there, prices change).
// A subscription is not billed this way, and how its limits weigh each kind of token is not published: use the shares and the trend.
'use strict';
const crypto = require('crypto');
// $ per million input tokens, and the cache-read multiplier. Writes: 5 minutes x1.25, 1 hour x2. Output x5.
const PRICES = [[/fable-5-2|mythos-5-2/, 8, .025], [/fable-5-1|mythos-5-1/, 10, .025], [/fable|mythos/, 10, .1], [/opus-5-[56]/, 4, .05], [/opus-4-1|opus-4-2025|opus-4$/, 15, .1], [/opus/, 5, .1], [/sonnet-5-[56]/, 2, .05], [/sonnet-5/, 2, .1], [/sonnet/, 3, .1], [/haiku-5/, .1, .1], [/haiku/, 1, .1]];
const price = (model, ctx = 0) => { const p = PRICES.find(([re]) => re.test(model || '')) || [0, 4, .05]; const i = p[1] * (/haiku-5/.test(model || '') && ctx > 1e5 ? 5 : 1) / 1e6; return { in: i, read: i * p[2], w5: i * 1.25, w1h: i * 2, out: i * 5 }; };
const parts = (c) => { const p = price(c[6], c[1] + c[2] + c[3] + c[4]); return { read: c[2] * p.read, write: c[1] * p.in + c[3] * p.w5 + c[4] * p.w1h, out: c[5] * p.out }; }; // c = [time, in, read, w5, w1h, out, model]
const call = (t, u, model) => { const cc = u.cache_creation || {}, all = u.cache_creation_input_tokens || 0, w1h = Math.min(all, cc.ephemeral_1h_input_tokens || 0); return [t, u.input_tokens || 0, u.cache_read_input_tokens || 0, all - w1h, w1h, u.output_tokens || 0, model]; };
const CPT = 2; // characters per token of terminal output and code: median of 2,653 of our own results (work/chars_per_token.js)
const IDLE = 4.5 * 6e4; // a subagent's cache lives 5 minutes, a main session's an hour (5 minutes with an API key)

// Text the session was shown again: lines it already had since the last compact, in runs of 160+ chars.
const norm = (l) => l.replace(/^[\s>]*(?:[\w./\\: -]+?[:-])?\d+(\t|→|: |[:-])/, '').trim();
function repeats() {
  let seen = new Set(); const h = (s) => crypto.createHash('md5').update(s).digest('base64').slice(0, 9);
  return { forget() { seen = new Set(); }, show(text) {
    let again = 0, rc = 0; const end = () => { if (rc >= 160) again += rc; rc = 0; };
    for (const l of text.split('\n')) { const n = norm(l); if (n.length < 4) { if (rc) rc += l.length; continue; } const k = h(n); if (seen.has(k)) rc += l.length + 1; else { end(); seen.add(k); } }
    end(); return again;
  } };
}

// A ledger row that can be compared fairly: the same output, as it came and as it was shown. null for the others: kr log or kr read against a whole file nobody
// may have read, or a kept test result that saved time, not text. Claude Code itself shows at most SHOWN characters of a command, so more than that was never saved.
const SHOWN = 30000, FAIR = /^(hook|run|filter|cache-miss|grep)$/;
const fair = (r) => (FAIR.test(r.kind) && r.before > 0 ? { before: Math.max(Math.min(r.before, SHOWN), Math.min(r.after || 0, r.before)), after: r.after || 0 } : null);
// The hook's trims as a share of everything the terminal showed since the day of the first one. Needs the counts kr audit keeps; null without them.
function hookShare(rows, cacheFile) {
  const fs = require('fs'), path = require('path'); let cache, made; try { made = fs.statSync(cacheFile).mtimeMs; cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { return null; }
  const day = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }, mine = rows.filter((r) => r.src === 'hook' && r.session && r.t <= made); if (!mine.length) return null;
  const from = day(mine.reduce((t, r) => Math.min(t, r.t), Infinity)), ids = new Set(); let shown = 0, saved = 0; for (const [f, x] of Object.entries(cache)) { ids.add(path.basename(f.replace(/\\/g, '/'), '.jsonl')); for (const [d, t] of Object.entries((x.stats && x.stats.text) || {})) if (d >= from) shown += t[0]; }
  for (const r of mine) { const [s, a] = String(r.session).split('.'), f = fair(r); if (f && ids.has(a ? `agent-${a}` : s)) saved += f.before - f.after; }
  return shown ? { pct: (100 * saved / (shown + saved)).toFixed(1), saved, all: shown + saved, from, to: day(made) } : null;
}

const bucket = () => ({ calls: 0, ctx: 0, read: 0, write: 0, out: 0, cost: 0, saved: 0, trims: 0, shown: 0, again: 0, readShown: 0, readAgain: 0, compacts: 0, idle: 0 });
// files: [{ id, session, sub, stats: { calls, compacts, text } }]; rows: the ledger; day: ms -> 'YYYY-MM-DD'
function summary(files, rows, day) {
  const days = {}, at = (t) => days[day(t)] || (days[day(t)] = bucket()), byId = new Map();
  for (const f of files) {
    byId.set(f.id, f);
    let q = null; for (const c of f.stats.calls.sort((x, y) => x[0] - y[0])) {
      const b = at(c[0]), x = parts(c), ctx = c[1] + c[2] + c[3] + c[4]; b.calls++; b.ctx += ctx; b.read += x.read; b.write += x.write; b.out += x.out; b.cost += x.read + x.write + x.out;
      // the whole context written again after a pause, with no compact in between: the cache had died
      if (q && c[0] - q[0] > IDLE && q.ctx > 3e4 && c[2] < q.ctx / 2 && c[3] + c[4] > q.ctx * .4 && !f.stats.compacts.some((t) => t > q[0] && t <= c[0])) b.idle += x.write;
      q = c; q.ctx = ctx; }
    for (const t of f.stats.compacts) at(t).compacts++;
    for (const [d, x] of Object.entries(f.stats.text)) { const b = days[d] || (days[d] = bucket()); b.shown += x[0]; b.again += x[1]; b.readShown += x[2]; b.readAgain += x[3]; }
  }
  let unplaced = 0;
  for (const r of rows) {
    if (r.src !== 'hook' || !(r.before > r.after)) continue; const [s, agent] = String(r.session || '').split('.'), f = byId.get(agent ? `agent-${agent}` : s);
    if (!f) { unplaced += r.before - r.after; continue; }
    // trimmed text would have been written to the cache once and read again by every later call until the next compact
    const until = f.stats.compacts.find((t) => t > r.t) || Infinity; const later = f.stats.calls.filter((c) => c[0] > r.t && c[0] < until), n = later.length, p = price(n ? later[0][6] : '');
    at(r.t).trims++;
    if (n) at(r.t).saved += (r.before - r.after) / CPT * ((f.sub ? p.w5 : p.w1h) + p.read * (n - 1));
  }
  return { days, unplaced };
}
const sum = (days, from, to = '9') => Object.entries(days).filter(([d]) => d >= from && d <= to).reduce((t, [, b]) => { for (const k in t) t[k] += b[k]; return t; }, bucket());
const pc = (a, b) => (b > 0 ? (100 * a / b).toFixed(1) + '%' : '-');
const share = (b) => !b.trims ? '-' : pc(b.saved, b.cost + b.saved).replace(/^0\.0%$/, 'under 0.1%'); // of the bill as it would have been without the terminal

const COLS = ['calls', 'context per call', '$ list price', 're-sent', 'new context', 'output', 'cache died', 'shown again', 'terminal took off'];
const cells = (b, fmt) => [fmt(b.calls), b.calls ? fmt(b.ctx / b.calls) : '-', b.cost.toFixed(b.cost < 100 ? 2 : 0), pc(b.read, b.cost), pc(b.write, b.cost), pc(b.out, b.cost), pc(b.idle, b.cost), pc(b.again + b.readAgain, b.shown + b.readShown), share(b)];
const NOTES = [
  '$ is what the calls would cost at list prices per model, not what a subscription pays. Compare the shares and the trend.',
  '"cache died" is part of "new context": the whole conversation paid for again after a pause (over 5 minutes in a subagent; in a main session over an hour with a subscription, over 5 minutes with an API key).',
  '"terminal took off" is measured: each trimmed text, written once and re-read by every later call until the next compact, as a share of the bill without the terminal. Only the hook counts: kr log or kr read are compared with a whole file nobody may have read, so they are left out. Only trims recorded with a session count; - means none.',
  '"shown again" is terminal and file-reading output the session already had since its last compact. It should go down.',
  'Fewer calls from kr def or --body are not in "terminal took off": there is no way to see a call that never happened. Watch "calls" and "$".'];
const periods = (s, today, week, month) => [['today', sum(s.days, today)], ['last 7 days', sum(s.days, week)], ['last 30 days', sum(s.days, month)]];
function text(s, p, fmt) {
  const w = COLS.map((c) => c.length + 2);
  return ['The whole bill  (every model call, measured)', '  ' + ''.padEnd(13) + COLS.map((c, i) => c.padStart(w[i])).join(''),
    ...p.map(([n, b]) => '  ' + n.padEnd(13) + cells(b, fmt).map((c, i) => String(c).padStart(w[i])).join('')), ...NOTES.map((n) => '  ' + n),
    ...(s.unplaced ? [`  ${fmt(s.unplaced / CPT)} trimmed tokens belong to no known session (mostly tests while it was built): not counted here.`] : [])].join('\n');
}
module.exports = { SHOWN, fair, hookShare, CPT, price, call, parts, repeats, summary, sum, share, periods, cells, COLS, NOTES, text, pc };
