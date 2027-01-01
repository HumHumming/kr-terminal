# kr terminal: save tokens in Claude Code

When a Claude Code subagent waits more than 5 minutes for a build or a test, its prompt cache expires, and the next call pays for
the whole conversation again. This hook stops that wait before it gets too long. It also folds terminal output Claude has already
seen, and adds `kr` commands that find and read code in fewer calls.

On the sessions it was built on, paying again after pauses was 18.4% of the bill over 30 days. On the guard's first day it was 9.3%.

## Install

Put this folder somewhere it can stay and tell Claude: "read START-HERE-CLAUDE.md in that folder and set this up for me".

Or do it yourself:

```
node install.js --dry-run     shows every change, makes none
node install.js               installs
node install.js --undo        takes it out again
```

You need Node 18 or newer, and [ripgrep](https://github.com/BurntSushi/ripgrep) for the search commands. On Windows, `kr run` and
`kr cache` use Git Bash. It was built on Windows and hasn't been tried on Mac or Linux yet.

It has no packages, no network code and no telemetry.

## What it does

- **Guards the cache.** If a subagent's next `sleep` would push a wait past 5 minutes, Claude is told to send it in a new message, which
  keeps the cache alive. Builds, tests and your main session are never stopped.
- **Folds repeats.** Lines Claude already saw in the session become a one-line note. Very long build output keeps its start, its end and
  its errors, and `kr show` opens the rest. This is the smaller saving, 0.2% of the bill on the first day.
- **Shows your bill.** `kr audit` prices your own sessions and shows how much went to expired caches. Run it before you
  install to see how much you lose that way: `node src/kr.js audit`.

Put `KR_OFF=1` in front of a command to get its full output.

## Commands

| Command | What you get |
|---|---|
| `kr def <name>` | A function or class, and everywhere it is used |
| `kr read <file> 10-40 80-95` | Several parts of one or more files |
| `kr outline <file>` | Functions, classes and headings with line numbers |
| `kr grep <pattern> --body` | Matches with the whole function around them |
| `kr calls <name>` | Every call of a function, with its arguments |
| `kr log <file>` | Each problem in a log once, with a count |
| `kr run -- <command>` | A build or script, with only the useful output |
| `kr cache -- <command>` | A test that runs again only when its files change |
| `kr wait <file> --for <word>` | A wait for a file or a word in it, without a sleep loop |

## Claude Code's own cache setting

`"subagentPromptCacheTtl": "1h"` in `settings.json` gives subagents a [one-hour cache](https://code.claude.com/docs/en/prompt-caching).
Writing to it costs 2 times the input price instead of 1.25, so it pays off when your subagents pause a lot. On the same sessions it
would have cut the bill by 3.3% over 30 days. The guard keeps the cheaper cache and avoids the pause.

## Good to know

The `state` folder holds saved command output, so leave it out if you share your copy. Run `--undo` before you move the folder.

The idea of trimming terminal output comes from [rtk](https://github.com/rtk-ai/rtk); no code from it is used. Not made or endorsed by
Anthropic. MIT licence.
