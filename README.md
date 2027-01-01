# Claude Code Cache Guard: save tokens when subagents wait

**kr terminal** is a hook, a command line tool and a skill for [Claude Code](https://claude.com/claude-code) that cut wasted
tokens on long projects. It stops long subagent waits from killing the 5-minute prompt cache, folds terminal output Claude has
already read, and gives Claude cheaper ways to read code, search and open logs. It also has a cost audit, so you can see where
your own tokens go.

Plain JavaScript for Node. No packages, no network, no account, no telemetry.

- [Why your token usage is high](#why-your-token-usage-is-high)
- [Install](#install)
- [What it does, in detail](#what-it-does-in-detail)
- [The commands](#the-commands)
- [Statistics](#statistics)
- [Questions](#questions)

## Why your token usage is high

Every time Claude Code calls the model, it sends the whole conversation again. Prompt caching makes that cheap: text that is
already in the cache costs a small part of the normal input price. But the cache expires.

**In a subagent it lasts 5 minutes.** Take a subagent with a long conversation that starts a build and runs `sleep 170` twice
in one message. By the time it answers, the cache is gone, and the whole conversation is written to the cache again, at 1.25
times the input price instead of a small part of it. Nothing on the screen tells you. On a project with long builds, tests,
renders or queues, this can happen many times a day.

On the sessions this was built on:

- Paying again for a conversation after a pause was **18.4% of the whole bill** over 30 days. That counts subagents, and main
  sessions left alone for over an hour.
- For subagents, a pause under 4.5 minutes almost never lost the cache. **A pause of 5 to 6 minutes lost it 91% of the time.**

The second leak is smaller: Claude reads the same files and the same long logs again, and every line it reads is sent again on
every later call.

## Install

Download or clone this folder to a place where it can stay, then tell your Claude: "read START-HERE-CLAUDE.md in that folder and
set this up for me". It will read the code, ask you, test, and install.

By hand:

```
node install.js --dry-run     shows every change, makes none
node install.js               installs; --no-guard leaves out the part that stops waits
node install.js --undo        takes it out again
```

The installer adds three hook entries to Claude Code's `settings.json` after making a backup, the skill, and a small `kr`
launcher. Your other hooks and settings stay as they are.

## What it does, in detail

### 1. Guards the prompt cache while a subagent waits

- **Warns.** The first time a subagent waits long, it gets one line explaining the 5 minutes. It gets at most three such notes.
- **Stops a wait that would cross the line.** The hook adds up how long the calls in one message have taken. If the next
  `sleep` would take the message past about 5 minutes, it isn't run, and Claude is told to send it again in its next message. That
  new message is a new model call, which keeps the cache alive.
- **Never stops real work.** Only commands that do nothing but wait and look are ever stopped. A build, a test, a command that
  writes a file, a background command, and anything in your main session always run.
- **Limit:** it only stops `sleep` in Bash. Other ways of waiting get the warning.

### 2. Folds terminal output Claude has already seen

- **Repeats.** When 8 or more lines in a row were already shown in the session, they become one note that says how many lines
  and where they start and end. After an edit, reading a file again shows the changed lines between such notes.
- **Long output** from builds and scripts (over 300 lines) keeps the first 60 lines, the last 80, and lines in between that look
  like errors or warnings. The full text is saved, and `kr show` opens it.
- **Noise.** Colours, progress bars and runs of nearly identical log lines are cut down.
- **Memory is per session and per subagent**, and is forgotten after a compact, a clear or a resume, so nothing is hidden that
  Claude no longer has.
- **Why it waits until afterwards:** commands run exactly as written, so permission rules still see the real command.

### 3. Gives Claude commands that answer in one call

Finding a function often takes three calls: search, open, search for its users. Each call sends the whole conversation again. `kr def`
does it in one. See [the commands](#the-commands).

### 4. Teaches Claude when to use them

A skill explains the commands, the notes, and the habits that save the most: send independent lookups together, outline a file
before reading it, and keep waits under 5 minutes.

### 5. Shows where your tokens go

`kr audit` reads Claude Code's own session files on your computer and prices every model call at list prices: re-sent context, new
context, output, dead caches, and what the trimming really took off.

### Does it make Claude worse?

It is built not to. File contents are only shortened where a line is over 400 characters or the session already saw the lines, and
long output keeps its errors. Notes mark what was folded or cut, and `KR_OFF=1` in front of a command shows everything. **But
no side by side comparison of Claude's work with and without it has been done**, so that is a design goal, not a result.

## The commands

| Command | What it answers |
|---|---|
| `kr def <name>` | Where is this function or class, what is in it, and who uses it? |
| `kr read <file> 10-40 80-95` | Several parts of one or more files in one call |
| `kr outline <file>` | Which functions, classes and headings are in this file, and on which lines? |
| `kr grep <pattern> --body` | Search with ripgrep, with the whole function around each match |
| `kr calls <name>` | Every call of a function with its arguments |
| `kr at <file> <line>:<col>` | One spot in a very long line |
| `kr log <file>` | Each problem in a log once, with a count, then the last lines |
| `kr run -- <command>` | Run a build or script and keep only the useful part of its output |
| `kr cache -- <command>` | Run a test again only if its files changed |
| `kr wait <file> --for <word>` | Wait for a file, a word in it, or a lock, without a sleep loop |
| `kr show <id>` | The full output that was cut |
| `kr gain`, `kr audit` | What was trimmed, and the whole bill |

## Statistics

All measured on one person's Claude Code sessions, tens of thousands of model calls over 30 days. Yours will differ.

**The honest headline: on the whole bill, the trimming itself saves very little.** Terminal output is one part of what
Claude reads, most of it is new and not a repeat, and re-reading it from the cache is cheap.

| What was measured | Result |
|---|---|
| Whole bill, first day with the hook on | **0.2% taken off by the hook's trimming** |
| All terminal output of the 60 biggest past sessions, replayed through the hook | 2.7% fewer characters (42,623 terminal calls) |
| Outputs the hook did trim (97 of them) | 25% smaller on average |
| `kr grep` against the full search result (10 uses) | 67% smaller |
| `kr log` against the whole log file (14 uses) | 96% smaller |
| Time the hook adds to each terminal call | about 80 ms |

The last three size rows include some test runs from while it was being built, and they compare with reading everything,
which Claude often wouldn't do. Don't read them as "96% cheaper".

**Where the money goes (30 days, at list prices):**

| Part of the bill | Share |
|---|---|
| Writing context to the cache | 41.4% |
| Re-reading the context on every call | 38.2% |
| Claude's own output | 20.3% |
| Paying again for a conversation whose cache had died (part of the first row) | 18.4% |

That last row is the biggest avoidable cost, so the waiting guard may matter more than the trimming. It was 21.4% over the
latest 7 days and 9.3% on the first day with the guard, which was on for only part of it. **That is one day, not proof.**

**Not measured:** calls saved by `kr def` and the other one-call commands. There is no way to count a call that never happened.

Check it on your own sessions, before you install anything:

```
node tools/replay.js 10     what the hook would have trimmed in your 10 biggest sessions
node src/kr.js audit        your whole bill at list prices (a subscription isn't billed this way: look at the shares)
```

Both read Claude Code's own session files on your computer and send nothing anywhere. The audit keeps its counts in this
folder, under `state`. The first run can take minutes.

## What you need

- Claude Code, in the terminal, an editor or the desktop app. Sessions that run in the cloud don't use it.
- Node 18 or newer.
- ripgrep (`rg`) for `kr def`, `kr calls` and `kr grep`. The rest works without it.
- On Windows, Git Bash for `kr run` and `kr cache`.

It was built and used on Windows. **It has not been tried on a Mac or on Linux.**

## Questions

**Why does Claude Code use so many tokens?** Mostly because each call sends the conversation again. In the sessions measured here, writing
and re-reading context was about 80% of the bill, and Claude's own output about 20%.

**How long does the Claude Code prompt cache last?** In the sessions measured here, 5 minutes in a subagent and an hour in a main session.

**Doesn't Claude Code have a setting for this?** Yes. `"subagentPromptCacheTtl": "1h"` in `settings.json` gives subagents a
[one-hour cache](https://code.claude.com/docs/en/prompt-caching) (Claude Code 2.1.242 or later). Every write to that cache costs 2 times
the input price instead of 1.25, also for subagents that never pause, so it pays off only when roughly 4 in 10 of the tokens your
subagents write are rewrites after a pause. Priced on the sessions measured here, it would have cut the whole bill by 3.3% over 30 days
and by 7.2% in the week before the guard. With the guard on, it would have added 2.5%, but that is only about a day of use. If your
agents have to sit through long waits, try the setting. The guard keeps the cheaper writes and avoids the pause instead.

**Does it help on a subscription?** The audit uses API list prices. How a plan's limits weigh each kind of token isn't published, so
look at the shares, not the dollars.

**Will it cut my bill by 60 or 90%?** No. Trimming terminal output took 0.2% off the whole bill here. The waiting guard has more to win,
up to the share your own audit shows under "cache died", but it can't win all of it.

**Does it slow Claude down?** Each terminal call takes about 80 ms longer.

**Does it send my code anywhere?** No. It has no network code. Saved output stays in the `state` folder.

## Good to know

- **The `state` folder is private.** It appears once you use the tool and holds saved command output and folder names. Delete
  it whenever you like, and never pass it on. If you share this tool, leave that folder out.
- **`kr def` goes by patterns, not a real parser.** Unusual definitions may only show under "also in".
- **Don't move or rename the folder after installing.** Run `node install.js --undo` first, then install again.

## Credits and licence

The idea of trimming terminal output for agents comes from [rtk](https://github.com/rtk-ai/rtk). No code from it is used.
Not made or endorsed by Anthropic. MIT licence, see LICENSE.
