// The real thing, in an invented home: install.js writes settings.json, then the hook is run exactly as that file says, then --undo.
// Then the same through git, as Claude Code on the web gets it: --project, commit, clone, a session in the clone.   node install-test.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), { spawnSync } = require('child_process'), SH = require('../src/sys.js').shell();
const ROOT = path.join(__dirname, '..'), T = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-install-')), home = path.join(T, 'a home'), kit = path.join(T, 'the kit');
const claude = path.join(home, '.claude'), S = path.join(claude, 'settings.json'), WIN = process.platform === 'win32';
const own = { model: 'opus', hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo mine' }] }] } };
const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: path.join(T, 'no-git-config'), GIT_CONFIG_NOSYSTEM: '1' }; for (const k of ['CLAUDE_CONFIG_DIR', 'CLAUDE_ENV_FILE', 'CLAUDE_CODE_REMOTE', 'KR_STATE', 'KR_OFF']) delete env[k];
const go = (cmd, args, o) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60000, ...o, env: { ...env, ...(o && o.env) } }); if (r.error) throw r.error; return r; };
const good = (cmd, args, o) => { const r = go(cmd, args, o); assert.strictEqual(r.status, 0, `${cmd} ${args.join(' ')}\n${r.stdout}${r.stderr}`); return r.stdout; };
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8')), slash = (p) => p.replace(/\\/g, '/');

// What Claude Code does with an entry: fill in the folder, start the command with its args (or the line in a shell), give it the event as JSON.
function fire(settings, event, tool, input, dir, more) {
  const fits = (g) => event === 'SessionStart' ? new RegExp(`^(${g.matcher})$`).test(input.source) : new RegExp(`^(${g.matcher})$`).test(tool);
  const hooks = (settings.hooks[event] || []).filter(fits).flatMap((g) => g.hooks).filter((h) => h.command !== 'echo mine'), fill = (s) => s.split('${CLAUDE_PROJECT_DIR}').join(slash(dir));
  assert.strictEqual(hooks.length, 1, `one entry for ${event} ${tool || input.source}`); const h = hooks[0];
  const o = { cwd: dir, input: JSON.stringify({ session_id: 's1', cwd: dir, hook_event_name: event, tool_name: tool, ...input }), env: { CLAUDE_PROJECT_DIR: dir, ...more } };
  return h.args ? good(h.command, h.args.map(fill), o) : good(SH, ['-c', fill(h.command)], o);
}
const text = Array.from({ length: 60 }, (_, i) => `const value${i} = compute(${i * 7}, "row ${i}");`).join('\n');
const cat = { tool_input: { command: 'cat a.js' }, tool_response: { stdout: text, stderr: '', interrupted: false, isImage: false } };

try {
  // the folder as others get it: in our own folder, share/ goes on top
  const dev = fs.existsSync(path.join(ROOT, 'share')), from = (a, b) => path.join(ROOT, ...(dev ? a : b).split('/'));
  fs.cpSync(path.join(ROOT, 'src'), path.join(kit, 'src'), { recursive: true }); fs.cpSync(path.join(ROOT, 'bin'), path.join(kit, 'bin'), { recursive: true });
  for (const [to, a] of [['install.js', 'share/install.js'], ['LICENSE', 'share/LICENSE'], ['skill/SKILL.md', 'share/SKILL.md']]) { fs.mkdirSync(path.dirname(path.join(kit, to)), { recursive: true }); fs.copyFileSync(from(a, to), path.join(kit, to)); }
  const install = (...a) => good(process.execPath, [path.join(kit, 'install.js'), ...a], { cwd: T });

  // 1. for one user
  fs.mkdirSync(claude, { recursive: true }); fs.writeFileSync(S, JSON.stringify(own));
  const before = () => fs.readdirSync(home, { recursive: true }).filter((f) => fs.statSync(path.join(home, f)).isFile()).sort().join('\n'), start = before();
  install('--dry-run'); assert.strictEqual(before(), start, 'a dry run changes nothing'); assert.deepStrictEqual(json(S), own);
  install(); const s = json(S); assert(s.hooks.PostToolUse.some((g) => g.hooks[0].command === 'echo mine') && s.model === 'opus', 'other settings stay');
  assert.strictEqual(fire(s, 'PostToolUse', 'Bash', cat, T), '', 'the first reading stays whole');
  const out = JSON.parse(fire(s, 'PostToolUse', 'Bash', cat, T)).hookSpecificOutput.updatedToolOutput.stdout; assert.match(out, /\[kr\] 60 lines/, 'the second is a note');
  assert.match(fire(s, 'PostToolUseFailure', 'Bash', { tool_input: { command: 'cat own.j' }, error: 'Exit code 1\ncat: own.j: No such file or directory' }, T), /no file own\.j/, 'a missing path gets a hint');
  fire(s, 'SessionStart', '', { source: 'compact' }, T); assert.strictEqual(fire(s, 'PostToolUse', 'Bash', cat, T), '', 'after a compact it is shown again');
  fire(s, 'PreToolUse', 'Bash', { tool_input: { command: 'sleep 1' } }, T);
  assert(!fs.readFileSync(path.join(claude, 'skills', 'kr-terminal', 'SKILL.md'), 'utf8').includes('{{'), 'the skill has its folder filled in');
  const kr = path.join(home, WIN ? 'bin' : '.local/bin', 'kr'), code = path.join(kit, 'src', 'hook.js');
  assert.match(WIN ? good(SH, [slash(kr), 'outline', slash(code)]) : good(kr, ['outline', code]), /postToolUse/, 'the kr command runs');
  install('--undo'); assert.deepStrictEqual(json(S), own, 'undo gives the settings back');
  assert(!fs.existsSync(kr) && !fs.existsSync(path.join(claude, 'skills', 'kr-terminal')), 'undo takes the launcher and the skill out');

  // 2. for one repo, through a real commit and clone
  const git = (dir, ...a) => good('git', ['-c', 'user.name=test', '-c', 'user.email=', '-c', 'commit.gpgsign=false', ...a], { cwd: dir }), repo = path.join(T, 'my repo'), clone = path.join(T, 'the clone');
  if (spawnSync('git', ['--version']).error) console.log('no git here: the clone was not tried');
  else {
    fs.mkdirSync(repo); git(repo, 'init', '-q'); install('--project', repo);
    git(repo, 'add', '-A'); if (WIN) git(repo, 'update-index', '--chmod=+x', '.claude/kr/bin/kr');
    git(repo, 'commit', '-qm', 'add kr'); git(T, 'clone', '-q', slash(repo), slash(clone));
    const c = json(path.join(clone, '.claude', 'settings.json')), envFile = path.join(T, 'env file'), web = { CLAUDE_CODE_REMOTE: 'true', CLAUDE_ENV_FILE: envFile }; fs.writeFileSync(envFile, '');
    fire(c, 'SessionStart', '', { source: 'startup' }, clone, web); assert.strictEqual(fire(c, 'PostToolUse', 'Bash', cat, clone, web), '');
    assert.match(fire(c, 'PostToolUse', 'Bash', cat, clone, web), /\[kr\] 60 lines/, 'the hook works in the clone');
    assert.match(good(SH, ['-c', '. "$1"; kr outline "$2"', 'sh', slash(envFile), slash(code)], { cwd: clone }), /postToolUse/, 'kr is on the PATH there');
    assert.strictEqual(git(clone, 'status', '--porcelain'), '', 'nothing of it lands in the repo');
  }
  console.log('ok: install tests passed');
} finally { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5 }); }
