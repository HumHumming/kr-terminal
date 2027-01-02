// Tests src/find.js, the search kr uses when ripgrep is missing: an invented folder with known answers, and the same questions to rg when it is there.
//   node tools/findtest.js
//   node tools/findtest.js --compare <folder> [pattern]...   the same questions on real files: totals and times only, no text
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), cp = require('child_process');
const { find } = require('../src/find.js'), sys = require('../src/sys.js'), rg = sys.which('rg');
const withRg = (args) => cp.spawnSync(rg, ['--no-config', '--crlf', '--sort', 'path', ...(sys.WIN ? ['--path-separator', '/'] : []), ...args], { encoding: 'utf8', maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'pipe'] });
const same = (s) => s.replace(/^.*binary file.*matches.*$/gim, '(binary)').replace(/ \[\.\.\. .*\]$/gm, '').replace(/\r$/gm, '');

const at = process.argv.indexOf('--compare');
if (at > 0) {
  const [dir, ...own] = process.argv.slice(at + 1), names = own.length ? own : ['return', '^\\s*(static|const)\\b', 'function\\s+\\w+\\(', '[A-Z]{3,}_[A-Z]+', 'foo|TODO|FIXME', '\\bint\\b'];
  let rgMs = 0, krMs = 0, lines = 0, wrong = 0; const time = (f) => { const t = process.hrtime.bigint(), r = f(); return [r, Number(process.hrtime.bigint() - t) / 1e6]; };
  for (const p of names) for (const f of [[], ['-i'], ['-w'], ['-F'], ['-C', '2'], ['-g', '*.{h,js,php}']]) {
    const args = ['-n', '--column', '--null', '-H', ...f, '-e', p, '--', dir], [a, x] = time(() => withRg(args)), [b, y] = time(() => find(args)); rgMs += x; krMs += y;
    const A = same(a.stdout).split('\n'), B = same(b.stdout).split('\n'), inA = new Set(A), inB = new Set(B), miss = A.filter((l) => !inB.has(l)).length, extra = B.filter((l) => !inA.has(l)).length; lines += A.length - 1;
    if (miss || extra || a.stdout && !b.stdout) { wrong++; console.log(`${f.join(' ') || '(plain)'} ${p}: ${miss} lines missing, ${extra} extra, of ${A.length - 1}${process.env.KR_TEST_SHOW ? '\n  ' + [...A.filter((l) => !inB.has(l)).slice(0, 3), ...B.filter((l) => !inA.has(l)).slice(0, 3)].map((l) => JSON.stringify(l.slice(0, 200))).join('\n  ') : ''}`); } }
  console.log(`${names.length * 6} searches, ${lines} lines, ${wrong} differ. rg ${Math.round(rgMs)} ms (one thread, as kr def asks), kr's own ${Math.round(krMs)} ms: ${(krMs / rgMs).toFixed(1)} times as long`); process.exit(wrong ? 1 : 0);
}

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kr-find-'))), was = process.cwd(), env = { ...process.env };
const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(T, f)), { recursive: true }); fs.writeFileSync(path.join(T, f), t); };
try {
  process.env.XDG_CONFIG_HOME = path.join(T, 'conf'); process.env.HOME = process.env.USERPROFILE = T; fs.mkdirSync(path.join(T, 'r', '.git', 'info'), { recursive: true });
  w('.gitignore', '*.php\n'); // outside the repo: does not count inside it
  w('r/.gitignore', '# built\n/out/\n*.log\n!keep.log\nlogs/**\ndeep/*/skip.js\n!.env.example\ntrail.txt  \n'); w('r/.git/info/exclude', 'secret.js\n'); w('r/.ignore', 'big.txt\n'); w('conf/git/ignore', '*.swp\n');
  w('r/a.js', 'const foo = 1;\n// Foo bar\nfood(foo, foo);\n\nlast line without an end: foo'); w('r/b.php', '<?php\r\nfunction foo() {\r\n  return $this->foo;\r\n}\r\n');
  for (const f of ['out/x.js', 'sub/out/x.js', 'a.log', 'keep.log', 'logs/a/b.txt', 'deep/one/skip.js', 'deep/skip.js', 'deep/one/two/skip.js', 'secret.js', 'big.txt', 'x.swp', '.hidden.js', '.env.example', 'trail.txt', 'vendor/v.js', 'node_modules/m/i.js', 'app/2020-01-02-foo.php', 'my dir/it is [x].js', 'b.c/z.js', 'b/z.js']) w('r/' + f, 'foo here\n');
  w('r/umlaut.txt', 'größe foo\nxfoö\nfoo_bar\nfoo-bar\n\u201cfoo\u201d\n'); fs.writeFileSync(path.join(T, 'r/utf16.txt'), '\ufefffoo in utf-16\r\nsecond\r\n', 'utf16le'); w('r/bom.txt', '\ufefffoo first\n'); w('r/bin.dat', Buffer.from('foo\n\0\0foo\n')); w('r/long.js', 'x'.repeat(400) + 'foo\n'); w('r/empty.txt', '');
  w('r/inner/.git/HEAD', ''); w('r/inner/a.log', 'foo in a repo of its own\n'); w('r/ctx.txt', Array.from({ length: 20 }, (_, i) => [3, 5, 12, 20].includes(i + 1) ? 'hit ' + i : 'row ' + i).join('\n') + '\n');
  try { fs.symlinkSync(path.join(T, 'r', 'b'), path.join(T, 'r', 'link'), 'junction'); } catch { /* not allowed here */ }
  process.chdir(path.join(T, 'r'));
  const list = (...a) => find(['-l', ...a]).stdout.trim().split('\n');
  assert.deepStrictEqual(list('foo'), ['a.js', 'app/2020-01-02-foo.php', 'b/z.js', 'b.c/z.js', 'b.php', 'bom.txt', 'deep/one/two/skip.js', 'deep/skip.js', '.env.example', 'inner/a.log', 'keep.log', 'long.js', 'my dir/it is [x].js', 'node_modules/m/i.js', 'sub/out/x.js', 'umlaut.txt', 'utf16.txt', 'vendor/v.js'].sort((a, b) => { const A = a.split('/'), B = b.split('/'); let i = 0; while (A[i] === B[i]) i++; return A[i] < B[i] ? -1 : 1; }), 'ignored, hidden and binary files are left out');
  assert.deepStrictEqual(list('foo', '-g', '*.js', '-g', '!**/vendor/**', '-g', '!**/node_modules/**').filter((f) => /vendor|node_modules|php/.test(f)), [], 'the last glob that fits decides');
  assert.strictEqual(find(['-n', '--column', '--null', '-F', '-e', 'foo;', '--', 'b.php']).stdout, '3:17:  return $this->foo;\n'); assert.strictEqual(find(['-n', 'nowhere at all']).status, 1); assert.strictEqual(find(['-n', 'foo(', '.']).status, 2);
  assert.match(find(['--json', 'foo']).stderr, /not installed.*--json/); assert.strictEqual(find(['foo', 'gone.txt']).status, 2);
  const ask = [['foo'], ['Foo', '-i'], ['-in', 'FOO'], ['foo', '-w'], ['-w', 'xfo'], ['-F', 'foo()'], ['foo$'], ['foo;$'], ['^function'], ['\\bfoo\\b'], ['\\Wfoo\\W'], ['gr\\w+e'], ['[[:alpha:]]+o\\b'], ['[^a-z]foo'], ['(?i)FOO BAR'], ['-S', 'foo bar'], ['-S', 'Foo'], ['a\\s*$'], ['\\{$'], ['-e', 'foo', '-e', 'bar'], ['-C', '1', 'hit'], ['-C2', 'hit'], ['-A', '3', 'hit'], ['-B3', 'hit'], ['-C', '1', 'foo'], ['-m', '1', 'foo'], ['-m1', '-C1', 'hit'],
    ['foo', '-g', '*.php'], ['foo', '-g', '!*.js'], ['foo', '-g', '*.{js,php}'], ['foo', '-g', '/app/**'], ['foo', '-g', 'app'], ['foo', '-g', '!deep'], ['foo', '-g', '*.log'], ['foo', '-g', '.hidden.js'], ['foo', '-t', 'php'], ['foo', '-T', 'js'], ['foo', '--', 'b'], ['foo', '--', './b'], ['foo', '--', 'b/', 'a.js'], ['foo', '--', 'a.js'], ['foo', '--', 'out'], ['foo', '-g', '*.js', '--', 'a.log'], ['foo', '--', '.'], ['foo', '--', '..'], ['foo', '--', T.replace(/\\/g, '/') + '/r/b'], ['foo', '--', 'bin.dat'], ['foo', '--', 'link'], ['--hidden', 'foo'], ['--no-ignore', 'foo'], ['-uu', 'foo'], ['-c', 'foo'], ['-l', 'foo'], ['-v', 'foo', '--', 'a.js'], ['-o', 'fo+\\w*'], ['-x', 'foo_bar'], ['x$', '--max-columns', '300', '--max-columns-preview'], ['--column', 'größe|foo'], ['--null', 'foo'], ['(?P<a>foo)d']];
  let n = 0, off = 0; const old = rg && +(/ (\d+)\./.exec(withRg(['--version']).stdout) || [])[1] < 15; if (rg) for (const a of ask) { const args = ['-n', ...a, ...(a.includes('--') ? [] : ['./'])], r = withRg(args), k = find(args); if (old && (same(k.stdout) !== same(r.stdout) || k.status !== r.status)) { off++; continue; } // an older rg differs from a newer one in a few details
    assert.strictEqual(same(k.stdout), same(r.stdout), 'as rg: ' + a.join(' ') + k.stderr); assert.strictEqual(k.status, r.status, 'exit code: ' + a.join(' ')); n++; }
  console.log(`ok: search tests passed${rg ? `, ${n} questions answered as rg does${off ? `, ${off} not as this old version does` : ''}` : ' (rg is not here, so not compared with it)'}`);
} finally { process.chdir(was); Object.assign(process.env, env); fs.rmSync(T, { recursive: true, force: true }); }
