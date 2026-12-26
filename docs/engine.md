# Engine

The engine writes each hour of the day from what the computer recorded. This document covers what it produces, how it decides, and how its quality is measured.

## What an hour contains

```json
{
  "title": "names the work, not the app",
  "summary": "one or two lines",
  "apps": ["apps involved"],
  "detail": "what happened",
  "outcome": "what was finished, only with proof, or null",
  "sources": ["IDs of the observations every claim rests on"],
  "suggestion": "a repeatable workflow or obvious next step, or null"
}
```

Rules the writer follows:

- The title names the work, not the app.
- It speaks to the user as "you", in plain words and short sentences.
- Something is finished only if a cited commit proves it; a Mail window titled "Sent: …" lets the hour say that email was sent.
- If the packet cannot tell what happened, it says so. It never fills gaps.
- A suggestion only when the hour clearly shows a repeatable workflow or an obvious next step. Most hours get none.
- Every claim traces to IDs in the packet.

## What goes into a packet

- Intervals per app, window and page, merged and with short IDs.
- Page titles are evidence of what was open. The contents of documents are not evidence of what the user did.
- Agent sessions: the project, named by its repository, turn times, and when the user submitted a message.
- Commits from local repositories in the hour, deduplicated by hash.
- Screen text and audio transcripts, when the user turned them on, as evidence of what was on screen and said.
- Calendar events, marked as scheduled, not as attended.
- Gaps with their reason, and possibly stale titles flagged as such.
- The previous hour's summary and the open threads, so work that spans hours stays connected.
- The user's corrections for this hour and nearby hours.

Packets are kept small: the cost of naming a day depends mostly on packet size.

## Lessons from the first evaluation

A full day was rebuilt from raw capture by several models, one isolated call per hour, and scored hour by hour against the user's own account of that day. Most errors came from missing or misleading input, not from the model:

| Failure | Fix |
|---|---|
| An hour written alone could not connect to the hour before (installing a tool, then removing it) | Pass the previous hour's summary and open threads |
| A terminal title stayed unchanged for three hours and was taken as the work | Flag stale titles; never treat them as evidence |
| An agent app with no window titles hid the main thread of an evening | Read agent session logs |
| A browser recorded no pages for long stretches | Repair browser capture on every platform |
| A commit made by an agent while the screen was locked was attributed to the user | Packets mark lock periods; the writer never assigns work done while away to the user |
| Some models cited IDs that did not exist | Validate every cited ID in code |
| Visitors and demonstrations could not be known from the computer | A quick way to add context to an hour, which then wins |

## Writing hours

Each hour is written a few minutes after it ends (five, so late lines from capture and agent logs arrive first), by the capture service, one hour at a time. An agent turn still running at the hour's end has nothing logged past its last record, and a written hour isn't rewritten, so the hour waits for that turn's next log record, at most 30 minutes after the hour ends; a turn can end without a closing record, and after the wait the hour is written with what the log shows. With AI off nothing is sent and the hour stays as its facts. An hour the person wasn't there for is not sent, even if an agent worked through it: nothing in front while they were at the computer, and nothing they sent an agent. A written hour is checked in code before it is stored; one that fails the checks, or whose call fails, stays as facts and is tried again later, three times in all. A spent balance or rate limit pauses writing for an hour. An hour the person corrected is never rewritten. Turning AI on writes the hours of the last day that have no text yet, not older ones.

A written hour reads the way "How Daylens talks" in `experience.md` says: the title names the work, the summary and detail group the hour by the work with how long each piece took, never a walk through the clock or the windows, with times as the app writes them (9:20 AM). What was open is not what was done or why: an open settings pane is not a permission given, and a page title is not a reason. The checks reject, besides invented IDs, apps and times, and anything called finished without a commit: "most of the hour" or "much of the hour" about something the hour shows for half of it or less, and "the rest of the hour" about something that filled half or less of what was left after the time it gives (being locked or away counts when that is what the sentence says). A list of times shares the AM or PM written after it ("4:21, 4:30 and 4:39 PM"). `node tools/eval/hours.ts` in `v2/` writes the invented seed day's hours through the same path, plus hand-built hours of what went wrong on a real day, and grades each for that voice; writer prompt changes merge only when every hour passes. The gold day is still the measure of accuracy (docs/testing.md).

## Choosing the models

To compare hour writers, run candidates on the same frozen packets and score every hour against a frozen answer key, with cost and latency recorded per call. Rank correctness first (no wrong hours, no unsupported claims), then cost, then speed. Revisit the choice whenever the packet format, the gold days or the available models change.

Daylens requests the same Claude model through Claude Code (`--model claude-opus-5-5`) and an Anthropic API key. The prices below apply only to API calls:

| Job | Model | Why |
|---|---|---|
| Writing hours | Claude Opus 5.5 (`claude-opus-5-5`), default effort | Most correct on the gold day: 10 of 16 hours right minus wrong, against 9 for Sonnet 5.5 and 6 for facts alone, with the fewest unsupported claims. About $0.59 for a 16-hour day; it runs in the background, so its 12 s per hour doesn't matter. |
| Answering Ask | Claude Opus 5.5 (`claude-opus-5-5`), low effort | Ask's evaluation (18 questions on the invented day, each asked twice) judges answers the way a person would want to hear them. Opus 5.5 at low effort passes all 18 on most runs where Sonnet 5.5 passes about 11. Before a summary or a how-long answer it lists the pieces of work and their minutes, so the same question gets the same pieces; that puts a summary's first sentence at about 4 to 6 s, other answers at about 2 to 3 s. |

Both choices rest on one gold day and are rerun on the next.

## Using a subscription

Settings › AI offers one choice for Ask and hourly summaries: **Claude**, **ChatGPT**, **Anthropic API key** or **No AI**. In Enterprise the same choice is in Account. Finding a signed-in command does not select it. Until the person chooses, none of them is shown as chosen, No AI included. Chat has its own pick, so choosing No AI is what turns it off, at once: an answer being written stops and an AI kept waiting is closed. If a command goes missing or a sign-in expires, Daylens stops writing and reports the problem in Settings. It never switches from a subscription to a paid key on its own. With No AI selected, Ask searches locally and hours stay as facts. A usage limit pauses writing for an hour from the rejection. Corrected hours are never sent for writing.

The record goes over stdin, not on the command line. Ask still selects the evidence, checks for deletions and checks each statement before showing it. A finished hour still has to pass validation. Daylens records subscription usage separately, with no API charge. The command handles sign-in. Daylens does not read or copy its credentials or pass along API keys, tokens or provider URLs from the environment.

- **Claude Code.** `claude -p` runs in a temporary directory with `--safe-mode`, empty setting sources, tools and MCP off, and `--no-session-persistence`. Ask supplies its JSON schema and streams partial structured output. In `v2/`, `node tools/eval/ask.ts --claude-cli` uses the subscription for both answers and grading. On the invented bakery day, 18/18 questions passed with two runs each. Median first checked statement was 3.94 s across 32 streamed answers. The four answers about when something was last open waited for the final check. Median completion was 5.66 s across all 36.
- **ChatGPT.** The main process shares one `codex app-server` between the reader and capture. Each request starts a new thread with `ephemeral: true`, explicit `baseInstructions` and `gpt-6.3-astra` at low effort. Ask streams message deltas. Cancellation uses `turn/interrupt`. `node tools/eval/ask.ts --codex` passed 18/18 on the same invented day. Median first checked statement was 6.09 s across 32 streamed answers and median completion was 6.21 s across all 36. Hour writing still needs a full gold-day evaluation.

**Chat** (`v2/retrieval/chat.ts`) runs the same two commands with Daylens’s seven reads, two lookups for coding conversations and a tool to make a page. Daylens answers each tool call inside its own process, so no server is started and the tools that ask for changes can’t be reached.

- **Claude Code.** The same locked-down flags as above, with `stream-json` in both directions and one in-process MCP server, as the Claude Agent SDK uses. The run ends before the model acts if the command reports any other tool. This message format isn’t documented outside the SDK, so an update to Claude Code could break it; Chat then says it couldn’t answer. With no connection Claude Code tries ten times over about three minutes; Chat stops at the fourth, about four seconds in, keeps what was already written, and says it can’t reach Claude.
- **A busy computer.** A command gets a minute to start. When one is too slow to say whether it is signed in, what it last said stands; one that hasn’t said since Daylens opened gets that minute too. A chosen AI found signed out or missing is looked at again when Daylens comes to the front, at most every five minutes for Codex, and five minutes after the last look if it was only too slow. Claude Code names what pays for an answer as it starts, so one on a key billed by use is stopped there, and Daylens says it is signed out.
- **Codex.** A server of its own in the reader, closed after five idle minutes. The reads are the thread’s `dynamicTools`, and the model catalog lists the models Codex reports with their shell and patch tools removed. The isolation below applies. With no connection Codex waits for one without end; Chat stops at its fourth failed try in a row, about four seconds in, as with Claude Code.
- **Speed.** While Chat is open, the picked AI waits already started: Claude Code as a process with its tools listed, Codex as an open thread. The lookups an answer would start with (`chatOpening.ts`) go out with the question. A follow-up that names no day of its own starts with what the questions before it looked up. A question about a day in detail starts with all of that day and its agent sessions, since an AI that opens the hours one by one takes 13 to 27 s to begin. On the invented Larkspur week at low effort, the first words of four questions came in 1.0 to 2.1 s from Claude Code (Opus 5.6) and 3.0 to 5.1 s from Codex (GPT-6.3 Astra), against 4.2 to 12.5 s and 7.1 to 15.1 s before.
- **What it reads.** `factsOnly` leaves out hour text Daylens’s AI wrote, so an answer rests on the record and the person’s corrections.

**Codex isolation.** An empty working directory and a zero project document limit do not exclude global instructions. On macOS the system sandbox hides the user's `config.toml`, `AGENTS.md` and `AGENTS.override.md` from the server without changing the login location. Windows and Linux have no such step: there Daylens refuses to start the server if either `AGENTS` file exists, and lets `config.toml` load. On every system it asks the server which MCP servers the settings list and turns each one off for its own thread, so none starts, along with every feature the settings name, which could add a tool. It switches off telemetry and added instructions, and refuses if the settings send Codex to an address that isn’t OpenAI’s. It disables tool features and supplies a model catalog with no shell or patch tool. Before sending a record it checks that the thread is ephemeral and reports no instruction sources.

## What is not in V2

Embedding-based boundaries and labels learned from past corrections are not in V2. Each would be added only after a measured gain on held-out gold days that justifies its cost. An automatic "supervising agents" state is not inferred; an agent working while its window is in front is recorded as exactly that.

## Measuring quality

See [Testing](testing.md#gold-days).
