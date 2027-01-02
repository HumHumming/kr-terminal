# kr terminal

A hook and a `kr` command for [Claude Code](https://code.claude.com/docs). It does three things:

1. **It warns agents that wait too long.** A subagent's prompt cache lives for 5 minutes. If it waits longer, its next call pays for the
   whole conversation again, and nothing on the screen says so. The hook stops such a wait in time and lets Claude send it again.
2. **It shortens what Claude reads back.** Lines Claude already saw become a one-line note. Very long build output keeps its start, its
   end and its error lines; the rest opens with `kr show`. Files and lists of files stay whole.
3. **It gives Claude better lookups.** `kr def save` prints a function and everywhere it is used, in one call instead of three. It looks in
   the files the moment you ask, so there is no index to build or keep up to date.

Everything runs on your computer. No packages, no network code, no telemetry.

## Is it worth it for you?

These are our own measurements, on our own past sessions, not a promise:

- **Waiting agents:** in our two batches of agents that waited the most, lost caches were 20% and 39% of the cost at list prices.
  Replayed over the same sessions, the hook would have stopped waits worth up to 13%. If your agents don't wait, you save nothing here.
- **Shorter output:** 4.1% fewer characters in 137 past sessions (16,314 terminal calls). 1.6 points of that are the ends of lines over
  400 characters, which are marked and can be opened. The other 95% was text Claude had not seen yet, and no hook should touch that.
- **The price:** each terminal call takes about a tenth of a second longer, measured on one Windows PC.

Look at your own sessions first. This installs nothing and sends nothing; the first run can take minutes:

```
node src/kr.js audit          look at "cache died"
```

## Install

You need [Node](https://nodejs.org/en/download) 18 or newer and a recent Claude Code. [ripgrep](https://github.com/BurntSushi/ripgrep)
is optional: with it, searching is faster.

Download this repo (green **Code** button, **Download ZIP**, or `git clone`) and put the folder where it can stay, for example `tools` in
your home. Claude Code will run it from there. Then open a terminal **in that folder**.

Rather have Claude do it? Tell it: "read START-HERE-CLAUDE.md in this folder and set it up for me".

**Linux** (Ubuntu, Debian and others)

```
node --version                the one that comes with an older Ubuntu can be too old
node install.js --dry-run     shows every change, makes none
node install.js
```

No `sudo`. If `~/.local/bin` is not on your PATH, the installer prints the line that adds it. Optional: `sudo apt install ripgrep`.

**Mac**

```
node --version
node install.js --dry-run
node install.js
```

No `sudo`. The installer prints the line for your PATH if you need it. Optional: `brew install ripgrep`.

**Windows** (PowerShell or Git Bash)

```
node --version
node install.js --dry-run
node install.js
```

The installer says how to make `kr` work in PowerShell too. `kr run` and `kr cache` need [Git for Windows](https://git-scm.com/downloads/win).
Optional: `winget install BurntSushi.ripgrep.MSVC`.

**Claude Code on the web**

A web session doesn't see your computer, so kr goes into the repo you work on:

```
node install.js --project <repo> --dry-run
node install.js --project <repo>
```

Look at what it wrote in `<repo>/.claude`, then commit and push it. The installer prints the git commands. Good to know:

- It works in sessions on **one** repo. With several repos, or in a thread of a claude.ai project, Claude Code doesn't
  [read a repo's hooks](https://code.claude.com/docs/en/settings#settings-in-cloud-sessions).
- Everyone who clones the repo gets these files. On your own computer this copy of the hook does nothing.

**Then start a new Claude Code session.** To check it, have Claude run `cat` on a file of 100 lines twice: the second time it gets a
`[kr]` note.

## Where it has been tested

| System | So far |
|---|---|
| Ubuntu, with and without ripgrep | every test passes on GitHub, Node 18, 22 and 24 |
| Mac with Apple chip, with and without ripgrep | the same |
| Mac with Intel chip, without ripgrep | the same |
| Windows, with and without ripgrep | the same |
| Alpine Linux, without bash and ripgrep | every test passes on GitHub, Node 22 |
| Claude Code on the web | imitated on Ubuntu, not tried in a real session |
| Other Linux systems, Windows with WSL | not tried |

`node tools/test-all.js` runs every test on your system, in a few minutes. If something fails, please open an issue.

## Commands

Claude learns them from the skill that is installed with it. You can use them too.

| Command | What you get |
|---|---|
| `kr def <name>` | A function or class, and everywhere it is used |
| `kr read <file> 10-40 80-95` | Several parts of one or more files |
| `kr outline <file>` | Functions, classes, routes, tests and headings with line numbers |
| `kr grep <pattern> --body` | Matches with the whole function around them |
| `kr calls <name>` | Every call of a function, with its arguments |
| `kr log <file>` | Each problem in a log once, with a count |
| `kr run -- <command>` | A build or script, with only the useful output |
| `kr cache -- <command>` | A test that runs again only when its files change |
| `kr wait <file> --for <word>` | A wait for a file or a word in it, without a sleep loop |
| `kr show <id>` | The full output behind a `[kr]` note |
| `kr audit` | What your sessions cost at list prices, and how much went to lost caches |

`kr help` lists the rest. Put `KR_OFF=1` in front of any command to get its output untouched (PowerShell: `$env:KR_OFF=1; <command>`).

**Laravel and PHP.** `kr def User::active` finds `scopeActive`, `kr def full_name` finds the accessor, and a route is shown with the
groups around it. `vendor/` is skipped unless you name it. `kr log storage/logs/laravel.log` gives each exception once, with the first
line of your own code in its trace. It only reads files and never runs artisan. Tested on invented samples, not on a real project yet.

**Servers over ssh.** `ssh host "cat app.log" | kr log -` reads a log from a server; nothing is installed there. Laravel, PHP `error_log`
and Apache, nginx and LiteSpeed access logs are understood. Files you read with `ssh host "cat …"` stay whole. `kr run -- ssh …` says
whether the connection or the command failed.

**Git.** Diffs, logs and lists of files stay whole. Long runs of line-ending warnings and progress lines become a count. Conflicts,
refused pushes and connection errors always show.

## What it does not do

- It doesn't make Claude read less code. Most terminal output is code Claude asked for.
- It doesn't watch the main session's waits. With an API key that cache lives 5 minutes too, unless you
  [choose an hour](https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself).
- It doesn't shorten the output of commands that failed: Claude Code doesn't let a hook change those. It only adds a line when a path was not
  there: which file has that name, or what the folder holds.
- It doesn't change your commands or approve anything for you.
- `kr def` reads brackets, it is not a compiler. Where it has to guess the end of a function, it says so.

**Your data.** The `state` folder next to the code holds saved output as plain text. All that your commands print can be in it,
secrets too. Leave it out when you share your copy. `kr log` hides mail addresses, passwords and tokens in server logs, but not names
or phone numbers.

**Agents that spend the whole job waiting** are better off with Claude Code's own
[one-hour cache](https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself), for that one agent only, because writing to it
costs more. The hook sees the setting and lets that agent wait:

```yaml
experimental:
  cacheTtl: 1h
```

## Update, move, remove

**Update:** `git pull`, or unpack the new ZIP over the old folder. Then run `node install.js` again. For a repo, run it with
`--project <repo>` again and commit.

**Move the folder:** move it, then run `node install.js` from the new place.

**Remove:**

```
node install.js --undo
node install.js --project <repo> --undo     for a repo; commit that too
```

This takes out the hook, the skill and the `kr` command, and leaves your other settings alone. Backups named
`settings.json.before-kr-…` stay next to your settings until you delete them. Then you can delete the folder.

## Credits

The idea of trimming terminal output comes from [rtk](https://github.com/rtk-ai/rtk); no code from it is used. Not made or endorsed by
Anthropic. MIT licence.
