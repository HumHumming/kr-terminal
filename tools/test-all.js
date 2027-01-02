// Every self-test, each with its own empty home, temp and state folder, at most 3 at a time.   node tools/test-all.js
// Works in our own folder and in the copy others get. No past sessions, no network.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawn, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), AT_ONCE = 3, LIMIT = 300000, WIN = process.platform === 'win32';
const TESTS = {
  hook: ['src/hook.js', '--test'], kr: ['tools/selftest.js'], blocks: ['tools/blocks-test.js'], map: ['tools/map-test.js'], find: ['tools/findtest.js'], port: ['tools/porttest.js'], cloud: ['tools/cloudtest.js'], install: ['tools/install-test.js'],
  audit: ['src/audit.js', '--test'],
};
if (fs.existsSync(path.join(ROOT, 'tools/break.js'))) TESTS.break = ['tools/break.js'];
const all = fs.mkdtempSync(path.join(os.tmpdir(), 'kr test ')), left = Object.entries(TESTS), failed = []; // the space is on purpose

function run([name, [file, ...args]]) {
  return new Promise((done) => {
    const dir = path.join(all, name), home = path.join(dir, 'home'), tmp = path.join(dir, 'tmp'), t0 = Date.now(); let out = '', late = false;
    for (const d of [home, tmp]) fs.mkdirSync(d, { recursive: true });
    const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp, KR_STATE: path.join(dir, 'state') };
    for (const k of Object.keys(env)) if (/^(KR_(?!STATE$)|XDG_|CLAUDE_(?!CODE_REMOTE$))/.test(k)) delete env[k]; // nothing of the session that starts this
    const p = spawn(process.execPath, [path.join(ROOT, file), ...args], { cwd: dir, env, detached: !WIN, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (d) => { out += d; });
    const timer = setTimeout(() => { late = true; if (WIN) spawnSync('taskkill', ['/pid', String(p.pid), '/t', '/f']); else try { process.kill(-p.pid, 'SIGKILL'); } catch { /* just ended */ } }, LIMIT);
    p.on('close', (code, signal) => {
      clearTimeout(timer); const ok = code === 0 && !late; if (!ok) failed.push(name);
      console.log(`${ok ? 'ok    ' : 'FAILED'}  ${name.padEnd(8)} ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s  ${ok ? out.trim().split('\n').pop().slice(0, 120) : late ? `stopped after ${LIMIT / 1000} s` : `exit ${code === null ? signal : code}`}`);
      if (!ok) console.log(out.trim().split('\n').slice(-60).map((l) => '        ' + l.slice(0, 600)).join('\n'));
      done();
    });
  });
}
(async () => {
  const rg = spawnSync('rg', ['--version'], { encoding: 'utf8' });
  console.log(`${process.platform} ${process.arch}, node ${process.versions.node}, ${rg.error ? 'no ripgrep' : rg.stdout.split('\n')[0]}${process.env.CLAUDE_CODE_REMOTE === 'true' ? ', as on the web' : ''}`);
  const n = left.length; await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (left.length) await run(left.shift()); }));
  try { fs.rmSync(all, { recursive: true, force: true, maxRetries: 5 }); } catch (e) { console.log(`could not remove ${all}: ${e.code}`); }
  console.log(failed.length ? `\n${failed.length} of ${n} FAILED: ${failed.join(', ')}` : `\nall ${n} passed`); process.exitCode = failed.length ? 1 : 0;
})();
