// Installs or removes the kr terminal for Claude Code, for this user only.
//   node install.js --dry-run    shows what would change, changes nothing
//   node install.js              installs (--no-guard leaves out the entry that can stop a subagent's long wait)
//   node install.js --undo       removes everything this script added
// It touches: settings.json (three hook entries, a backup copy first), skills/kr-terminal/SKILL.md, and a small `kr` launcher.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const HERE = __dirname.replace(/\\/g, '/'), HOOK = HERE + '/src/hook.js';
const C = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), S = path.join(C, 'settings.json');
const SKILL = path.join(C, 'skills', 'kr-terminal', 'SKILL.md');
const KR = path.join(os.homedir(), ...(process.platform === 'win32' ? ['bin'] : ['.local', 'bin']), 'kr');
const undo = process.argv.includes('--undo'), dry = process.argv.includes('--dry-run'), guard = !process.argv.includes('--no-guard');
const say = (t) => console.log((dry ? 'would: ' : '') + t);

let text = '{}', s; if (fs.existsSync(S)) text = fs.readFileSync(S, 'utf8');
try { s = JSON.parse(text.replace(/^\uFEFF/, '') || '{}'); } catch (e) { console.error(`${S} is not valid JSON, so nothing was changed: ${e.message}`); process.exit(1); }

const was = JSON.stringify(s), h = s.hooks || {}, entry = (extra) => ({ hooks: [{ type: 'command', ...extra, command: 'node', args: [HOOK], timeout: 10 }] });
for (const ev of Object.keys(h)) { // take out our own entries, leave every other hook as it is
  h[ev] = h[ev].map((g) => ({ ...g, hooks: (g.hooks || []).filter((x) => !(x.args && x.args[0] === HOOK)) })).filter((g) => g.hooks.length);
  if (!h[ev].length) delete h[ev];
}
if (!undo) {
  const add = (ev, g) => (h[ev] = h[ev] || []).push(g);
  add('PostToolUse', { matcher: 'Bash|PowerShell|Read', ...entry() });
  add('SessionStart', { matcher: 'compact|clear|resume', ...entry() });
  if (guard) add('PreToolUse', { matcher: 'Bash', ...entry({ if: 'Bash(sleep *)' }) });
}
if (Object.keys(h).length) s.hooks = h; else delete s.hooks;
if (JSON.stringify(s) !== was) {
  const backup = `${S}.before-kr-${Date.now()}`;
  say(`${undo ? 'remove the hook entries from' : 'add the hook entries to'} ${S}` + (fs.existsSync(S) ? `, backup: ${backup}` : ''));
  if (!dry) { fs.mkdirSync(C, { recursive: true }); if (fs.existsSync(S)) fs.copyFileSync(S, backup); fs.writeFileSync(S, JSON.stringify(s, null, 2) + '\n'); }
}

const ours = (f, mark) => !fs.existsSync(f) || fs.readFileSync(f, 'utf8').includes(mark);
function file(f, mark, body) {
  if (!ours(f, mark)) return console.log(`left alone, not ours: ${f}`);
  if (undo) { if (fs.existsSync(f)) { say(`delete ${f}`); if (!dry) fs.rmSync(f); } return; }
  say(`write ${f}`); if (!dry) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body, { mode: 0o755 }); }
}
file(SKILL, 'name: kr-terminal', fs.readFileSync(path.join(__dirname, 'skill', 'SKILL.md'), 'utf8').replaceAll('{{HOME}}', HERE));
if (undo && !dry) try { fs.rmdirSync(path.dirname(SKILL)); } catch { /* not there, or holds other files */ }
file(KR, 'src/kr.js', `#!/bin/sh\nexec node "${HERE}/src/kr.js" "$@"\n`);
console.log(dry ? 'Nothing was changed.' : undo ? 'Removed. Start a new Claude Code session. The folder itself can now be deleted.' : 'Installed. Start a new Claude Code session, then follow "Check it works" in START-HERE-CLAUDE.md.');
