# For Claude: setting up the kr terminal

Your user wants to try what is in this folder. It adds a hook, a skill and a `kr` command to Claude Code. Follow the steps in order,
and follow your user's own rules wherever they differ from this file.

## 1. Read it before you run it

This is code from someone else, and a hook runs on every terminal call. Read these files in full first:

- `install.js`: what it changes
- `src/hook.js`: what runs on every call
- `src/kr.js`: the commands
- `src/audit.js` and `src/bill.js`: the cost report
- `tools/selftest.js` and `tools/replay.js`: the test, and the try-it-on-past-sessions tool
- `skill/SKILL.md`: what future sessions are told

You should find: only Node's own modules, no network calls, nothing encoded, and no other program started except `rg`, Node
itself in the self-test, and the commands a person or Claude passes to `kr run` and `kr cache`. If you find anything else, stop and tell your user.

## 2. Tell your user, and ask

In a few plain sentences, say what it does and what you found when reading it. Say these things too:

- The trimming saved about 0.2% of the whole bill on the day it was measured, and the effect of the waiting guard is not proven yet.
  README.md has all the numbers. Don't promise more.
- The hook changes what you see: repeated lines and the middle of very long output are replaced by a note.
- The guard can stop a subagent's `sleep` when it would let the cache expire. It can be left out.
- The full text of very long output is saved in this folder, under `state`, as plain text. So are folder names, for the audit.

Install only after they say yes.

## 3. Put the folder where it will stay

The hook points at this folder, so it must not be in Downloads or a temp folder. Ask where they want it, for example a `tools`
folder in their home. Run everything below from inside it.

## 4. Check the computer, then test

```
node --version                       18 or newer
rg --version                         needed for kr def, calls and grep
node src/hook.js --test
node src/audit.js --test
node tools/selftest.js               needs rg
```

The hook needs a recent Claude Code: it was built on one from late 2026. If theirs is old, have them update it first.

Each test prints a line starting with `ok:`. Without `rg`, skip only `tools/selftest.js`: the hook works without it. If `rg` is missing or is only a shell function, tell your user how to install ripgrep
from its official source, and let them decide. If a test fails, don't install: show them the output.

Optional, before installing: `node tools/replay.js 10` shows what the hook would have trimmed in their own past sessions.

## 5. Install

```
node install.js --dry-run            shows every change, makes none
node install.js                      or: node install.js --no-guard
```

It adds three hook entries to `settings.json` in the Claude folder (two with `--no-guard`) and keeps every other hook and setting.
It makes a backup next to that file first. It also writes the skill to `skills/kr-terminal/` and a small `kr` launcher to `~/bin` on
Windows or `~/.local/bin` elsewhere. If that folder isn't on the PATH, use `node "<this folder>/src/kr.js"` instead.

## 6. Check it works

Hooks load when a session starts, so have your user open a new session and ask Claude there to:

1. Run `cat` on a text file of 100 to 200 different lines, twice, in two separate calls. The second result should be one `[kr]` note.
2. Run the same with `KR_OFF=1` in front. The whole file should come back.
3. Run `kr outline` on a code file.

If every terminal call now shows a hook error, run `node install.js --undo` and tell your user. If there is no `[kr]` note, check that `settings.json` has the entries, that `node` is on the PATH Claude Code uses, and that Claude
Code is up to date. Then tell your user what you found.

## 7. After a week

Run `node src/kr.js audit` and give your user the "terminal took off" and "cache died" columns as they are, small numbers included.
If it doesn't help them, say so and offer to take it out.

If they want to report back to whoever shared this with them, useful things are: what broke, notes that hid lines Claude never saw, the
operating system, and those two columns. Leave out command output, file names and the `state` folder, and let your user read the
message before it goes anywhere.

## Taking it out

```
node install.js --undo
```

This removes the hook entries, the skill and the launcher, and leaves everything else, including the
`settings.json.before-kr-…` backups, which they can delete. Then the folder can be deleted.
