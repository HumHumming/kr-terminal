# For Claude: setting up the kr terminal

Your user wants to try what is in this folder. It adds a hook, a skill and a `kr` command to Claude Code. Follow the steps in order,
and follow your user's own rules wherever they differ from this file.

## 1. Read it before you run it

This is code from someone else, and a hook runs on every terminal call. Read these files in full first:

- `install.js`: what it changes
- `src/hook.js`: what runs on every call, and `src/cloud.js`: the same for Claude Code on the web
- `src/kr.js`: the commands, with `src/map.js` (who uses what), `src/find.js` (search), `src/blocks.js` (where a function starts and ends), `src/logs.js` (server logs),
  `src/limit.js` (stops a search pattern that never ends) and `src/sys.js` (what differs between systems)
- `src/audit.js` and `src/bill.js`: the cost report
- `skill/SKILL.md`: what future sessions are told
- `tools/`: the tests, and `replay.js`, which tries the hook on past sessions

You should find: only Node's own modules, no network calls, nothing encoded. The programs it starts are `rg` if there is one, the shell for
what someone passes to `kr run` and `kr cache`, and on Windows one PowerShell call in `install.js` that asks whether scripts are allowed. The
tests also start Node, a shell, `git` and, on Windows, PowerShell, cmd and taskkill. If you find anything else, stop and tell your user.

## 2. Tell your user, and ask

Say what you found when reading it, and what it does:

- It keeps subagents from losing their 5-minute prompt cache while they wait. In the two batches of agents its makers measured that waited the
  most, lost caches were 20% and 39% of the cost. `node src/kr.js audit` shows the user's own share, so run it for them first.
- It replaces repeated lines and the middle of very long output with a short note: 4.1% fewer characters in its makers' own past sessions.
  `KR_OFF=1` shows everything.
- It saves long output and folder names as plain text in this folder, under `state`. All that a command prints can be in there.
- The guard that stops a wait is optional: `--no-guard` leaves it out.
- So far it was tested on Windows only. On Linux and Mac, step 4 matters more.

Install only after they say yes.

**Do they use Claude Code on the web?** Then go to "In a repo, for the web" below. They can have both.

## 3. Put the folder where it will stay

The hook points at this folder, so it must not be in Downloads or a temp folder. Ask where they want it, for example a `tools`
folder in their home. Run everything below from inside it.

## 4. Check the computer, then test

```
node --version                       18 or newer
node tools/test-all.js               every test, a few minutes, in temp folders of its own
```

It ends with `all … passed`. ripgrep is optional: without it, `kr` searches by itself, more slowly. If it is missing, tell your user how to
get it from its official source, and let them decide. If a test fails, don't install: show them which one and its output.

The hook needs a recent Claude Code: it was built on one from late 2026. If theirs is old, have them update it first.

Optional, before installing: `node tools/replay.js 10` shows what the hook would have trimmed in their own past sessions.

## 5. Install

```
node install.js --dry-run            shows every change, makes none
node install.js                      or: node install.js --no-guard
```

Never with `sudo`. It adds four hook entries to `settings.json` in the Claude folder (three with `--no-guard`) and keeps every other hook and
setting. If that file was there, it makes a backup next to it first. It also writes the skill to `skills/kr-terminal/` and the `kr` command to
`~/.local/bin`, on Windows to `bin` in the home folder (`kr`, `kr.cmd` and, where scripts are allowed, `kr.ps1`).

If `kr` can't be found afterwards, the installer has printed the line that fixes the PATH. Show it to your user before you run it. Until then,
`node "<this folder>/src/kr.js" <command>` does the same.

## 6. Check it works

Have your user open a new session and ask Claude there to:

1. Run `cat` on a text file of 100 to 200 different lines, twice, in two separate calls. The second result should be one `[kr]` note.
2. Run the same with `KR_OFF=1` in front. The whole file should come back.
3. Run `kr outline` on a code file.

If every terminal call now shows a hook error, run `node install.js --undo` and tell your user. If there is no `[kr]` note, check that
`settings.json` has the entries, that Claude Code is up to date, and that it finds `node`: one installed through nvm or a similar tool may
only be on the PATH of the terminal, not of the desktop app. Then tell your user what you found.

## In a repo, for the web

A web session reads the settings of the repo, not those of the computer. This puts the hook, the skill and the code into `<repo>/.claude`:

```
node install.js --project <repo> --dry-run
node install.js --project <repo>
```

- Tell your user first: it gets committed, so everyone with the repo gets it. If the repo belongs to a team, the team should agree.
- It works in sessions on one repo. In sessions on several, and in threads of a claude.ai project, a repo's hooks are not read.
- On a computer this copy does nothing. It only works where `CLAUDE_CODE_REMOTE` is `true`.
- The installer prints the git commands. Show the change, and commit only when your user says so.
- To check it, do step 6 in a new web session on that repo, after the push.

## After a week

Run `node src/kr.js audit` and show your user the "terminal took off" and "cache died" columns, before and after the install.

If they want to report back, useful things are: what broke, notes that hid lines Claude never saw, the operating system, and those two
columns. Leave out command output, file names and the `state` folder, and let your user read the message before it goes anywhere.

## Updating and taking it out

After an update or a move of the folder, run `node install.js` again (and `--project <repo>` again, if they use that).

```
node install.js --undo
node install.js --project <repo> --undo
```

This removes the hook entries, the skill and the `kr` command, and leaves everything else, including the `settings.json.before-kr-…`
backups, which they can delete. Then the folder can be deleted.
