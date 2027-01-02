---
name: kr-terminal
description: The kr terminal commands (map, def, read, outline, grep, calls, log, run, cache, wait, show) that give the same facts in fewer tokens, and the hook that folds lines a session already saw. Use whenever you read code or files from the terminal, search a codebase, read a log (Laravel, PHP, web server, game, build), run builds, tests, ssh, git, ffmpeg or scripts with long output, wait for a file or a lock, or see a "[kr]" note in a command's output.
---

# kr terminal

Home: `{{HOME}}`

## Start here: four swaps

| Out of habit | Do this |
|---|---|
| `grep -rn name`, then `sed -n` on the hit, then `grep` for its users | `kr def name src` (all three in one call) |
| `grep -n` when you will open the match anyway | `kr grep pattern src --body` |
| Ten files opened to see how a project is built | `kr map`, then `kr def` on what matters |
| Several `sed -n a,bp` calls, one per message | `kr read a.js 10-40 80-95 b.cpp 5-60` |
| One small lookup per message | All lookups that don't depend on each other in the same message |

**Why: a call costs more than its output.** Every model call re-sends the whole context.

## The hook (automatic once installed)

Every command runs exactly as you wrote it. Afterwards the hook trims what comes back:

- **Lines you already saw** in this session (5 or more in a row, same order) become one note:
  `[kr] 60 lines as before, identical to what you saw in «cat a.php»: "…" to "…".` You still have them in your context, so carry on.
- **After an edit**, reading the file again shows only the changed lines between notes like that.
- **Long output from builds and scripts** keeps its head, its tail and the lines that look like errors. `kr show <id>` opens the rest.
- **File contents and lists of files are never squeezed**, also through ssh, docker or `bash -c`. Only repeats are folded, and lines over 400 characters are cut with a marker. grep's path is said once above its matches.
- **Need the full text again?** Bash: `KR_OFF=1 <command>`. PowerShell: `$env:KR_OFF=1; <command>`.
- **A command failed because a file is not there:** a `[kr] no file …` line names the file with that name, or what the folder holds. Use that path
  instead of searching for it. Not for commands on another computer (ssh, docker).
- **After a compact, clear or resume** the hook forgets what the session saw. Each subagent has its own memory.
- **A subagent that waits** gets one line about its 5-minute cache. A `sleep` that would pass 5 minutes is stopped with "[kr] Not run": send the same command again in the next message.

## The commands

`kr <command>`. If `kr` isn't found: `node "{{HOME}}/src/kr.js" <command>`.

| Command | Use it instead of |
|---|---|
| `kr def <name>[,<name>] [paths] [-g "*.cpp"]` | grep, then read, then grep again. The whole function or class, then every other place the name is used. `Class::name` gives only that one; `User::active` finds `scopeActive`. Skips `vendor/` and `node_modules/` unless the path names them. |
| `kr map [folder]` | Opening file after file to learn a project. Its parts, which part uses which, the functions most files depend on. Always as the files are now; nothing to refresh. `kr map <file>`: what it uses and who uses it. |
| `kr map --changed[=<commit>]` | `git diff`, then a search per function. What you changed, who uses it, which tests reach it, what is gone but still used. Run it before you say a change is done. |
| `kr def <name> --up 2` | Searching for the callers, then for their callers. Tests are listed apart. Links go by name: an unclear name is left out. |
| `kr calls <name> [paths]` | A script to list what is passed to a function. |
| `kr outline <file>` | Reading a whole file to find a function. Functions, classes, routes, tests and headings, with first and last line. |
| `kr strings <file\|folder>` | Collecting the texts in code, with their lines. |
| `kr at <file> <line>[:col]` | Printing a 1,000-column line to find one spot. |
| `kr read <file> 400-520 [600-640] [<file2> 1-80]` | `sed -n`, `cat`. Numbered lines. Over 600 lines read whole: outline and the top 150; `--full` gives all. `-40`: the last 40. |
| `kr grep <pattern> [path] [-g "*.cpp"] [-i] [-F] [-w] [-C 2]` | `grep -rn`. Grouped by file, 8 matches each, 120 in all (`--per-file`, `--max`). `--body`: the whole function around each match. |
| `kr log <file> [--grep re] [--tail 40]` | `tail -500`. Each problem once with ×N and its first frame, then the last lines. Knows Laravel, PHP and access logs. From a server: `ssh host "cat x.log" \| kr log -`. Wrong without an error? Use `--grep`. `--shape`: the most common line patterns. |
| `kr run -- <command>` | A build, test or ssh command with long output. Head, tail, errors and exit code kept. |
| `<command> 2>&1 \| kr filter --kind npm` | The same for a pipe. Kinds: `ffmpeg ue npm pip composer artisan phpunit`. |
| `kr cache [--dep src,test] -- <cmd>` | Running the same test again on unchanged files. Name every folder it depends on; `--fresh` forces a run. Never for tests that use the clock, the network or a browser. |
| `kr wait <file> [--for re] [--gone]` | `sleep` and `until` loops. Up to 170 s for a file, a word in it, or a lock to go. Give the Bash tool timeout 180000. Main session: `run_in_background` is better. |
| `kr show <id\|last> [120-180] [--grep re]` | Running a command again to see another part of its output. |
| `kr audit` | Guessing what sessions cost. The first run can take minutes. |

## Habits that save the most

1. **Fewer calls.** Send independent lookups together; on a server, one `ssh host "a; b; c"`.
2. **Outline first, then read the range.** Search with a path and a glob.
3. **Don't read a file again just to be sure,** only after someone else's edit, a summary, or when you no longer have it.
4. **Quiet tools:** `git status -s`, `git log --oneline -10`, `git diff --stat` before `git diff`, `npm … --silent`, `ffmpeg -v error`.
5. **Waiting in a subagent:** keep all waits in one message under 270 s together, then wait again in a new message. After 5 minutes your cache is gone and your whole context is billed again.

## When something looks wrong

- **A note hid something you need:** run the command again with `KR_OFF=1`. If it hid lines you never saw, tell your user: that is a bug worth reporting.
- **Take it out:** `node "{{HOME}}/install.js" --undo`. Ask your user first.
