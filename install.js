// Installs or removes the kr terminal for Claude Code, for this user only.
//   node install.js --dry-run    shows what would change, changes nothing
//   node install.js              installs (--no-guard leaves out the entry that can stop a subagent's long wait)
//   node install.js --undo       removes everything this script added
//   node install.js --project <repo>   puts kr into one repo instead, for Claude Code on the web (also with --dry-run and --undo)
// It touches: settings.json (four hook entries, a backup copy first), skills/kr-terminal/SKILL.md, and small `kr` launchers.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync } = require('child_process');
const at = process.argv.indexOf('--project'), repo = at > 0 && path.resolve(process.argv[at + 1] || '');
if (repo && (!process.argv[at + 1] || !fs.existsSync(path.join(repo, '.git')))) { console.error('--project needs the folder of a git repo after it. Nothing was changed.'); process.exit(1); }
const HERE = repo ? '.claude/kr' : __dirname.replace(/\\/g, '/'), HOOK = repo ? '${CLAUDE_PROJECT_DIR}/.claude/kr/src/cloud.js' : HERE + '/src/hook.js';
const C = repo ? path.join(repo, '.claude') : process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), S = path.join(C, 'settings.json');
const SKILL = path.join(C, 'skills', 'kr-terminal', 'SKILL.md');
const WIN = process.platform === 'win32', BIN = path.join(os.homedir(), ...(WIN ? ['bin'] : ['.local', 'bin'])), KR = path.join(BIN, 'kr');
const undo = process.argv.includes('--undo'), dry = process.argv.includes('--dry-run'), guard = !process.argv.includes('--no-guard');
const say = (t) => console.log((dry ? 'would: ' : '') + t);
process.on('uncaughtException', (e) => { console.error(`Stopped: ${e.message}\nThe last line above is not done. Once that is solved, run this again, or with --undo.`); process.exit(1); });
if (process.env.SUDO_USER && !repo) { console.error('Run this without sudo: it installs for one user and needs no more rights than yours. Nothing was changed.'); process.exit(1); }

let text = '{}', s; if (fs.existsSync(S)) text = fs.readFileSync(S, 'utf8');
try { s = JSON.parse(text.replace(/^\uFEFF/, '') || '{}'); } catch (e) { console.error(`${S} is not valid JSON, so nothing was changed: ${e.message}`); process.exit(1); }

const was = JSON.stringify(s), h = s.hooks || {}, entry = (extra) => ({ hooks: [{ type: 'command', ...extra, command: 'node', args: [HOOK], timeout: 10 }] });
// Ours: this folder's hook, or the one of an earlier copy (the folder was moved, renamed or put in a second time), which would fold everything twice.
const mine = (x) => { const a = x.args && x.args[0]; if (a === HOOK) return true; if (repo || x.command !== 'node' || typeof a !== 'string' || x.args.length !== 1 || !/[\\/]src[\\/]hook\.js$/.test(a)) return false;
  return !fs.existsSync(a) || fs.existsSync(path.join(path.dirname(a), 'kr.js')); };
for (const ev of Object.keys(h)) { // take out our own entries, leave every other hook as it is
  h[ev] = h[ev].map((g) => ({ ...g, hooks: (g.hooks || []).filter((x) => !mine(x)) })).filter((g) => g.hooks.length);
  if (!h[ev].length) delete h[ev];
}
if (!undo) {
  const add = (ev, g) => (h[ev] = h[ev] || []).push(g);
  add('PostToolUse', { matcher: 'Bash|PowerShell|Read', ...entry() });
  add('PostToolUseFailure', { matcher: 'Bash|PowerShell', ...entry() });
  add('SessionStart', { matcher: (repo ? 'startup|' : '') + 'compact|clear|resume', ...entry() });
  if (guard) add('PreToolUse', { matcher: 'Bash', ...entry({ if: 'Bash(sleep *)' }) });
}
if (Object.keys(h).length) s.hooks = h; else delete s.hooks;
if (JSON.stringify(s) !== was) {
  const backup = `${S}.before-kr-${Date.now()}`;
  say(`${undo ? 'remove the hook entries from' : 'add the hook entries to'} ${S}` + (fs.existsSync(S) && !repo ? `, backup: ${backup}` : ''));
  if (!dry) { fs.mkdirSync(C, { recursive: true }); if (fs.existsSync(S) && !repo) fs.copyFileSync(S, backup); fs.writeFileSync(S, JSON.stringify(s, null, 2) + '\n'); }
}

const ours = (f, mark) => !fs.existsSync(f) || fs.readFileSync(f, 'utf8').includes(mark);
function file(f, mark, body, mode = 0o644) {
  if (!ours(f, mark)) return console.log(`left alone, not ours: ${f}`);
  if (undo) { if (fs.existsSync(f)) { say(`delete ${f}`); if (!dry) fs.rmSync(f); } return; }
  say(`write ${f}`); if (dry) return; fs.mkdirSync(path.dirname(f), { recursive: true });
  try { if (fs.lstatSync(f).isSymbolicLink()) fs.rmSync(f); } catch { /* new */ } // write beside what it points at, not into it
  fs.writeFileSync(f, body); fs.chmodSync(f, mode); // a file that was there keeps its old mode otherwise
}
file(SKILL, 'name: kr-terminal', fs.readFileSync(path.join(__dirname, 'skill', 'SKILL.md'), 'utf8').replaceAll('{{HOME}}', HERE));
if (undo && !dry) try { fs.rmdirSync(path.dirname(SKILL)); } catch { /* not there, or holds other files */ }
if (repo) { // the code goes into the repo, so a cloud session has it in its clone; git keeps the old versions
  const K = path.join(C, 'kr');
  for (const f of [...fs.readdirSync(path.join(__dirname, 'src')).map((f) => 'src/' + f), 'LICENSE', 'bin/kr', '.gitattributes']) {
    const p = path.join(K, f); if (undo) { if (fs.existsSync(p)) { say(`delete ${p}`); if (!dry) fs.rmSync(p); } continue; }
    say(`write ${p}`); if (dry) continue; fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, f === 'bin/kr' ? '#!/bin/sh\nexec node "$(dirname "$0")/../src/kr.js" "$@"\n' : f === '.gitattributes' ? '* text eol=lf\n' : fs.readFileSync(path.join(__dirname, f)), { mode: f === 'bin/kr' ? 0o755 : 0o644 });
  }
  if (undo && !dry) for (const d of ['src', 'bin', '']) try { fs.rmdirSync(path.join(K, d)); } catch { /* not there, or holds other files */ }
  console.log(dry ? 'Nothing was changed.' : undo ? 'Removed from the repo. Commit that.' : 'In the repo now. Look at it, then: git add .claude/kr .claude/skills/kr-terminal .claude/settings.json && git update-index --chmod=+x .claude/kr/bin/kr, commit and push. Cloud sessions on this one repo use it from then on.');
  process.exit();
}
file(KR, 'src/kr.js', `#!/bin/sh\nexec node '${HERE.replace(/'/g, `'\\''`)}/src/kr.js' "$@"\n`, 0o755);
if (WIN) { // for cmd and PowerShell. cmd reads a batch file in an old code page, so a path with other letters is written from here on, or read as UTF-8
  const from = path.relative(BIN, __dirname), plain = (p) => /^[ -~]*$/.test(p), near = !plain(__dirname) && !path.isAbsolute(from), to = near ? '%~dp0' + from.replace(/%/g, '%%') : __dirname.replace(/%/g, '%%');
  file(KR + '.cmd', 'src\\kr.js', `${plain(to) ? '' : '@chcp 65001 >nul\r\n'}@node "${to}\\src\\kr.js" %*\r\n`);
  // PowerShell takes kr.ps1 before kr.cmd. Through cmd an unquoted | in "a|b" is a pipe, so the script is better, but where scripts are not allowed it would block kr.
  const env = { ...process.env }; delete env.PSExecutionPolicyPreference;
  const may = !undo && /^(RemoteSigned|Unrestricted|Bypass)/.test(spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', 'Get-ExecutionPolicy'], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }).stdout || '');
  if (may) file(KR + '.ps1', 'src/kr.js', `\ufeff# PowerShell makes a,b a list, and reads and sends text in old encodings; both are put right here
$a = @($args | ForEach-Object { $_ -join ',' }); $OutputEncoding = New-Object Text.UTF8Encoding $false
$was = [Console]::OutputEncoding; try { [Console]::OutputEncoding = $OutputEncoding } catch { }
try { if ($MyInvocation.ExpectingInput) { $input | & node '${HERE.replace(/'/g, "''")}/src/kr.js' $a } else { & node '${HERE.replace(/'/g, "''")}/src/kr.js' $a } } finally { try { [Console]::OutputEncoding = $was } catch { } }
exit $LASTEXITCODE
`);
  else if (fs.existsSync(KR + '.ps1') && ours(KR + '.ps1', 'src/kr.js')) { say(`delete ${KR}.ps1`); if (!dry) fs.rmSync(KR + '.ps1'); }
  if (!undo && !may) console.log("PowerShell scripts are switched off on this computer, so PowerShell uses kr.cmd. Write a pattern with | or & like this there: '\"a|b\"'");
} else if (!undo && !dry) try { fs.chmodSync(path.join(__dirname, 'state'), 0o700); } catch { /* not there yet: kr makes it that way */ } // saved output: for this user only
if (!undo) { // where the shell looks
  const same = (p) => { p = path.resolve(p); return WIN || process.platform === 'darwin' ? p.toLowerCase() : p; }, there = (process.env.PATH || '').split(path.delimiter).some((p) => p && same(p) === same(BIN)), sh = path.basename(process.env.SHELL || '');
  const line = `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/${sh === 'zsh' ? '.zshrc' : sh !== 'bash' ? '.profile' : process.platform === 'darwin' ? '.bash_profile' : '.bashrc'}`;
  if (WIN) { if (!there || process.env.MSYSTEM) console.log(`Git Bash finds kr by itself. PowerShell and cmd do once ${BIN} is in the PATH of Windows. If it is not, run this once in PowerShell:\n  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';${BIN.replace(/'/g, "''")}', 'User')`); }
  else if (!there) console.log(`${BIN} is not on your PATH, so the shell does not find kr yet. Run this once, then open a new terminal:\n  ${sh === 'fish' ? 'fish_add_path ~/.local/bin' : line}\nUntil then: node "${HERE}/src/kr.js" <command>`);
}
console.log(dry ? 'Nothing was changed.' : undo ? 'Removed. Start a new Claude Code session. The folder itself can now be deleted.' : 'Installed. Start a new Claude Code session, then follow "Check it works" in START-HERE-CLAUDE.md.');
