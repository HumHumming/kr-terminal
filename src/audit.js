// kr audit: every model call in Claude Code's own transcripts, priced at list prices, and what the terminal took off.
// Reads <claude folder>/projects/**/*.jsonl as data only. Writes state/audit-cache.json. Nothing leaves this computer.
// Test: node audit.js --test
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), readline = require('readline');
const bill = require('./bill.js');
const CACHE_VERSION = 1; // raise when fileStats counts something new
const STATE = process.env.KR_STATE || path.join(__dirname, '..', 'state');
const PROJECTS = process.env.KR_CLAUDE_PROJECTS || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

const ls = (p) => { try { return fs.readdirSync(p); } catch { return []; } };
const two = (n) => String(n).padStart(2, '0');
const day = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const fmt = (n) => { n = Math.round(n); const a = Math.abs(n); return a >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : a >= 1e4 ? Math.round(n / 1e3) + 'k' : a >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n); };

function readLedger(file) {
  let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((l) => { try { const r = JSON.parse(l); return r && typeof r.t === 'number' ? [r] : []; } catch { return []; } });
}

// One transcript: its model calls, its compacts, and how much terminal and file text was shown (and shown again) per day.
async function fileStats(file) {
  const st = { v: CACHE_VERSION, calls: [], compacts: [], text: {} }, msgs = new Map(), uses = new Map(), rep = bill.repeats();
  for await (const line of readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
    if (!line.includes('"usage"') && !line.includes('"tool_result"') && !line.includes('"compact_boundary"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const t = Date.parse(o.timestamp), m = o.message; if (!t) continue;
    if (o.subtype === 'compact_boundary') { st.compacts.push(t); rep.forget(); continue; }
    for (const b of Array.isArray(m && m.content) ? m.content : []) {
      if (b.type === 'tool_use') uses.set(b.id, b.name);
      else if (b.type === 'tool_result' && /^(Bash|PowerShell|Read)$/.test(uses.get(b.tool_use_id))) {
        const c = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => x.text || '').join('') : '';
        const x = st.text[day(t)] || (st.text[day(t)] = [0, 0, 0, 0]), i = uses.get(b.tool_use_id) === 'Read' ? 2 : 0;
        x[i] += c.length; x[i + 1] += rep.show(c);
      }
    }
    // Claude Code repeats a message's usage on each of its records: keep one per message id.
    if (o.type === 'assistant' && m && m.usage && m.id && m.model !== '<synthetic>') msgs.set(m.id, { t: msgs.has(m.id) ? msgs.get(m.id).t : t, u: m.usage, model: m.model });
  }
  for (const { t, u, model } of msgs.values()) st.calls.push(bill.call(t, u, model));
  return st;
}

// <projects>/<folder>/<session>.jsonl and <projects>/<folder>/<session>/subagents/agent-*.jsonl
function transcriptFiles(root) {
  const out = [];
  for (const dir of ls(root)) for (const f of ls(path.join(root, dir))) {
    const p = path.join(root, dir, f);
    if (f.endsWith('.jsonl')) out.push({ file: p, session: f.slice(0, -6), sub: false });
    else for (const a of ls(path.join(p, 'subagents'))) if (/^agent-.*\.jsonl$/.test(a)) out.push({ file: path.join(p, 'subagents', a), session: f, sub: true });
  }
  return out;
}

// A file unchanged since the last run (same size and time) comes from the cache.
async function readTranscripts(root, cacheFile) {
  let cache = {}; try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* first run */ }
  const next = {}, files = [];
  for (const f of transcriptFiles(root)) {
    try {
      const { size, mtimeMs: mtime } = fs.statSync(f.file), c = cache[f.file];
      const stats = c && c.size === size && c.mtime === mtime && c.stats.v === CACHE_VERSION ? c.stats : await fileStats(f.file);
      next[f.file] = { size, mtime, stats }; files.push({ id: path.basename(f.file, '.jsonl'), session: f.session, sub: f.sub, stats });
    } catch { /* deleted or unreadable: skip it */ }
  }
  try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(next)); } catch { /* the cache is optional */ }
  return files;
}

async function main(args = []) {
  if (args.includes('--test')) return selfTest();
  process.stderr.write('[kr] reading the transcripts; the first run can take minutes\n');
  const now = Date.now(), files = await readTranscripts(PROJECTS, path.join(STATE, 'audit-cache.json'));
  const b = bill.summary(files, readLedger(path.join(STATE, 'ledger.jsonl')), day);
  console.log(bill.text(b, bill.periods(b, day(now), day(now - 6 * 864e5), day(now - 29 * 864e5)), fmt));
}

async function selfTest() {
  const assert = require('assert'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-audit-'));
  try {
    const ts = '2020-01-01T12:00:00.000Z', d = path.join(dir, 'projects', 'p'), text = Array.from({ length: 9 }, (_, i) => `some line of code number ${i} long enough`).join('\n');
    const reply = (id, out) => ({ type: 'assistant', timestamp: ts, message: { id, model: 'claude-opus-4-8', usage: { input_tokens: 0, output_tokens: out }, content: [{ type: 'tool_use', id: 't' + id, name: 'Bash' }] } });
    const result = (id) => ({ type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: 't' + id, content: text }] } });
    const w = (f, rows) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, rows.map((r) => typeof r === 'string' ? r : JSON.stringify(r)).join('\n')); };
    w(path.join(d, 's1.jsonl'), [reply('a', 100), reply('a', 100), result('a'), reply('b', 100), result('b'), 'not json "usage"']);
    w(path.join(d, 's1', 'subagents', 'agent-x.jsonl'), [reply('c', 200)]);
    for (const run of ['first', 'cached']) {
      const b = Object.values(bill.summary(await readTranscripts(path.join(dir, 'projects'), path.join(dir, 'cache.json')), [], day).days)[0];
      assert.strictEqual(b.calls, 3, run + ': each message once, the subagent included');
      assert(Math.abs(b.cost - 400 * 25e-6) < 1e-12, run + ': output at list price');
      assert(b.shown === 2 * text.length && b.again > 300, run + ': the same text shown twice is seen');
    }
    const H = 36e5, T0 = Date.parse(ts), u = (r, x, o) => ({ cache_read_input_tokens: r, cache_creation_input_tokens: x, cache_creation: { ephemeral_1h_input_tokens: x }, output_tokens: o }), M = 'claude-opus-4-8';
    const f = [{ id: 's', sub: false, stats: { calls: [bill.call(T0, u(0, 100, 10), M), bill.call(T0 + H, u(100, 50, 10), M), bill.call(T0 + 2 * H, u(150, 0, 0), M), bill.call(T0 + 4 * H, u(10, 0, 0), M)], compacts: [T0 + 3 * H], text: {} } }];
    const s = bill.summary(f, [{ t: T0 + 1, src: 'hook', before: 480, after: 80, session: 's' }, { t: T0, src: 'hook', before: 40, after: 0, session: 'gone' }, { t: T0 + 1, src: 'cli', before: 9000, after: 0, session: 's' }], () => 'd');
    assert(Math.abs(s.days.d.saved - 5e-6 * 400 / bill.CPT * 2.1) < 1e-12, 'a trim saves one write and the later reads, only until the compact');
    assert.strictEqual(s.unplaced, 40, 'trims of an unknown session are left out');
    console.log('ok: audit tests passed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { process.stderr.write(`[kr] ${e.message}\n`); process.exitCode = 2; });
module.exports = { main };
