# Privacy and security

Your personal record stays on your computer, and you decide what Daylens sees. [Work accounts](#work-account-sync) also share work blocks with your organisation. Daylens never records what you type, and it records the screen or audio only if the user turns that on.

## In the beta

This document describes the finished product. Where a promise isn't built yet, it says **Not built yet** beside it. The [data inventory](#data-inventory) describes what the code on `main` actually stores and sends. The beta also differs in these ways:

- **Not notarized, macOS only.** The app is signed with a local identity, so macOS asks the user to choose Open Anyway the first time. Updates are off; new versions come from GitHub releases. The Windows package builds and passes certification in CI, but it hasn't been submitted to the Store or tested on a Windows 11 client ([Windows Store package](operations/windows-store.md)).
- **No personal beta analytics.** Enterprise deployments can enable the product events described below.
- **No Daylens AI and no billing.** Settings › AI offers Claude, ChatGPT, Anthropic API key or No AI. For subscriptions the installed command handles sign-in and credentials. No AI keeps Ask local and hours as facts, even with a key saved. See [configuration limits](engine.md#using-a-subscription).
- **The record isn't encrypted by Daylens.** On macOS it's a database in the user's Library folder, in a folder only the user's account can open; Daylens makes it owner-only and tightens it on every start. Other accounts on the computer can't open it; any program running as the user can. With FileVault on, macOS encrypts it at rest. On Windows the folder isn't tightened (`v2/capture/store.ts:296`): it keeps the access the user profile gives it, so the user, local administrators and any program running as the user can read it, and only BitLocker encrypts it at rest.
- **No commits, calendar, screenshots or audio in the record.** None of these are recorded yet, and the hour writer receives none of them. The Agents screen reads each agent session's own commits from its folder when it opens and keeps none of them.
- **Browser history is read on macOS only.** On Windows, pages come only from the Daylens browser extension. Linux reads no browser history and has no extension connection yet.
- **No Terms and Privacy page yet.**

## What Daylens records

- The app in front and its window titles. Under Wayland on Linux, only if the user turns on See the app in front: a GNOME Shell extension or KWin script then sends the window's app, title and process to Daylens's helper on the user's session bus, and the helper takes it only from GNOME Shell or KWin. The check is by process name, so a program running as the user could pose as them, as it could read Daylens's record. The add-on sends to whichever program holds the name `app.daylens.Capture1` on the bus: a program running as the user that takes it before Daylens's helper does keeps it, and receives the windows and titles, for as long as it runs, and the helper then sees no window (it writes `compositor_name_failed` to its log). On macOS, also the path of the file a window shows, when the app reports one (`AXDocument`), so the window can reopen that file. It is kept only with a title, never for a private or browser window, and never sent to an AI or an assistant.
- The page in normal browser windows: its title and its address, with tracking codes, tokens and most other parameters removed. Pages from browser history are read from the start of the day Daylens is installed. History is read on macOS only so far (`v2/capture/history.ts:1`); on Windows, pages come only from the extension.
- When the computer is idle, locked or asleep.
- The user's own commits in git repositories under the usual code folders in the home folder: message and time. Commits made by coding agents are marked as theirs. **Not built yet:** no reader finds them, and the hour writer passes no commit source (`v2/engine/hourWriter.ts:119`). The Agents screen reads the commits each agent session made, from its own folder, only to show them and put them in its pickup note: subject and time, links removed, never stored or sent anywhere.
- With permission: calendar events. **Not built yet**, for the same reason.
- Claude Code and Codex sessions, unless the toggle in onboarding is turned off (it is on by default): when each session ran, its project folder and branch, and when a message was submitted. Never what was said.
- Only if turned on in Settings › Recording and privacy (off by default): screenshots, whose text is read on the computer, and audio, transcribed on the computer. **Not built yet:** neither helper has screen or audio capture code, and Settings has no such switch.

## What Daylens never records

- Keystrokes or anything typed.
- Screenshots or audio, unless the user turns them on. Even then, never from private windows, excluded apps or sites, or paused time.
- File contents.
- Pages and titles from private and incognito windows. On Windows the capture helper reads the active app and window title even in private windows. Daylens discards recognised browsers’ window titles before storage, and the extension cannot run in private windows.
- Anything in an excluded app or site.

## Where data lives and what can leave the computer

The record is stored in a local database on the user's computer. The personal app keeps no Daylens cloud copy of your day. Work accounts also send [work blocks](#work-account-sync) to your organisation. See [What leaves the computer today](#what-leaves-the-computer-today).

| What | Goes to | When | How to stop it |
|---|---|---|---|
| One hour's facts: window and page titles, addresses, app names and times, agent sessions and their projects, commit messages, calendar events, the previous hour's text, open threads and corrections from nearby hours, plus screen text and transcripts when those are on. Commits, calendar events, screen text and transcripts aren't built yet, so none are sent today. | The chosen AI provider, directly | Each hour, while AI is on | Choose **No AI**. Hours stay as facts. |
| The new question and the full current conversation, oldest first. Each earlier exchange includes the question, when it was asked and the full answer text if available. A question that returned search results contributes only its text and time. This separate request rewrites the follow-up so it can be searched on its own. | The chosen provider | When Ask receives a follow-up with AI on | Choose **No AI**. Ask searches locally for each question on its own. |
| The question, rewritten for a follow-up, and the relevant excerpts up to Ask’s limits. These cover the days named, or today if there is no date or search term. Otherwise they cover matching hours, including other hours a matching page was open at the same address. Excerpts include apps, gaps, pages, files, windows and the person’s corrections. Daylens leaves out its own written hour text and the conversation. A test checks the exact request. | The chosen AI provider, directly | When Ask requests an answer | Choose **No AI**. Ask then searches instead. |
| What an assistant reads | That assistant's own AI service | When a connected assistant reads days | Disconnect it. Every read is logged in Settings. |
| [Work blocks and device information](#work-account-sync) | Your organisation’s Daylens server | While signed in to a work account | Sign out of the work account. |
| Account, plan, usage and payments. **Not built yet:** there is no billing service ([Billing](billing.md)). | The Daylens billing service | When the user has an account or plan | Never includes activity, prompts or answers |
| Enterprise product milestones and Ask token counts and cost from the usage ledger | PostHog | Off unless enabled in the [deployment](operations/windows-enterprise.md#enterprise-analytics) | Remove the project settings and rebuild the affected apps. |
| Enterprise failure category, event ID, timestamp, desktop version and known exit reason | Sentry | Off unless [configured separately](operations/windows-enterprise.md#enterprise-error-reports) | Remove the public DSN and replace the builds. |

- Error reporting excludes exception messages, stacks, work content, requests, headers, account details and memory dumps. There is no session replay. The receiving service sees the network connection’s IP address.
- Enterprise analytics use temporary random IDs. Events omit names, accounts, organisation and client IDs, work records, prompts, answers, URLs and errors. Daylens requests no person profiles or location enrichment. It sends no cookies or referrer and records no sessions. As with any direct network request, the receiving service can see the connection’s IP address.

- Ask checks the record before sending a follow-up. A correction removes earlier answers from the conversation sent to the provider and keeps the questions. A deletion, retention change or replaced record excludes the entire earlier conversation. If any of these changes happen while Ask is answering, it stops before sending another request or retry. Only the record and the person’s corrections count as evidence. Settings › Assistants logs each request with the original question. Daylens never saves earlier answers or the rewrite in the log.
- With Daylens AI (**not built yet**), the billing service issues a short-lived token for one request, and the app calls the model provider directly. The billing service never receives the hour's content.
- What an assistant reads can be kept by that assistant's AI service, and Daylens cannot recall it afterwards. The [privacy policy](https://christian-tonny.dev/daylens/privacy) states this, and Settings › Assistants says so above the apps to connect.
- Screenshots and audio themselves never leave the computer.
- Nothing else from the record leaves the computer.

### Work account sync

The Enterprise app keeps a separate record and upload queue for each organisation and member. It sends your organisation a random device ID, operating system, app version and work blocks. Each block includes an ID, revision, start and end times, activity type and label. It can include the app name, client and project IDs, a confidence score, and whether Daylens matched the client or project or you set it in an hour edit. That last field says only who set it, nothing about what you typed or what was on screen.

If you edit an hour’s title or summary, only the fields you change go with its work blocks. Older edits that saved both fields without recording which changed stay local. Without an edited title, the app uses a general label such as “Meeting”. Work sync leaves captured window and page titles, addresses, browsing history, file paths, screenshots, audio and unedited AI text on the computer. The separate AI requests above have their own rules.

The queue keeps each pending change until the server confirms its revision. Deleting work or shortening retention updates the organisation’s copy only after a successful sync. For a removed block, the app sends its ID, revision, times and type with a deletion flag. The server clears the times and content, recalculates daily totals and keeps a deletion marker so an old upload cannot restore it. Signing out stops uploads and leaves the local queue in place.

## Controls

- Pause for an hour, until tomorrow, or until resumed.
- Exclusions by app or site, applied before storage, with sensible defaults on (password managers, banking).
- Retention: how long history is kept.
- Delete the last ten minutes, an hour, a day, a range, or everything. Deletion reaches observations, hours, the search index, Ask answers that cited the material, and day notes (day notes aren't built yet). Tombstones stop deleted material from being imported again.
- Disconnect any assistant.
- Settings shows what was sent to AI and when, and every read by each assistant. Settings › AI (Account in Enterprise) lists the last 50 sends to AI, newest first: each hour sent for its summary, each Ask question, and each follow-up's rewrite (the follow-up and the chat so far, sent before the follow-up is answered), with where it went (Claude, ChatGPT or the Anthropic API) and when. Each send is listed as it goes out, and a retry is a send of its own. A send still out says "Sending". One that got no usable answer says "Failed: no answer came back": a timeout, a dropped connection, a Claude Code or Codex run that ends early or stops at a usage limit, a refusal or a cut-off answer, or an attempt that was retried. A send still out when Daylens quits, crashes or is stopped is marked failed when Daylens starts again: an hour when recording starts, an Ask question when Ask's reader starts. An attempt that provably never left the computer isn't listed: one made with no network connection, or one whose Claude Code or Codex could not be started. The list is read from its own record of sends (`ai_sends`, read in `v2/app/reader/settings.ts`), kept apart from the usage ledger so a send never counts toward usage or cost. Sends made before this record existed are listed, as answered, from the usage ledger, so a failed send from before then isn't listed. The list keeps what left the computer after the hour or question is deleted, showing only "A question in Ask Daylens" once the question itself is gone. Settings › Assistants shows assistant reads and requests.
- Answer what an assistant asks to change: delete, resume, record an app again, correct an hour, or change retention. Nothing happens without a yes.

## Security requirements

- **Captured text is untrusted.** Page titles, document names and agent logs can contain instructions. The writer has no tools and no authority, its output is validated in code, and all text is rendered as plain text.
- **No feedback loops.** Daylens's written text is never used as evidence for later writing.
- **Secrets** (API keys, account tokens) are stored in the platform's secure storage and never written to logs or the database.
- **Claude Code account email.** When used for Ask or a finished hour, Claude Code adds the signed-in account's email address to the model's context. It goes only to Anthropic.
- **Codex instructions.** Daylens checks that the thread has no instruction sources before sending a record. It blocks the user's global instructions and configuration on macOS and refuses the route if those files exist on Windows or Linux.
- **Signing.** Releases are signed on every platform with a stable identity: Developer ID with notarization on macOS, signed packages on Linux. The macOS beta is signed with a local identity, and no Windows or Linux release exists yet. On Windows, Daylens ships through the Microsoft Store, which signs the package and installs its updates. Any Windows build distributed outside the Store is meant to be Authenticode-signed (installer, app and helper, timestamped and verified after packaging), with updates that refuse to install when the publisher cannot be verified. Nothing outside the Store is signed yet: the Enterprise pilot installer is unsigned and updates by hand ([Windows Enterprise pilot](operations/windows-enterprise.md#signing)).
- **Updates** are signed and verified before install.
- **The MCP server** is local to the machine. Its reads change nothing. Its writes only file requests: an assistant can pause recording or exclude an app or site on its own, and anything that deletes, records more or changes the record waits for the person's yes on a card in Daylens, which an assistant can't give. See [System design](system-design.md#assistants).
- **Running the app as Node.** The packaged app lets its binary run as Node (Electron's `runAsNode` fuse), so assistants can start the MCP server without installing Node. On macOS any local program could then run code as Daylens with Daylens's permissions, so the main app holds no macOS privacy permission: Accessibility belongs to the capture helper's own bundle, and any later permission (calendar, for example) goes to a helper too.
- **Payments.** Card data is entered only in the payment provider's hosted checkout. Not built yet.

## Promises that need proof

Each of these has an automated test before release. See [Testing](testing.md#acceptance-tests).

- Pages and titles from private windows are never stored on any platform, including while the window is open, after it closes and after a restart.
- A browser window not confirmed normal never has its page or title stored.
- Exclusions apply before storage.
- Deletion reaches every copy and is not re-imported.
- Pausing stops capture for exactly the chosen time.
- Screen and audio recording capture nothing until turned on, and never capture private windows or excluded apps and sites.
- Nothing is sent to an AI provider when AI is off.
- The billing service never receives activity.
- Nothing said in a Claude Code or Codex session is stored.

## Terms and Privacy page

A plain-language page reachable from onboarding and Settings that states the above: what is recorded, what never is, what can leave the computer, and how to control it.

The privacy policy is published at [christian-tonny.dev/daylens/privacy](https://christian-tonny.dev/daylens/privacy) (`apps/site/app/(launch)/privacy/page.tsx`). Onboarding's "Your day so far" step and Settings › Recording & privacy link to it and open it in the browser. **Not built yet:** the Terms page, and an Enterprise policy that covers work sync; the published policy describes the personal app only, so Enterprise Settings doesn't link to it.

## Data inventory

What the code on `main` stores and sends today, table by table. When this section and the code disagree, the code is right and this section is corrected. Every path below is relative to the repository.

The personal record lives in `~/Library/Application Support/Daylens V2` on macOS, `%APPDATA%\Daylens V2` on Windows, and `daylens-v2` under `$XDG_DATA_HOME` (or `~/.local/share`) on Linux (`v2/app/main/paths.ts`). Inside the Store package, Windows redirects that folder into the package's private folder under `%LOCALAPPDATA%\Packages`. Uninstalling the package removes that folder. [Browser pairing secrets](#other-files) remain in Windows Credential Manager and in the browser’s extension storage.

Work accounts keep a separate local record and sync queue under `Daylens V2 Shell Enterprise/members/` in the app data folder. Each subfolder is named with a hash of the organisation and member IDs. The organisation’s server stores devices, work blocks and daily totals in PostgreSQL (`v2/web/lib/desktop-sync.ts`). It keeps them for the firm's retention setting (13 months by default; timesheets that were sent 7 years), once the operator schedules `db:prune`; recorded leave, the firm's audit log and its devices are kept for as long as the firm is, apart from Reports questions. The audit log includes each question an admin asks in Reports and its answer, with the names and hours in it, which the firm's owners and the admin who asked can read; `db:prune` deletes each of these rows once the question is older than the activity retention setting, counted from when it was asked. Summaries of a person's day or week are worked out from the daily totals, leave and timesheets when a page opens and never stored; when a deployment turns on AI rewrites, the rewritten text is kept in the server's memory only, until it restarts. It deletes a whole firm on request with `db:delete-org` ([web README](../v2/web/README.md#keep-data-to-each-firms-retention-setting)). See [Work account sync](#work-account-sync) for deletion and sign-out behaviour.

Daylens encrypts none of the record. Protection at rest comes only from the folder's permissions and from FileVault or BitLocker, if they are on. On macOS the folder is owner-only (`v2/capture/store.ts:294-296`). On Windows it keeps the user profile's access, so local administrators can read it too.

### The database

One SQLite file, `daylens-v2.sqlite` (`v2/capture/store.ts:10`), in WAL mode (`v2/capture/store.ts:306`) with `secure_delete` on (`v2/storage/index.ts:199`). After a deletion or a retention pass, a scrub also clears the freed pages, so removed text is gone from the file on disk.

**Retention** is set by the user, and its default is to keep everything (`v2/storage/rules.ts:100`). Material older than the retention period is never written, and older rows are pruned in the background (`v2/storage/deletion.ts:392`). **Delete** means deletion by range, app, site or everything (`v2/storage/index.ts:386-403,488`). Rows go at once; the scrub that clears their pages on disk can finish later. Rows of the record that go are covered by a tombstone, which stops them from being imported again.

| Table | What it holds | Retention | Deleted by | Code |
|---|---|---|---|---|
| `observations` | Each focus change, history visit, and idle, session and power event: app ID, name and path, process ID, window title (cleaned and raw), page address, document path, event and recorded times, time zone | Pruned past retention | Delete by range, app, site or everything | `v2/capture/store.ts:125` |
| `capture_gaps` | Times with no activity recorded, and why: a pause, an exclusion, lock or sleep, or a capture problem | Pruned past retention | Delete | `v2/capture/store.ts:155` |
| `capture_runs` | Each helper run: platform, helper version, process ID, OS version, boot ID, heartbeats, permission state, configuration | Kept | Not removed by delete or retention | `v2/capture/store.ts:107` |
| `meta` | Internal markers: schema state, pending scrub and purge work, browser pairings (ID, browser origin, time paired; never the secret) | Kept | Entries are removed when their work is done | `v2/capture/store.ts:106`, `v2/capture/browserLocal.ts:40` |
| `exclusions` | Excluded apps, programs and sites, including the defaults | Kept | Removed in Settings | `v2/capture/store.ts:169` |
| `exclusion_periods` | When each exclusion was in force, so excluded time stays out after the exclusion is removed | Kept | Not removed | `v2/storage/schema.ts:358` |
| `intervals` | Time per app, window and page, derived from observations | Pruned past retention | Delete | `v2/storage/schema.ts:12` |
| `hours` | Each hour's title, summary, detail, outcome, sources and suggestion, written by AI or left as facts | Pruned past retention | Delete clears or removes the hour | `v2/storage/schema.ts:36` |
| `threads`, `thread_hours` | Titles of ongoing work across hours, and which hours belong to each | Links go with their hours; a thread title can outlive its hours after retention pruning | Delete | `v2/storage/schema.ts:61,67` |
| `corrections` | Hour edits and which fields changed. Older paired edits can also contain unchanged generated text | Go with their hour | Delete | `v2/storage/schema.ts` |
| `search_docs`, `search` (FTS5) | Searchable copies of titles, addresses, file names and hour text | Pruned past retention | Delete | `v2/storage/schema.ts:171,190` |
| `deletions` | Tombstones: the deleted range, app ID or site, and when. Never the deleted material | Kept, so nothing deleted comes back | Not removed | `v2/storage/schema.ts:97` |
| `deletion_work`, `deletion_fence`, `deletion_rows`, `deletion_agent` | Row IDs and spans a deletion still has to remove | Removed when the deletion finishes | Itself | `v2/storage/schema.ts:302,317,393,375` |
| `deleted_seqs` | Per capture run, the last sequence number "delete everything" refused | Kept | Not removed | `v2/storage/schema.ts:408` |
| `pauses` | When recording was paused and until when | Kept | Not removed | `v2/storage/schema.ts:227` |
| `settings` | Retention and other recording preferences | Kept | Changed in Settings | `v2/storage/schema.ts:111` |
| `usage_ledger` | Per AI call: time, kind (hour or answer), provider, model, tokens, cost and a reference to the hour or Ask read it was for. No prompt or answer text | Kept | Not removed | `v2/storage/schema.ts:118` |
| `ai_sends` | Per send to AI, as it goes out: time, kind (hour, answer or a follow-up's rewrite), provider, whether it is still out, was answered or failed, and a reference to the hour or Ask read it was for. No prompt or answer text | Kept | Not removed | `v2/storage/schema.ts:442` |
| `plan_cache` | The plan last confirmed by the billing service. Unused while there is no billing service | Kept | Not removed | `v2/storage/schema.ts:137` |
| `assistant_reads`, `assistant_read_items` | Each read by a connected assistant or by Ask: its name, tool, time span and search words or question, and the hours, apps and sites it read | Pruned past retention | Delete covering what was read | `v2/storage/schema.ts:152,255` |
| `assistant_requests` | Changes an assistant asked for, including proposed correction text, and how each ended | Settled requests older than a day are removed when the next request is filed | Itself | `v2/storage/assistantRequests.ts:10,42` |
| `change_log` | Announcements of changes for other processes: IDs, ranges and keys. Never titles or addresses | Pruned in the background | Itself | `v2/storage/changes.ts:25` |
| `migrations` | Names of applied schema changes | Kept | Not removed | `v2/storage/migrations.ts:15` |
| `agent_sessions`, `agent_turns`, `agent_events` | Claude Code and Codex sessions: project folder, branch, turn times, when the agent waited and why (a question, a usage limit and when it resets), and keyed fingerprints of submitted messages. Never what was said | Pruned past retention | Delete | `v2/capture/agents/store.ts:71,85,103` |
| `agent_sources`, `agent_hosts`, `agent_health` | Which session logs were read and how far, where each session ran (WSL included), and reader health | `agent_sources` read state is cleared and `agent_hosts` trimmed past retention; `agent_health` is kept | Delete, except `agent_health` | `v2/capture/agents/store.ts:118,270,135` |
| `agent_deleted_sessions`, `agent_deleted_spans`, `agent_deleted_records` | Tombstones for deleted agent sessions, so they aren't read in again | Kept | Not removed | `v2/capture/agents/store.ts:164,194,243` |

SQLite also keeps its own tables beside these: `search_data`, `search_idx`, `search_docsize` and `search_config` hold the FTS5 index's copy of the searchable text and follow `search`, and `sqlite_sequence` holds only ID counters.

### Other files

| Item | What it holds | Encryption at rest | Retention and deletion | Code |
|---|---|---|---|---|
| `daylens-v2.sqlite-wal`, `-shm` | The write-ahead log, with recent changes, and its shared-memory index | None | The log is checkpointed into the database | `v2/capture/store.ts:306` |
| `sync.sqlite` (work only) | Device ID, assigned clients and projects, time zone, block IDs, dates, times, types, revisions, content hashes and pending uploads | None | Confirmation clears the pending payload. Deletion clears the content hash and queues a deletion marker. Block IDs, times and revisions remain locally, including after sign-out | `v2/app/main/syncQueue.ts` |
| `work-session` (work only) | Verified session credentials and server addresses | Encrypted with Electron’s `safeStorage` | Removed on sign-out | `v2/app/main/workAccount.ts`, `v2/app/main/workEmail.ts` |
| `anthropic-key` | The user's own Anthropic API key | Encrypted with Electron's `safeStorage`: Keychain on macOS, user-scoped DPAPI on Windows | Removed when the user removes the key | `v2/app/main/ipc/ai.ts:16`, `v2/retrieval/apiKey.ts:1-3` |
| `agent-fingerprint.key` | 32 random bytes used to fingerprint agent messages | None. Owner-only on macOS and Linux; inherits the folder's access on Windows | Kept for the install | `v2/capture/agents/store.ts:15-37` |
| `agent-backfill.sqlite` | A staging copy of agent metadata during the first read | None | Removed after the run | `v2/capture/agents/store.ts:14,41-45` |
| `capture-writer.lock`, `changes.signal` | A lock so only one writer runs, and a counter that tells readers to look for changes. No record data | None | Kept | `v2/capture/store.ts:80`, `v2/storage/changes.ts:20` |
| Browser history copies (macOS only) | A copy of a browser's history database while it is read | None; in an owner-only private temporary folder | Deleted after each read; leftovers deleted at the next start | `v2/capture/history.ts:174-176` |
| Browser pairing secrets | One secret per paired browser | Keychain on macOS; Windows Credential Manager (`CRED_PERSIST_LOCAL_MACHINE`) | Removed when the pairing is removed. Uninstalling the Windows package does not remove them | `v2/capture/secrets.ts:1-2`, `v2/native/windows/Daylens.Capture.Windows/SecretTool.cs:13,47` |
| Browser extension storage | In each paired browser: the pairing secret, a random profile ID and the pause state | The browser's own extension storage | Removed with the extension | `v2/browser/extension/src/background.ts:302-305,369-373` |
| `shell.json` | Appearance, onboarding state and the chosen AI provider, not the key or subscription credentials. Separate per member in Enterprise | None | Kept until changed | `v2/app/main/prefs.ts`, `v2/app/main/paths.ts` |
| `Daylens V2 Shell` folder (personal) | Electron's own data (Chromium cache) and `shell.json` preferences. No record data | None | Kept | `v2/app/main/main.ts`, `v2/app/main/paths.ts` |
| Logs | Lines on stderr: mostly fixed codes, plus error messages from the MCP server and the updater. No log files are written | n/a | n/a | `v2/app/main/main.ts:33` |
| Ask conversation | The current conversation | n/a: memory only | Answers are returned, never stored | `v2/retrieval/ask.ts:5` |

Daylens has no embedding store.

### What leaves the computer today

| Flow | What is sent | To | When | Code |
|---|---|---|---|---|
| Hour writing | One hour's packet: window and page titles, addresses, apps and times, agent projects, gaps, the previous hour's text, open threads and corrections | Anthropic through Claude Code, OpenAI through Codex, or Anthropic's API on the user's own key | Each finished hour with activity that isn't written or corrected yet, while AI is on | `v2/engine/hourWriter.ts`, `v2/capture/service.ts` |
| Ask | The question and the excerpts it needs; for a follow-up, also the earlier questions and answers, to rewrite it | Same | When Ask is used with AI on | `v2/app/reader/ask.ts`, `v2/retrieval/ask.ts` |
| Key check | A minimal request that proves the key works | Anthropic's API | When the user saves or tests a key | `v2/app/main/ipc/ai.ts` |
| Connected assistants | Whatever an assistant reads through the MCP server; the assistant decides where it goes next | That assistant's own AI service | When the assistant reads, with or without an AI key | `v2/mcp/server.ts` |
| Personal macOS updates | Release feed requests and downloads of available updates | GitHub releases for `spcsorg/daylens` | Packaged personal builds signed with Developer ID check about 10 seconds after launch and every four hours after that | `v2/app/main/main.ts`, `v2/app/main/updates.ts`, `v2/app/package/build.ts` |
| Work sign-in | Work email and one-time code to Clerk, session credentials to Clerk and a session token to the organisation’s server | Clerk and the organisation’s Daylens server | At work sign-in and when checking the session | `v2/app/main/workEmail.ts` |
| Work sync | Organisation and member IDs, session token, device details, [work blocks and deletion markers](#work-account-sync) | The organisation’s Daylens server | While signed in, at startup, on wake, after changes and every 15 minutes, with retries after failures | `v2/app/main/workSync.ts`, `v2/app/main/workEmail.ts` |
| Enterprise analytics | Product milestone, source, temporary random ID and time. Ask usage events include token counts and cost from the ledger. | PostHog | Only when [enabled at build time](operations/windows-enterprise.md#enterprise-analytics) for the desktop or web deployment | `v2/app/shared/productEvents.ts`, `v2/web/lib/serverEvents.ts` |
| Enterprise error reports | Fixed failure category, severity, random event ID and time, plus desktop version and process exit reason when available. No exception text, stacks or memory dumps. | Sentry | Only when [configured separately](operations/windows-enterprise.md#enterprise-error-reports) for the desktop or web deployment. A sudden shutdown can prevent delivery. | `v2/app/shared/crashReports.ts`, `v2/app/main/main.ts`, `v2/web/instrumentation-client.ts`, `v2/web/instrumentation.ts`, `v2/web/lib/serverFailures.ts` |
| Odoo push | From the organisation’s Daylens server, not the computer: each approved line's date, hours, description, Odoo project and employee, plus the project codes and work emails used to find them, and the Odoo login and API key the owner saved | The firm’s own Odoo | When an admin sends a week from Approvals, and when an owner saves the connection | `v2/web/lib/data/odoo.ts` |
| Summary rewrites (off by default) | From the organisation's Daylens server, not the computer: one person's summary facts for a day or week, each as a placeholder with its text. Their first name (or "you" in their own My week), the date or week, time worked and billable, the names of their top clients and projects with the time on each, how many other clients and projects and their time, time without a project, outside core hours and idle or away, leave types and days, the week's timesheet status sentence and the change from the week before. For an admin's weekly digest on Overview: the firm or the admin's team names, the week, hours worked and billable and how many people, the top clients and notable client changes with their hours, the first names (full names where someone else in scope shares one) and hours of people whose hours changed notably, whose timesheet is overdue or who were on leave with its type and days, and time without a project. For a client summary: the client's name, the dates, tracked and billable hours, the names of its top projects with their tracked and approved hours, the first names (full names where someone else in scope shares one) and hours of the people who worked on it, the hours on approved and not yet approved timesheets, and up to three descriptions per project that people wrote on approved timesheet lines, quoted and cut to 120 characters. My week fills a new line's description with the label of the first block behind it, so these are often block labels word for word, which can carry a window or page title. For a team-scoped admin's digest or client summary, their team names. Apart from those descriptions, never blocks, labels, window or page titles, apps, sites, surnames (except to tell apart people in scope who share a first name) or emails | The provider the deployment configures (Anthropic's API), on the deployment's own key | Only when the deployment sets `DAYLENS_SUMMARY_PROVIDER` and `DAYLENS_SUMMARY_API_KEY`, when an admin opens a person's day or week, Overview's week or a client summary, or a person opens My week, and those facts weren't rewritten since the server started. Rewrites are kept in the server's memory only and never stored | `v2/web/lib/data/summaries.ts`, `v2/web/lib/data/digest.ts`, `v2/web/lib/data/client-summary.ts`, `v2/web/lib/summary-provider.ts` |
| Website waitlist | An email address, platform and signup source, from the marketing site, not the app | Resend | When someone joins the waitlist | `apps/site/app/api/waitlist/route.ts:4,72-80` |

Nothing else leaves the computer.
