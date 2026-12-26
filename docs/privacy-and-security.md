# Privacy and security

Your personal record stays on your computer, and you decide what Daylens sees. [Work accounts](#work-account-sync) also share work blocks with your organisation. Daylens never records what you type, and it records the screen or audio only if the user turns that on.

## In the beta

This document describes the finished product. Where a promise isn't built yet, it says **Not built yet** beside it. The [data inventory](#data-inventory) describes what the code on `main` actually stores and sends. The beta also differs in these ways:

- **Not signed on Windows.** On macOS the app is signed with a Developer ID, notarized by Apple and updates itself from GitHub releases. The [Windows installer](operations/windows-installer.md) isn't signed, so Windows warns before it opens; it updates itself, checking each download against the SHA-512 in the release. The Store package builds and passes certification in CI, but it hasn't been submitted to the Store or tested on a Windows 11 client ([Windows Store package](operations/windows-store.md)).
- **Crash reports and usage in personal Daylens.** One switch, Share crash reports and usage, is in setup and in Settings › Recording & privacy. It starts on, and nothing is sent until the person has seen it and gone on. Someone who already had Daylens sees it the first time they open it after updating. What it sends is [below](#crash-reports-and-usage-in-personal-daylens).
- **No Daylens AI and no billing.** Settings › AI offers Claude, ChatGPT, Anthropic API key or No AI. For subscriptions the installed command handles sign-in and credentials. No AI keeps Ask local and hours as facts, even with a key saved. See [configuration limits](engine.md#using-a-subscription).
- **The record isn't encrypted by Daylens.** On macOS it's a database in the user's Library folder, in a folder only the user's account can open; Daylens makes it owner-only and tightens it on every start. Other accounts on the computer can't open it; any program running as the user can. With FileVault on, macOS encrypts it at rest. On Windows the folder isn't tightened (`v2/capture/store.ts:296`): it keeps the access the user profile gives it, so the user, local administrators and any program running as the user can read it, and only BitLocker encrypts it at rest.
- **No commits, calendar, screenshots or audio in the record.** None of these are recorded yet, and the hour writer receives none of them. The Agents screen reads each agent session's own commits from its folder when it opens and keeps none of them.
- **Browser history is read on macOS and Windows.** Daylens Enterprise on Windows doesn't read it: its pages come only from the Daylens browser extension. Linux reads no browser history and has no extension connection yet.
- **No Terms and Privacy page yet.**

## What Daylens records

- The app in front and its window titles. Under Wayland on Linux, only if the user turns on See the app in front: a GNOME Shell extension or KWin script then sends the window's app, title and process to Daylens's helper on the user's session bus, and the helper takes it only from GNOME Shell or KWin. The check is by process name, so a program running as the user could pose as them, as it could read Daylens's record. The add-on sends to whichever program holds the name `app.daylens.Capture1` on the bus: a program running as the user that takes it before Daylens's helper does keeps it, and receives the windows and titles, for as long as it runs, and the helper then sees no window (it writes `compositor_name_failed` to its log). On macOS, also the path of the file a window shows, when the app reports one (`AXDocument`), so the window can reopen that file. It is kept only with a title, never for a private or browser window, and never sent to an AI or an assistant.
- The page in normal browser windows: its title and its address, with tracking codes, tokens and most other parameters removed. Pages from browser history are read from the start of the day Daylens is installed. History is read from Chrome, Edge, Arc, Dia and Firefox on macOS and from Chrome, Edge and Firefox on Windows (`v2/capture/history.ts:1`), except by Daylens Enterprise on Windows.
- When the computer is idle, locked or asleep.
- The user's own commits in git repositories under the usual code folders in the home folder: message and time. Commits made by coding agents are marked as theirs. **Not built yet:** no reader finds them, and the hour writer passes no commit source (`v2/engine/hourWriter.ts:119`). The Agents screen reads the commits each agent session made, from its own folder, only to show them and put them in its pickup note: subject and time, links removed, never stored or sent anywhere.
- With permission: calendar events. **Not built yet**, for the same reason.
- With session reading enabled, Daylens records when Claude Code and Codex sessions ran, their project folders and branches, and when messages were submitted. The original conversations stay in the agents’ own logs. The desktop app starts capture with session reading enabled.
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
| A Chat question, the conversation before it and what is looked up to answer it, by the AI or by Daylens just before asking when the question, or an earlier one in the chat, names a day, coding agents or a last time: hours, apps, page titles and addresses (from browser history too, for an hour Daylens didn’t record in), file and window titles, session projects and branches, and the person’s corrections. When Chat looks up a conversation, matching excerpts or pages of prompts and replies also go to the chosen AI. The hour writer’s own text and the local commit list stay out. | Anthropic or OpenAI, through the person’s own Claude Code or Codex | When the person sends a question with that AI picked beside it | Choose **No AI**, and Chat sends nothing. |
| What an assistant reads | That assistant's own AI service | When a connected assistant reads days | Disconnect it. Every read is logged in Settings. |
| [Work blocks and device information](#work-account-sync) | Your organisation’s Daylens server | While signed in to a work account | Sign out of the work account. |
| Account, plan, usage and payments. **Not built yet:** there is no billing service ([Billing](billing.md)). | The Daylens billing service | When the user has an account or plan | Never includes activity, prompts or answers |
| [Crash reports and milestones](#crash-reports-and-usage-in-personal-daylens) from personal Daylens | Sentry and PostHog | While Share crash reports and usage is on | Turn it off in Settings › Recording & privacy. |
| Enterprise product milestones and Ask token counts and cost from the usage ledger | PostHog | Off unless enabled in the [deployment](operations/windows-enterprise.md#enterprise-analytics) | Remove the project settings and rebuild the affected apps. |
| Enterprise failure category, event ID, timestamp, desktop version and known exit reason | Sentry | Off unless [configured separately](operations/windows-enterprise.md#enterprise-error-reports) | Remove the public DSN and replace the builds. |

- Error reporting excludes exception messages, stacks, work content, requests, headers, account details and memory dumps. There is no session replay. The receiving service sees the network connection’s IP address. Each report gives 0.0.0.0 as its address, so Sentry can’t work out a city from the connection.
- Enterprise analytics use temporary random IDs. Events omit names, accounts, organisation and client IDs, work records, prompts, answers, URLs and errors. Daylens requests no person profiles or location enrichment. It sends no cookies or referrer and records no sessions. As with any direct network request, the receiving service can see the connection’s IP address.

- Ask checks the record before sending a follow-up. A correction removes earlier answers from the conversation sent to the provider and keeps the questions. A deletion, retention change or replaced record excludes the entire earlier conversation. If any of these changes happen while Ask is answering, it stops before sending another request or retry. Only the record and the person’s corrections count as evidence. Settings › Assistants logs each request with the original question. Daylens never saves earlier answers or the rewrite in the log.
- **Session conversations.** Chat alone can search and read messages in interactive Claude Code and Codex sessions. It reads the local logs only on request from the AI answering a question. It skips tools, command output, file attachments, model reasoning and replayed turns. It checks the raw log bytes locally for possible matches, then masks common keys, tokens and passwords before confirming a match or returning text. Paths, commit ids, branch names and other long strings stay readable. Masking can miss secrets, including unlabelled tokens without a recognised prefix. Pauses, exclusions, deleted time and retention still apply. Starting capture with session reading off blocks these lookups even if older session records remain. Deleting time in Daylens leaves the agents’ own files alone.
- **Chat** gives the AI the seven reads available to connected assistants, two session lookups and a tool to draw a page. The AI says what a page shows and writes its words; Daylens counts and draws it, so a page can hold no code and asks nothing of the network. A page is kept as what was asked for, not as numbers, and is drawn from the record each time. **Open in browser** puts it in the person’s temporary folder, removed when Daylens quits or next starts, or when anything is deleted from the record; a page they save is theirs. The AI can’t run a command, choose a file path to read, reach another server or ask Daylens to change anything. Every lookup is logged in Settings › Assistants as “Chat with Claude Code” or “Chat with Codex”. While Chat is open, or once one is chosen on the first screen, the picked AI is started ahead of the question, with nothing sent until there is one, and closed after five unused minutes or when Daylens quits. A question about what shipped shows the commits made in the coding agents’ folders under the answer. Daylens reads them from the folders each time, stores none and tells the AI only that it shows them. If an hour is corrected, or anything is deleted or retention changes, while it answers, the answer stops and none of it is kept. An earlier answer that looked at an hour corrected since isn’t sent again; its question is.
- **Chats stay on this computer until the person deletes them.** Deleting a chat removes it at once, and one still being answered is never saved. Each answer is tied to what it looked up. Deleting history deletes every question and answer that drew on it and every later one in the same chat that built on those. With a retention period, an answer goes once all the time one of its lookups covered has passed it. Neither command keeps a copy: both run with their own history off. Anthropic and OpenAI keep what they are sent under the person’s account with them.
- **Reporting an answer sends nothing by itself.** Report opens an email to us in the person’s own email app, with only a subject. Neither the question nor the answer is in it, and nothing goes until they press send there.
- With Daylens AI (**not built yet**), the billing service issues a short-lived token for one request, and the app calls the model provider directly. The billing service never receives the hour's content.
- What an assistant reads can be kept by that assistant's AI service, and Daylens cannot recall it afterwards. The [privacy policy](https://christian-tonny.dev/daylens/privacy) states this, and Settings › Assistants says so above the apps to connect.
- Screenshots and audio themselves never leave the computer.
- Nothing else from the record leaves the computer.

### Work account sync

The Enterprise app keeps a separate record and upload queue for each organisation and member. It sends your organisation a random device ID, operating system, app version and work blocks. Each block includes an ID, revision, start and end times, activity type and label. It can include the app name, client and project IDs, a confidence score, and whether Daylens matched the client or project or you set it in an hour edit. That last field says only who set it, nothing about what you typed or what was on screen.

If you edit an hour’s title or summary, only the fields you change go with its work blocks. Older edits that saved both fields without recording which changed stay local. Without an edited title, the app uses a general label such as “Meeting”. Work sync leaves captured window and page titles, addresses, browsing history, file paths, screenshots, audio and unedited AI text on the computer. The separate AI requests above have their own rules.

The queue keeps each pending change until the server confirms its revision. Deleting work or shortening retention updates the organisation’s copy only after a successful sync. For a removed block, the app sends its ID, revision, times and type with a deletion flag. The server clears the times and content, recalculates daily totals and keeps a deletion marker so an old upload cannot restore it. Signing out stops uploads and leaves the local queue in place.

### Crash reports and usage in personal Daylens

| Sent to | What | When |
|---|---|---|
| Sentry | Which part failed: the window, the recorder, the reader, another process, an update or an AI connection. A reason from a fixed list, such as ran out of memory, download or signed out | At most once a minute for each kind |
| PostHog | Installed, setup finished, first day recorded, first chat answered | Once each |
| PostHog | Active today | Once on each day Daylens records |
| PostHog | Updated, with the version before | Once for each update |
| PostHog | Crashed, update failed | With the matching Sentry report |

- Each one also carries the time, the app version and the system (macOS, Windows or Linux). Nothing else is in it: no titles, apps, sites, questions, answers, files, accounts or error text.
- **There is no ID for the person or the computer.** Every event gets a new random one, because PostHog requires the field. Daylens remembers on the computer which milestones it has counted, so counting events counts people.
- Someone who already had Daylens when the choice arrived isn't counted as an install.
- Milestones reached offline wait on the computer and go later. Turning the switch off clears them. Crash reports that can't be sent are dropped. Being offline isn't reported as a failure.
- Runs from source, test builds and CI send nothing. A release build sends crash reports only if it was made with `DAYLENS_SENTRY_DSN`, and usage only if it was made with `DAYLENS_POSTHOG_KEY` and `DAYLENS_POSTHOG_HOST`; `checkRelease.ts` says what it sends. Milestones reached in a build that counts no usage are never sent.
- Personal Daylens and Enterprise report to separate projects, and testing has its own.
- If the main process is killed or the computer loses power, no report can leave.

## Controls

- Pause for an hour, until tomorrow, or until resumed.
- Exclusions by app or site, applied before storage, with sensible defaults on (password managers, banking).
- Retention: how long history is kept.
- Delete the last ten minutes, an hour, a day, a range, or everything. Deletion reaches observations, hours, the search index, chats that drew on the material, and day notes (day notes aren't built yet). Tombstones stop deleted material from being imported again.
- Disconnect any assistant.
- Settings shows what was sent to AI and when, and every read by each assistant. Settings › AI (Account in Enterprise) lists the last 50 sends to AI, newest first: each hour sent for its summary, each Ask question, and each follow-up's rewrite (the follow-up and the chat so far, sent before the follow-up is answered), with where it went (Claude, ChatGPT or the Anthropic API) and when. Each send is listed as it goes out, and a retry is a send of its own. A send still out says "Sending". One that got no usable answer says "Failed: no answer came back": a timeout, a dropped connection, a Claude Code or Codex run that ends early or stops at a usage limit, a refusal or a cut-off answer, or an attempt that was retried. A send still out when Daylens quits, crashes or is stopped is marked failed when Daylens starts again: an hour when recording starts, an Ask question when Ask's reader starts. An attempt that provably never left the computer isn't listed: one made with no network connection, or one whose Claude Code or Codex could not be started. The list is read from its own record of sends (`ai_sends`, read in `v2/app/reader/settings.ts`), kept apart from the usage ledger so a send never counts toward usage or cost. Sends made before this record existed are listed, as answered, from the usage ledger, so a failed send from before then isn't listed. The list keeps what left the computer after the hour or question is deleted, showing only "A question in Ask Daylens" once the question itself is gone. Settings › Assistants shows assistant reads and requests.
- Answer what an assistant asks to change: delete, resume, record an app again, correct an hour, or change retention. Nothing happens without a yes.

## Security requirements

- **Captured text is untrusted.** Page titles, document names and agent logs can contain instructions. The writer has no tools and no authority. Chat’s AI can only read, and the links under its answers come from the record, never from its words. What the writer returns is validated in code, and all text is rendered as plain text.
- **No feedback loops.** Daylens's written text is never used as evidence for later writing.
- **Secrets** (API keys, account tokens) are stored in the platform's secure storage and never written to logs or the database.
- **Claude Code account email.** When used for Ask, Chat or a finished hour, Claude Code adds the signed-in account's email address to the model's context. It goes only to Anthropic.
- **Codex instructions.** Daylens checks that the thread has no instruction sources before sending a record. It blocks the user's global instructions and configuration on macOS and refuses the route if those files exist on Windows or Linux.
- **Signing.** Releases are signed on every platform with a stable identity: Developer ID with notarization on macOS, signed packages on Linux. No Linux release exists yet. On Windows, the Microsoft Store signs its package and installs its updates. Any Windows build distributed outside the Store is meant to be Authenticode-signed (installer, app and helper, timestamped and verified after packaging), with updates that refuse to install when the publisher cannot be verified. Nothing outside the Store is signed yet: the personal [Windows installer](operations/windows-installer.md) updates itself unsigned for the beta, and the Enterprise pilot installer updates by hand ([Windows Enterprise pilot](operations/windows-enterprise.md#signing)).
- **Updates** are signed and verified before install. The unsigned Windows installer's updates are checked only against the release's SHA-512, so they are as safe as the GitHub account that publishes them.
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
- Daylens stores no session transcript, session search phrase or returned excerpt as a lookup. It saves the Chat question, answer and citations. The answer can quote or summarise the conversation.
- A deleted chat, and a chat that drew on deleted history, is gone from the file on disk.

## Enterprise security review

A review of the Enterprise server and dashboard (`v2/web`) and the desktop app's work sign-in and sync, against the security row of the [Enterprise SRS](enterprise-srs.md#5-non-functional-requirements), on `main` at `28cbfac` in December 2026. It covers the code. It does not cover a live deployment: the host's settings, the Clerk instance, the database server and the packaged Windows app are listed under [What only the owner can check](#what-only-the-owner-can-check).

How it was done: every file under `v2/web/lib`, `v2/web/app`, `v2/web/scripts` and `v2/web/drizzle` was read, with `v2/app/main/workEmail.ts`, `workAccount.ts`, `workSync.ts`, `localDashboard.ts` and the shared telemetry modules. The web suite (330 tests) and the `v2` suite (1,089 tests, 25 of them skipped) passed on `main`. A second firm was added beside the invented one and every dashboard read and write was tried against it. The dev server was probed signed out and as an employee, an approver and a team admin. The whole history of `main` was scanned for secrets, and `npm audit` ran on both packages. Each finding is labelled **valid** (a break shown by a failing test or a repro that was run), **plausible** (a weakness that was reasoned or observed with no harm shown, or a choice made by design) or **nit**. A second reviewer then checked each fix. What it found wrong in a fix was corrected in that fix, and what it found beyond one is in the list.

### What held

| Requirement | What the code does | Proof |
|---|---|---|
| Each firm's data stays apart in every query | Every read and write goes through `v2/web/lib/data`, filters by the signed-in member's firm, and runs as `daylens_app` under row-level security, which checks the firm and scope again. Composite foreign keys stop a row pointing across firms. Sync writes on the server's own connection, bound to the firm and member of the verified session. | `tests/two-firms.test.ts` (added with this review, #166): 18 reads and 27 writes with another firm's IDs as an owner, and the 18 reads and the 17 writes a team admin's role reaches, return nothing of it and change nothing in it. `tests/desktop-sync.test.ts` and `tests/work-email.test.ts` cover sync and sign-in across two firms. |
| A role check on every endpoint and server action | The eight server action files, the two export routes and every page resolve the session and then call the data module, which checks the role: employees reach only My week, approvers only the sheets of people named to them, team admins only their teams, and only owners change policy, roles, status and Odoo. Postgres policies repeat each rule. | Signed out, every page redirects to sign-in and every route answers 401. As an employee and as an approver, every admin page redirects or refuses and every export answers 403. As a team admin, a person outside the teams is refused. `tests/scope.test.ts`, `postgres.test.ts`, `named-approvals.test.ts`, `audit-log.test.ts`. |
| Sign-in and sessions, web and desktop | Each request checks the Clerk session is active, the token's issuer and authorised party (`daylens://app` for the desktop, the site's own origin for the web), the verified primary email and the Clerk user ID against one active member. A matching email alone never links an account. Impersonated sessions are refused. A deactivated member loses access on the next request. The desktop keeps its Clerk credential encrypted with the OS keychain and refuses to save it without one. The sample sign-in needs `DAYLENS_DEV_SIGN_IN=1`, no Clerk keys and a non-production build. | `tests/work-email.test.ts` (14 cases), `tests/web-sign-in.test.ts`, `v2/tests/app/workEmail.test.ts`, `v2/tests/retrieval/apiKey.test.ts`. |
| Sync ingest | The body is checked field by field and anything extra is refused, so a title, address or path can't be stored even if a desktop sent one. A device belongs to the first member that used it; another member's upload with that device ID is refused. Client and project IDs are checked against the member's own current assignments. A deleted block is replaced by an empty marker. | `tests/desktop-sync.test.ts` (13 cases). Probed again here: a second member reusing a device ID, in either letter case, gets 400. |
| Odoo key | Sealed with AES-256-GCM under `ODOO_KEY_SECRET`, bound to the firm and the Odoo address. The app's database role can't read the column. The key goes only to the address the owner typed, redirects are refused, and no page, export or audit row carries it. | `tests/odoo-key.test.ts`, `odoo.test.ts`, `odoo-key-rotate.test.ts`. |
| Reports and Ask Daylens in Reports | Reports answers come from fixed patterns over the same scoped query as the screen. No model is involved, so captured text can't steer them, and the logged answer is worked out again on the server. | `tests/reports.test.ts`, `ask-log.test.ts`. |
| Summaries with AI rewrites on | The provider gets placeholders and must answer in placeholders. Anything outside them is checked word by word, and a rewrite that fails the check is dropped for the facts text. The cache is keyed by the person, the week and the facts themselves. | `tests/summaries.test.ts` |
| Ask Daylens on the desktop | Reads only the signed-in member's own record, kept in a folder named by a hash of the firm and member IDs. Captured titles are passed as data with an instruction never to follow them, and answers are validated against the record. | `v2/tests/retrieval/ask.test.ts`, `v2/tests/engine/hourWriter.test.ts`. |
| PostHog and Sentry | Both are off unless configured. Only names from a fixed list of events and failure categories can be sent, with a random ID and a time. No message, stack, URL, ID, name or work text is ever passed to either module. | `tests/product-events.test.ts`, `crash-reports.test.ts`, `v2/tests/app/productEvents.test.ts`. |
| Secrets in the repository | None. A scan of the history of `main` (346 commits) found four matches, all fixtures or public values (a test key, an example publishable key, the extension's public key, a test token). Workflows pin actions by hash, run with read-only contents and never run on `pull_request_target`. | `gitleaks git --log-opts=origin/main`. A scan of every branch in the clone found the same four. |

### Findings

| # | Severity | Label | Finding | Status |
|---|---|---|---|---|
| 1 | Medium | Valid | `npm run db:seed` emptied every firm in the database before writing the invented one. Its only guard was `NODE_ENV=production`, which isn't set where operators run the other `db:` scripts, so one wrong script name against a live `DATABASE_URL` deleted everything. | Fixed (#163): it stops if the database holds any firm other than the invented one. |
| 2 | Medium | Valid | `db:backup` and `db:restore` passed the database password to `pg_dump` and `pg_restore` on the command line. It showed in the process list, and a failed run printed it. | Fixed (#164): the password goes in the environment, whether the address carries it before the host or as a parameter, and anything that isn't a `postgres://` address is refused unread. |
| 3 | Low | Valid | No response said who may frame the dashboard, so another site could show it in a hidden frame and steer clicks. Today's browsers don't send the session cookie to such a frame, which is why this is low. | Fixed (#165): `frame-ancestors 'none'` and `X-Frame-Options: DENY` on every response. |
| 4 | Low | Plausible | Sync accepts a block at any time from 1970 to 9999 and up to 31 days long (tried: blocks dated 1971 and 2090 were stored and counted). A member's desktop can store work dated outside the firm's retention window (until the next `db:prune`) or in the future, and one batch of 100 blocks spread over many years took 1.2 seconds on the sample firm, more with a longer history. Only a signed-in member can do it, to their own record. Refusing such blocks would stop today's desktop syncing, because it treats a refusal as access denied. | Open. Suggested: accept and drop blocks outside the retention window or more than a day ahead, and cap a block at a day. |
| 5 | Low | Plausible | The sync endpoint and the server actions have no size or rate limit of their own. A signed-in member can send a very large body or many requests. | Open. Suggested: a body limit and a rate limit at the host's proxy. |
| 6 | Low | Plausible | An owner can set the Odoo address to any HTTPS host, or to `http://localhost` even on a hosted server, and the server will call it and show the status or error text. That lets a firm's owner make the server call addresses only the server can reach. | Open. Suggested: allow loopback only for the local Windows dashboard. |
| 7 | Low | Plausible | Staff choose their own AI service in the desktop app's Account tab (Claude, ChatGPT, an API key or none). With one chosen, window and page titles from work go to that personal account for hour summaries and Ask. A firm has no setting to turn this off for everyone. | Open. A product decision: add a firm policy, or tell the firm in the pilot terms. |
| 8 | Low | Plausible | Reads and exports aren't in the audit log, only changes. An admin who exports every table leaves no record. | Open. FR-11 asks for actions; accept, or log exports. |
| 9 | Low | Plausible | Data leaves only by retention or by deleting the whole firm. One person can't be erased or exported on request: members are deactivated, never deleted, and the audit log and leave are kept for as long as the firm is. | Open. Accept for the pilot, or add a per-person script. |
| 10 | Low | Plausible | Retention deletes nothing until the operator schedules `db:prune`, and nothing reports whether it ran. | Open. See the owner's list. |
| 11 | Low | Plausible | Every dashboard request makes two calls to Clerk. If Clerk is down or rate-limits the server, everyone is locked out until it recovers. It fails closed, never open. | Open. Accept for the pilot. |
| 12 | Low | Plausible | The local Windows dashboard accepts only Clerk development keys. A development instance has Clerk's test mode, with fixed-code test addresses. Nobody can use that to become a member, because access needs a provisioned Clerk user ID and matching email, but a pilot with real staff belongs on a production instance. | Open. See the owner's list. |
| 13 | Low | Plausible | The pilot installer is unsigned, and the hosted build's artifact can be downloaded by anyone who can read this repository for a day. | Open. Already recorded in [Windows Enterprise pilot](operations/windows-enterprise.md). Send staff the file directly with its SHA-256. |
| 14 | Low | Plausible | An admin can approve their own timesheet when it is in their scope, and a team admin can change the firm's whole client and project list and send their teams' approved weeks to Odoo with the owner's key. | By design, recorded in [System design](system-design.md#enterprise-admin-dashboard-and-org-database). Listed so it is accepted knowingly. |
| 15 | Low | Plausible | `db:seed` checks for another firm and then replaces the tables as two steps, so a firm created between them would still be removed. Both are manual operator scripts. | Open. Accept, or run both in one transaction. |
| 16 | Low | Plausible | The two-firm test looks for the other firm's names and IDs in what comes back, not its numbers, so a leak of totals alone would pass it. Both actors get zero-filled reports today. It also doesn't try sending to Odoo, a report page or an invite with the other firm's IDs; other tests cover sync and invites across firms. | Open. Suggested: also assert the totals are zero and add the three calls. |
| 17 | Nit | Nit | Responses carry `X-Powered-By: Next.js` and no `Strict-Transport-Security` or `X-Content-Type-Options`. | Open. The host may add the last two. |
| 18 | Nit | Nit | The summary component logs a raw error to the server log when a summary fails to load. A database error there can carry IDs and dates, never names or work text. | Open. |
| 19 | Nit | Nit | Backups are plain `pg_dump` files with default file permissions. They hold every firm's data (Odoo keys stay sealed). | Open. Keep them on an encrypted disk with owner-only access. |
| 20 | Nit | Nit | Lists an admin sends (client aliases, project keywords, the sheets in a bulk approve) have no length cap. | Open. Admins only. |
| 21 | Nit | Nit | `npm audit` in `v2` reports a moderate regular-expression advisory in `semver` under `electron-updater`. It parses versions from Daylens's own release feed, and Enterprise builds update by hand. `v2/web` reports nothing. | Open. |
| 22 | Nit | Nit | `v2/web/nohup.out` is an empty file committed by mistake. | Open. |
| 23 | Nit | Nit | If adding a person fails after their Clerk user was created, the Clerk user stays. It has no membership, so it opens nothing, and the next attempt reuses it. | Open. |
| 24 | Nit | Nit | `db:seed` recognises the invented firm by its domain alone, so a real firm whose only domain was `kestrelvale.example` would be replaced. | Open. The domain can't be registered. |
| 25 | Nit | Nit | The database password in `pg_dump`'s environment can still be read by the same operating-system user and by root. | Open. A password file would be the stricter choice. |
| 26 | Nit | Nit | A password parameter whose name is itself percent-encoded (`?%70assword=`) still reaches `pg_dump` on the command line. Nobody writes an address that way. | Open. |

### What only the owner can check

These decide whether the code's guarantees hold in the pilot, and none can be read from the repository.

1. **Clerk instance.** In the Clerk dashboard for the instance whose keys are on the server: sign-up mode is Restricted, email code is the only sign-in method, `daylens://app` is the only extra allowed origin with the Native API on, and the session lifetime is one the firm accepts. Use a production instance for a hosted pilot.
2. **Server settings.** On the host: `DAYLENS_DEV_SIGN_IN` is unset, `DAYLENS_WEB_URL` is the HTTPS origin, `CLERK_SECRET_KEY`, `ODOO_KEY_SECRET` and `DATABASE_URL` are stored as secrets, and `ODOO_KEY_SECRET` is also kept somewhere other than the database backups.
3. **Database.** The connection uses TLS (`sslmode=require` or stricter in `DATABASE_URL`) or a private network, the host encrypts the disk, and the database isn't reachable from the internet without a password.
4. **Retention and backups.** `db:prune -- --apply` is scheduled daily, `db:backup` is scheduled, and a restore has been tried once.
5. **Telemetry.** Do the [PostHog](operations/windows-enterprise.md#enterprise-analytics) and [Sentry](operations/windows-enterprise.md#enterprise-error-reports) checks with invented data, with IP storage off in Sentry.
6. **Accept or schedule** findings 4 to 26 in writing, here or in the release notes, so the [release checklist](build-plan.md#release-checklist) item can be ticked.

## Terms and Privacy page

A plain-language page reachable from onboarding and Settings that states the above: what is recorded, what never is, what can leave the computer, and how to control it.

The privacy policy is published at [christian-tonny.dev/daylens/privacy](https://christian-tonny.dev/daylens/privacy) (`apps/site/app/(launch)/privacy/page.tsx`). Onboarding's "Choose an AI" step and Settings › Recording & privacy link to it and open it in the browser. **Not built yet:** the Terms page, and an Enterprise policy that covers work sync; the published policy describes the personal app only, so Enterprise Settings doesn't link to it.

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
| `site_icons` | The icon of each site in the record, copied from the icon database a browser on this computer keeps. Never fetched | Goes with the last page of its site | Delete | `v2/capture/siteIcons.ts` |
| `deletions` | Tombstones: the deleted range, app ID or site, and when. Never the deleted material | Kept, so nothing deleted comes back | Not removed | `v2/storage/schema.ts:97` |
| `deletion_work`, `deletion_fence`, `deletion_rows`, `deletion_agent` | Row IDs and spans a deletion still has to remove | Removed when the deletion finishes | Itself | `v2/storage/schema.ts:302,317,393,375` |
| `deleted_seqs` | Per capture run, the last sequence number "delete everything" refused | Kept | Not removed | `v2/storage/schema.ts:408` |
| `pauses` | When recording was paused and until when | Kept | Not removed | `v2/storage/schema.ts:227` |
| `settings` | Retention and other recording preferences | Kept | Changed in Settings | `v2/storage/schema.ts:111` |
| `usage_ledger` | Per AI call: time, kind (hour or answer), provider, model, tokens, cost and a reference to the hour, Ask read or Chat question it was for. No prompt or answer text | Kept | Not removed | `v2/storage/schema.ts:118` |
| `ai_sends` | Per send to AI, as it goes out: time, kind (hour, answer or a follow-up's rewrite), provider, whether it is still out, was answered or failed, and a reference to the hour, Ask read or Chat question it was for. No prompt or answer text | Kept | Not removed | `v2/storage/schema.ts:442` |
| `plan_cache` | The plan last confirmed by the billing service. Unused while there is no billing service | Kept | Not removed | `v2/storage/schema.ts:137` |
| `assistant_reads`, `assistant_read_items` | Each read by a connected assistant, Ask or Chat: its name, tool, time span and search words or question, and the hours, apps and sites it read | Pruned past retention | Delete covering what was read | `v2/storage/schema.ts:152,255` |
| `chats`, `chat_exchanges`, `chat_reads` | Each Chat conversation: every question and answer, when, with which AI and model, the pages, files, hours, apps, sites and agent sessions an answer cites, and which logged reads it rests on | Pruned past retention, with the reads they rest on | Deleting the chat; Delete covering when a question was asked or what its answer read | `v2/storage/schema.ts` |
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
| Browser history copies (macOS and Windows) | A copy of a browser's history or icon database while it is read | None; in the user's own temporary folder, owner-only on macOS | Deleted after each read; leftovers deleted at the next start | `v2/capture/history.ts:190-192` |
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
| Chat | The question, earlier conversation and selected records, including session excerpts or messages when needed | The AI picked for that question through Claude Code or Codex | When the user asks with AI on | `v2/retrieval/chat.ts`, `v2/retrieval/sessionWords.ts` |
| Key check | A minimal request that proves the key works | Anthropic's API | When the user saves or tests a key | `v2/app/main/ipc/ai.ts` |
| Connected assistants | Whatever an assistant reads through the MCP server; the assistant decides where it goes next | That assistant's own AI service | When the assistant reads, with or without an AI key | `v2/mcp/server.ts` |
| Personal macOS and Windows updates | Release feed requests and downloads of available updates | GitHub releases for `spcsorg/daylens` | On macOS, packaged personal builds signed with Developer ID; on Windows, personal Daylens from the installer. They check about 10 seconds after launch and every four hours after that | `v2/app/main/main.ts`, `v2/app/main/updates.ts`, `v2/app/package/build.ts` |
| Work sign-in | Work email and one-time code to Clerk, session credentials to Clerk and a session token to the organisation’s server | Clerk and the organisation’s Daylens server | At work sign-in and when checking the session | `v2/app/main/workEmail.ts` |
| Work sync | Organisation and member IDs, session token, device details, [work blocks and deletion markers](#work-account-sync) | The organisation’s Daylens server | While signed in, at startup, on wake, after changes and every 15 minutes, with retries after failures | `v2/app/main/workSync.ts`, `v2/app/main/workEmail.ts` |
| Personal crash reports and usage | [A fixed name, the time, the app version and the system](#crash-reports-and-usage-in-personal-daylens). No ID | Sentry and PostHog | Only from a release build made with the two projects, only while the person has it on | `v2/app/main/usage.ts`, `v2/app/main/main.ts`, `v2/app/shared/crashReports.ts`, `v2/app/shared/productEvents.ts` |
| Enterprise analytics | Product milestone, source, temporary random ID and time. Ask usage events include token counts and cost from the ledger. | PostHog | Only when [enabled at build time](operations/windows-enterprise.md#enterprise-analytics) for the desktop or web deployment | `v2/app/shared/productEvents.ts`, `v2/web/lib/serverEvents.ts` |
| Enterprise error reports | Fixed failure category, severity, random event ID and time, plus desktop version and process exit reason when available. No exception text, stacks or memory dumps. | Sentry | Only when [configured separately](operations/windows-enterprise.md#enterprise-error-reports) for the desktop or web deployment. A sudden shutdown can prevent delivery. | `v2/app/shared/crashReports.ts`, `v2/app/main/main.ts`, `v2/web/instrumentation-client.ts`, `v2/web/instrumentation.ts`, `v2/web/lib/serverFailures.ts` |
| Odoo push | From the organisation’s Daylens server, not the computer: each approved line's date, hours, description, Odoo project and employee, plus the project codes and work emails used to find them, and the Odoo login and API key the owner saved | The firm’s own Odoo | When an admin sends a week from Approvals, and when an owner saves the connection | `v2/web/lib/data/odoo.ts` |
| Summary rewrites (off by default) | From the organisation's Daylens server, not the computer: a person's own summary facts for a week in My week, each as a placeholder with its text. "You", the week, time worked and billable, the names of their top clients and projects with the time on each, how many other clients and projects and their time, time without a project, outside core hours and idle or away, leave types and days, the week's timesheet status sentence and the change from the week before. Never blocks, labels, window or page titles, apps, sites, people's names or emails | The provider the deployment configures (Anthropic's API), on the deployment's own key | Only when the deployment sets `DAYLENS_SUMMARY_PROVIDER` and `DAYLENS_SUMMARY_API_KEY`, when a person opens My week, and those facts weren't rewritten since the server started. Rewrites are kept in the server's memory only and never stored | `v2/web/lib/data/summaries.ts`, `v2/web/lib/summary-provider.ts` |
| Website waitlist | An email address, platform and signup source, from the marketing site, not the app | Resend | When someone joins the waitlist | `apps/site/app/api/waitlist/route.ts:4,72-80` |

Nothing else leaves the computer.
