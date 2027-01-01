---
name: kr-terminal
description: The kr terminal commands (def, read, outline, grep, calls, log, run, cache, wait, show) that give the same facts in fewer tokens, and the hook that folds lines a session already saw. Use whenever you read code or files from the terminal, search a codebase, read a game or build log, run builds, tests, ffmpeg or scripts with long output, wait for a file or a lock, or see a "[kr]" note in a command's output.
---

# kr terminal

Home: `{{HOME}}` (README.md there has the numbers and how it works).

## Start here: four swaps

| Out of habit | Do this |
|---|---|
| `grep -rn name`, then `sed -n` on the hit, then `grep` for its users | `kr def name src` (all three in one call) |
| `grep -n` when you will open the match anyway | `kr grep pattern src --body` |
| Several `sed -n a,bp` calls, one per message | `kr read a.js 10-40 80-95 b.cpp 5-60` |
| One small lookup per message | All lookups that don't depend on each other in the same message |

**Why: a call costs more than its output.** Every model call re-sends the whole context. Saving one call beats trimming thousands of characters.

## The hook (automatic once installed)

Every Bash and PowerShell command runs exactly as you wrote it. Afterwards the hook trims what comes back:

- **Lines you already saw** in this session (8 or more in a row, same order) become one note:
  `[kr] 60 lines here are the same as output you already saw in this session, from "…" to "…".`
  You still have those lines in your context, so carry on.
- **After an edit**, reading the file again shows only the changed lines between notes like that.
- **Long output from builds, scripts and ffmpeg** keeps its head, its tail and the lines that look like errors. The note gives an id: `kr show <id>` opens the rest.
- **File contents and lists of files are never squeezed.** For cat, sed, grep, git show, ls, find and similar, only repeats are folded, and lines over 400 characters are cut with a marker.
- **Need the full text again?** Bash: `KR_OFF=1 <command>`. PowerShell: `$env:KR_OFF=1; <command>`.
- **After a compact, clear or resume** the hook forgets what the session saw. Each subagent has its own memory.
- **A subagent that waits** gets one line about its 5-minute cache, at most 3 times. With the guard installed, a Bash `sleep` that would pass 5 minutes is stopped with "[kr] Not run": send the same command again in the next message.

## The commands

`kr <command>` in a bash shell. If `kr` isn't found: `node "{{HOME}}/src/kr.js" <command>`.
`def`, `calls` and `grep` need ripgrep (`rg`) on the PATH.

| Command | Use it instead of |
|---|---|
| `kr def <name> [paths] [-g "*.cpp"]` | grep, then read, then grep again. Prints the whole function or class wherever it is defined, then every other place the name is used. A body over 90 lines shows its first line and the start: open the rest with `kr read`. |
| `kr calls <name> [paths]` | A throwaway script to list what is passed to a function. One line per call with its arguments. |
| `kr outline <file>` | Reading a whole big file to find a function. Functions, classes and headings with line numbers. |
| `kr at <file> <line>[:col]` | Printing a 1,000-column line to find one spot. Splits the line into statements and marks the one at that column. |
| `kr read <file> 400-520 [600-640] [<file2> 1-80]` | `sed -n 400,520p`, `cat`. Several files and ranges in one call, numbered lines. A file over 600 lines read whole gives its outline and the top 150 lines; `--full` gives everything. `-40` means the last 40 lines. |
| `kr grep <pattern> [path] [-g "*.cpp"] [-i] [-F] [-w] [-C 2]` | `grep -rn`. Grouped by file, 8 matches per file, 120 in total, then a list of the other files. `--per-file` and `--max` change the caps. `--body` prints the whole function around each match. |
| `kr log <file> [--grep re] [--tail 40]` | `tail -500 build.log`. Each problem once with ×N and its first and last line, then the last lines. A stack trace counts as one problem. `--shape` shows the 30 most common line patterns. |
| `kr run -- <command>` | Running a build or script with long output. Noise removed, head, tail and errors kept, exit code kept, full output saved. |
| `<command> 2>&1 \| kr filter --kind npm` | The same for a pipe. Kinds: `ffmpeg ue npm pip git`. The exit code is the pipe's, not the command's. |
| `kr cache [--dep src,test] -- <cmd>` | Running the same deterministic test again on unchanged files. A changed file in the `--dep` folders runs it again; name every folder the test depends on. `--fresh` forces a run. Never for tests that use the clock, the network or a browser. |
| `kr wait <file> [--for re] [--gone]` | `sleep` and `until` loops. Waits up to 170 s for a file, a word in it, or a lock to go, then prints its last lines or "still waiting". Give the Bash tool timeout 180000. In a main session `run_in_background` is better still. |
| `kr show <id\|last> [120-180] [--grep re]` | Running a command again to see another part of its output. |
| `kr audit` | Guessing. The whole bill at list prices, and the share the terminal took off it. The first run can take minutes. |
| `kr gain` | Only what each command trimmed. Not a share of the bill. |

## Habits that save the most

1. **Fewer calls.** Send independent lookups together.
2. **Outline first, then read the range.**
3. **Don't read a file again just to be sure.** Read it again after someone else's edit, after a summary, or with `KR_OFF=1` when you no longer have it.
4. **Search narrow.** Pass a path and a glob.
5. **Ask a question of a log:** `kr log` or `kr log --grep "MyModule|Exception"`, not a 500-line tail.
6. **Quiet tools:** `ffmpeg -hide_banner -v error -nostats`, `git status -s`, `git log --oneline -10`, `git diff --stat` before `git diff`, `npm … --silent`, `pip -q`.
7. **Waiting.** Main session: `run_in_background`, then wait for the notice. Subagent: keep all waits in one message under 270 s together, then wait again in a new message. After 5 minutes a subagent's cache is gone and its whole context is billed again.
8. **Batching isn't reading more.** Every line you read stays in your context and is re-sent every turn.

## When something looks wrong

- **A note hid something you need:** run the command again with `KR_OFF=1`. If it hid lines you never saw, tell your user: that is a bug worth reporting.
- **Take it out:** `node "{{HOME}}/install.js" --undo`. Ask your user first.
