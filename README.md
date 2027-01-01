# kr terminal: stop paying twice for the same Claude Code conversation

**Running lots of Claude Code agents on long builds, tests or renders? This is where your money goes.**

A subagent's prompt cache lives for 5 minutes. When the agent waits longer than that, its next call pays for the whole conversation
again, and nothing on the screen tells you. The more agents you have waiting, the more often you pay.

In the two most wait-heavy batches of agents we measured, dead caches made up **20% and 39% of what those agents cost**. Replayed over the same
sessions, this hook would have stopped waits worth up to 13% of it.

kr terminal stops those waits before the cache dies. It also cuts repeated terminal output, and gives Claude commands that find and
read code in one call instead of three.

See what you're losing first. This reads your own sessions, on your computer, and installs nothing:

```
node src/kr.js audit          look at "cache died"
```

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

- **Keeps the cache alive.** If a subagent's next `sleep` would push a wait past 5 minutes, Claude is told to send it in a new message,
  which renews the cache. Your builds, tests and main session always run.
- **Cuts the noise.** Lines Claude already saw become a one-line note. Very long build output keeps its start, its end and its errors, and
  `kr show` opens the rest. Files and lists of files stay whole.
- **Shows your bill.** `kr audit` prices every call and shows how much went to dead caches.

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

## Good to know

The `state` folder holds saved command output, so leave it out if you share your copy. Run `--undo` before you move the folder.

**For agents that spend the whole job waiting,** add Claude Code's own [one-hour cache](https://code.claude.com/docs/en/prompt-caching) to
that one agent. Writing to it costs more, so keep it off your other agents. The hook sees the setting and lets that agent wait:

```yaml
experimental:
  cacheTtl: 1h
```

The idea of trimming terminal output comes from [rtk](https://github.com/rtk-ai/rtk); no code from it is used. Not made or endorsed by
Anthropic. MIT licence.
