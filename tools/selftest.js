// Self-test of def, calls, read and grep --body.   node selftest.js
// node selftest.js <folder>...  checks on real code that every function block has balanced brackets.
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process'), assert = require('assert');
const kr = require('../src/kr.js'), KR = path.join(__dirname, '../src/kr.js');
if (process.argv[2]) {
  let ok = 0, bad = 0, one = 0; const ex = [];
  const bare = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g, '').replace(/\/(?![/*\s])(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\\\n[])+\/[gimsuy]*/g, '').replace(/\/\/.*/g, '');
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (/^(node_modules|vendor|\.git|Intermediate|Saved|Binaries)$/i.test(e.name)) continue; const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (/\.(js|mjs|cpp|h|cs|java|ts)$/.test(e.name) && fs.statSync(p).size < 1e6) { const L = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n').split('\n');
      for (const o of kr.outline(L)) { const i = +o.split('\t')[0] - 1; if (/;\s*$/.test(L[i]) && !/[{=]/.test(L[i])) continue; const [a, b] = kr.blockAt(L, i, p); const t = bare(L.slice(a, b + 1).join('\n')), bal = (t.match(/{/g) || []).length === (t.match(/}/g) || []).length; if (a === b) one++; if (bal) ok++; else { bad++; if (ex.length < 6) ex.push(`${p}:${i + 1}-${b + 1}`); } } } } };
  process.argv.slice(2).forEach(walk); console.log(`${ok + bad} blocks, ${ok} balanced (${(ok / (ok + bad) * 100).toFixed(1)}%), ${one} on one line`); if (ex.length) console.log('look at:\n' + ex.join('\n')); process.exit();
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-self-')), w = (f, t) => fs.writeFileSync(path.join(dir, f), t);
const run = (...a) => cp.spawnSync(process.execPath, [KR, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, KR_STATE: path.join(dir, '.state') } });
w('a.js', 'const pick = (x) => {\n  if (x) {\n    return 1;\n  }\n  return say("one, (two)", x);\n};\n\nclass Box {\n  open(k) {\n    return pick(k);\n  }\n}\nsay(\'b\');\n');
w('b.cpp', '#include "b.h"\nvoid AFoo::Tick(float Dt)\n{\n#if DEBUG\n\tLog();\n#endif\n\tif (Dt > 0)\n\t{\n\t\tMove(Dt);\n\t}\n}\n\nint AFoo::Move(float D)\n{\n\treturn 2;\n}\n');
w('b.h', 'class AFoo\n{\npublic:\n\tvoid Tick(float Dt);\n\tint Move(float D);\n};\n');
w('c.py', 'def outer(a,\n          b\n):\n    x = 1\n\n    return x\n\ndef other():\n    return outer(1, 2)\n');
w('d.lua', 'local function hit(p)\n  if p then\n    p:go()\n  end\nend\nfunction Mod.run(p)\n  hit(p)\nend\n');
w('e.md', '# Top\nintro\n## Part\nfind me\n### Deep\nx\n## Next\ny\n');
try {
  let r = run('def', 'pick'); assert(/> 1\tconst pick/.test(r.stdout) && /6\t};/.test(r.stdout) && !/class Box/.test(r.stdout) && /also in: .*a\.js:10/.test(r.stdout), 'js: ' + r.stdout);
  r = run('def', 'open'); assert(/9\t {2}open\(k\)/.test(r.stdout) && /11\t {2}}/.test(r.stdout), 'js method: ' + r.stdout);
  r = run('def', 'Tick'); assert(/> 2\tvoid AFoo::Tick/.test(r.stdout) && /11\t}/.test(r.stdout) && !/13\t/.test(r.stdout) && /b\.h:4/.test(r.stdout), 'c++: ' + r.stdout);
  r = run('def', 'AFoo::Move'); assert(/13\tint AFoo::Move/.test(r.stdout), 'c++ qualified: ' + r.stdout);
  r = run('def', 'outer'); assert(/> 1\tdef outer/.test(r.stdout) && /6\t {4}return x/.test(r.stdout) && !/8\tdef/.test(r.stdout), 'python: ' + r.stdout);
  r = run('def', 'hit'); assert(/5\tend/.test(r.stdout) && !/6\tfunction/.test(r.stdout), 'lua: ' + r.stdout);
  assert.strictEqual(run('def', 'nothere').status, 1, 'unknown name exits 1');
  r = run('grep', 'find me', '--body'); assert(/3\t## Part/.test(r.stdout) && /6\tx/.test(r.stdout) && !/## Next/.test(r.stdout), 'markdown section: ' + r.stdout);
  r = run('grep', 'find me'); assert(/e\.md/.test(r.stdout) && /4: find me/.test(r.stdout), 'grep without a path searches the folder: ' + r.stdout);
  r = run('calls', 'say'); assert(/a\.js:5\t"one, \(two\)", x\n/.test(r.stdout) && /a\.js:13\t'b'/.test(r.stdout), 'calls: ' + r.stdout);
  r = run('read', 'a.js', '1-2', '5', 'c.py', '1-2', 'gone.txt'); assert(/a\.js \(13 lines\)/.test(r.stdout) && /2\t.*\n…\n5\t/.test(r.stdout) && /c\.py \(9 lines\)\n1\tdef/.test(r.stdout) && /gone\.txt: ENOENT/.test(r.stdout), 'read many: ' + r.stdout);
  r = run('read', 'a.js', '2-3'); assert.strictEqual(r.stdout, '2\t  if (x) {\n3\t    return 1;\n', 'read one stays plain');
  r = run('wait', 'a.js', '--for', 'class Box'); assert(r.status === 0 && /\[kr\] done after 0 s/.test(r.stdout) && /say\('b'\)/.test(r.stdout), 'wait, already there: ' + r.stdout);
  r = run('wait', 'a.js', '--for', 'never', '--timeout', '1'); assert(r.status === 124 && /still waiting after 1 s/.test(r.stdout) && /Call the same command again/.test(r.stdout) && /say\('b'\)/.test(r.stdout), 'wait, own timeout: ' + r.stdout);
  r = run('wait', 'a.js', '--gone', '--timeout', '1'); assert(/is still there/.test(r.stdout), 'wait, lock still there: ' + r.stdout);
  assert.strictEqual(run('wait', 'nofile', '--gone').status, 0, 'wait, lock gone');
  r = run('run', '--', 'node', '-e', 'console.log(process.argv.slice(1).join("|"))', 'a b', "it's", '$HOME'); assert(/^a b\|it's\|\$HOME$/m.test(r.stdout), 'run keeps quotes: ' + r.stdout + r.stderr);
  r = run('run', '--', 'echo one && echo two'); assert(/one\ntwo/.test(r.stdout), 'run takes a whole shell command: ' + r.stdout);
  console.log('ok: kr self-tests passed');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
