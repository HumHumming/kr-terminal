// Tests `install.js --project` and src/cloud.js: an invented repo, a pretended cloud session, then --undo. Usage: node tools/cloudtest.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), { spawnSync } = require('child_process'), sys = require('../src/sys.js');
const ROOT = path.join(__dirname, '..'), T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kr-cloud-'))), repo = path.join(T, 'my repo'), kit = path.join(T, 'kit');
const posix = (p) => process.platform === 'win32' ? p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => '/' + d.toLowerCase()) : p;
// the folder as others get it: share/ lies on top there
for (const d of ['src', 'skill']) fs.mkdirSync(path.join(kit, d), { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'src'))) fs.copyFileSync(path.join(ROOT, 'src', f), path.join(kit, 'src', f));
const from = (f) => fs.existsSync(path.join(ROOT, 'share', f)) ? path.join(ROOT, 'share', f) : path.join(ROOT, f);
fs.copyFileSync(from('install.js'), path.join(kit, 'install.js')); fs.copyFileSync(from('LICENSE'), path.join(kit, 'LICENSE'));
fs.copyFileSync(fs.existsSync(path.join(ROOT, 'share')) ? from('SKILL.md') : path.join(ROOT, 'skill', 'SKILL.md'), path.join(kit, 'skill', 'SKILL.md'));
const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(T, 'home'), KR_STATE: '', CLAUDE_ENV_FILE: '', CLAUDE_CODE_REMOTE: '' };
const install = (...a) => spawnSync('node', [path.join(kit, 'install.js'), '--project', repo, ...a], { encoding: 'utf8', env });
const all = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? all(path.join(d, e.name)) : [path.join(d, e.name)]);
const S = path.join(repo, '.claude', 'settings.json'), own = { permissions: { deny: ['Read(.env)'] }, hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo mine' }] }] } };
try {
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true }); assert.strictEqual(install().status, 1, 'a folder that is no repo is refused');
  fs.mkdirSync(path.join(repo, '.git')); fs.writeFileSync(S, JSON.stringify(own));
  install('--dry-run'); assert.deepStrictEqual(JSON.parse(fs.readFileSync(S)), own, 'a dry run changes nothing'); assert(!fs.existsSync(path.join(repo, '.claude', 'kr')));
  let r = install(); assert.strictEqual(r.status, 0, r.stderr); install();
  const s = JSON.parse(fs.readFileSync(S, 'utf8')); assert.deepStrictEqual(s.permissions, own.permissions); assert.strictEqual(s.hooks.PostToolUse.length, 2, 'the repo keeps its own hook, a second install adds nothing');
  assert(!fs.existsSync(env.CLAUDE_CONFIG_DIR), 'the home folder is left alone');
  for (const f of all(path.join(repo, '.claude')))
    for (const x of [T, posix(T), T.replace(/\\/g, '/'), os.homedir()]) assert(!fs.readFileSync(f, 'utf8').includes(x), 'no path of this computer in ' + f);
  const hook = s.hooks.PostToolUse[1].hooks[0], script = hook.args[0].replace('${CLAUDE_PROJECT_DIR}', repo), state = path.join(T, 'state'), envFile = path.join(T, 'env'); fs.writeFileSync(envFile, '');
  const run = (input, more) => spawnSync('node', [script], { input: JSON.stringify({ session_id: 'c1', tool_name: 'Bash', ...input }), encoding: 'utf8', env: { ...env, CLAUDE_CODE_REMOTE: 'true', KR_STATE: state, ...more } }).stdout;
  const file = Array.from({ length: 60 }, (_, i) => `const value${i} = compute(${i * 7}, "row ${i}");`).join('\n'), cat = { hook_event_name: 'PostToolUse', tool_input: { command: 'cat a.js' }, tool_response: { stdout: file, stderr: '', interrupted: false, isImage: false } };
  assert.strictEqual(run(cat, { CLAUDE_CODE_REMOTE: '' }) + run(cat, { CLAUDE_CODE_REMOTE: '' }), '', 'on your own computer it does nothing'); assert(!fs.existsSync(state));
  for (const source of ['startup', 'resume']) run({ hook_event_name: 'SessionStart', source }, { CLAUDE_ENV_FILE: envFile });
  assert.strictEqual(fs.readFileSync(envFile, 'utf8').split('\n').length, 2, 'one line for the environment, also after a resume');
  assert.strictEqual(run(cat), '', 'the first read stays whole'); assert.match(run(cat), /\[kr\] 60 lines/, 'the second is folded');
  fs.rmSync(state, { recursive: true, force: true }); assert.strictEqual(run(cat), '', 'a new machine without the memory shows everything');
  r = spawnSync(sys.shell(), ['-c', `. "${posix(envFile)}"; echo "$KR_STATE"; sh "${posix(path.join(repo, '.claude', 'kr', 'bin', 'kr'))}" outline "${posix(path.join(repo, '.claude', 'kr', 'src', 'hook.js'))}"`], { encoding: 'utf8' });
  assert(!r.error && r.stdout.startsWith(state) && /postToolUse/.test(r.stdout), 'kr runs from the repo: ' + r.stdout.slice(0, 200) + r.stderr);
  install('--undo'); assert.deepStrictEqual(JSON.parse(fs.readFileSync(S)), own, 'undo gives the settings back'); assert.deepStrictEqual(fs.readdirSync(path.join(repo, '.claude')).filter((f) => f !== 'skills'), ['settings.json']);
  console.log('ok: cloud tests passed');
} finally { fs.rmSync(T, { recursive: true, force: true }); }
