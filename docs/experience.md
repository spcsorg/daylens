# Experience

Daylens is a calendar of what you did. This document describes every screen and behavior in V2. The design file is the visual reference; when the two disagree, this document records the decision and the design is updated.

## Platform differences

Windows, macOS and Linux share one design. These are the only differences, each forced by the operating system:

| Area | Windows | macOS | Linux |
|---|---|---|---|
| Window controls | Right side; native Windows caption buttons drawn in Daylens colors, so Snap layouts work | Left side, traffic lights | Follows the desktop |
| Background menu | System tray icon | Menu bar icon | Tray where the desktop supports it |
| Shortcut modifier | Ctrl | Cmd | Ctrl |
| Permissions in onboarding | None needed for window titles | One step: Accessibility, plus browser access | Depends on the desktop; see [System design](system-design.md#linux) |
| Sign-in options | Google, email | Apple, Google, email | Google, email |
| Install and updates | Download from the website, updates in the app; or the Microsoft Store | Download from the website; updates in the app | A nightly `.deb` built in CI and not published yet, installed with apt; no updates in the app yet |
| Browser extension | Each browser is paired once, with one confirmation | Connects without a prompt | Connects without a prompt |

Everything else is identical: layout, type, color, motion, copy, features, and performance budgets. Copy never names a platform-specific mechanism ("Keychain", "Full Disk Access") on a shared screen; where a platform needs its own step, that step is drawn separately for that platform.

## How Daylens talks

Everything Daylens writes for someone, from Ask answers to hour titles and notes, sounds like a person who saw their day telling them what they got done. It describes the work, not the windows.

- **Group by the work, never by clock hour.** Nobody works in one-hour blocks, so an answer never walks through the day as "From 9 to 10 AM… from 10 to 11 AM…". Times appear only where they help ("just after lunch", "at 4:10").
- **Say what the work was.** Window titles and file names appear only when one is the answer or the thing to open, never as the summary itself.
- **Lead with the answer.** A question with one answer gets that answer first, then a short supporting line and a link to the moment.
- **Be consistent.** The same question about the same record gets the same answer. How long something took is Daylens’s own count of the time on the thing itself, the one Apps shows, whichever AI answers. Related work, such as a call about it, is mentioned only when asked for.
- **Say only what was seen.** Daylens knows what was open, not what happened in it: "You had the memo open in Gmail on Thursday", never "You sent Dana the memo". Something was sent or finished only when a title, an agent's session or an hour's written summary says so, such as a window titled "Sent: October invoice".
- **Be honest and plain.** When the record can't answer, say so in one sentence and say what it does show.

Examples, on an invented day:

| Question | Daylens says |
|---|---|
| What did I get done this morning? | You worked on the spring pricing memo and the Q2 budget numbers. The design sync ran long, so the pricing page fixes moved to after lunch. |
| When did I last open the pricing memo? | Yesterday at 4:10 PM, right after the design sync. [Open that moment] |
| How long did the pricing memo take? | You spent 1 hour 29 minutes on it yesterday. |
| What did I work on yesterday afternoon? | Mostly invoices and the pricing page. The October invoices had gone out by 1:45, and you spent the rest of the afternoon on the pricing page fixes from the design sync. |
| Did I reply to the supplier about the new prices? | I can't tell from your record whether a reply went out. I can see you had their email open twice yesterday and added "reply to supplier" to your reminders. |

A written hour on the same day reads: **Spring pricing memo and Q2 numbers.** "You worked on the spring pricing memo, then checked the Q2 budget numbers behind it." Not "Google Docs · Sheets", and not "From 9:00 to 9:40 you had "Spring pricing memo" open in Google Docs."

Answers that fail these rules don't ship. Ask has an evaluation that checks them: `node tools/eval/ask.ts` in `v2/` asks questions about the invented seed day, each twice, and prints each answer with a pass or fail per rule; it exits non-zero on any failure. Written hours have one too: `node tools/eval/hours.ts` writes the seed day's hours and grades each title, summary and detail against the same rules.

## Navigation

**Enterprise desktop.** One 38px titlebar runs across the window, as in Claude and Codex desktop: the sidebar toggle by the window controls, the day or week controls beside it, and two quiet icons at the right end, Search (Cmd/Ctrl+K) and Ask Daylens (Cmd/Ctrl+J). Each icon's tooltip names its shortcut. The sidebar opens Today and Week; its edge drags it between 200 and 320 wide (dragging well under that collapses it to icons, a double-click puts it back to 232), and Ask Daylens opens as a panel at the right that drags between 320 and 560 wide. Both widths and the collapsed state are kept between launches. On a window narrower than 1200 Ask floats over the screen, which dims behind it. The titlebar and sidebar share one chrome tone and the screen sits on a lighter sheet with a rounded corner where they meet; in Dark the same three steps are drawn in the brand's navy. The profile menu opens Profile, Personalization, Settings and Help; Profile goes to Account, which also shows which AI Daylens uses (the same choice as Settings › AI), what goes to AI and, at the end, Sent to AI. Personalization goes straight to Appearance in General. General also shows the language, startup options, the first day of the week (Monday by default, or Sunday) and how long to keep data on this computer. Shortening the history asks first if it would delete anything now. Recording holds pause and exclusions. Opening Search closes Settings, so the two never stack.

**Personal desktop.** One 44px title bar runs across the window in the sidebar's tone: the sidebar toggle at the sidebar's far edge, then the open screen's controls (‹ Today › and Day, Week or Month, and the calendar; in Chat, Chats or Agents, and New chat) and Search at the right end. The sidebar has four places: Today, Apps, Chat, and Settings at the bottom. Chat carries a count of the agent sessions that have stopped until you do something, and a dot on its icon when an answer landed while you were on another screen, until you open Chat. The toggle slides the sidebar from 232 wide to a 56-wide strip of icons, where the count becomes a dot, and the choice is kept between launches; with reduced motion it switches at once. The screen sits on a sheet with a rounded corner where they meet. Search also opens from anywhere with Cmd+K on macOS and Ctrl+K on Windows and Linux, as in Raycast, Linear and Arc. (Ctrl+K stays free on a Mac, where it deletes to the end of a line in a text field.) "Search…" with its shortcut is in the Mac menu bar's Edit menu and in the tray or menu bar menu too.

There is no permanent "Recording" indicator. Recording status appears in the app only when Daylens is paused or something is broken. Pausing lives in the tray or menu bar menu and in Settings.

## Today

Today is home. Enterprise's Today and week still read by the hour, for its timesheets; everything here about sessions is the personal app.

- **A session.** Work is listed the way it happened, in sessions with their own start and end ("8:30 AM – 11:15 AM · 2h 45m"), never by clock hour. A session ends when nothing was in front for 15 minutes (30 before more of the same project), or when the work turned to another project for 15 minutes or more. A few minutes on something else stay inside it, and so does up to half an hour on no project when the same work goes on after it. A moment under two minutes on its own isn't listed once it has passed.
- **The day.** Its date, its total, and a line of the whole day with a bar per session, from 8 AM to 6 PM and further when there was work outside that. Under it, one card per session, first to last, in the colour of the work it was mostly for: its title, its time, a line or two on it, what it was for, and the icons of the apps and sites involved. The session going on now says Now.
- **What it was for.** A project, found from the folder an editor or agent session was in, or a kind of work: documents, meetings, design, email and messages, AI chats, web. Each keeps one colour through the day and the week. A folder of worktrees (`larkspur-worktrees`) whose repository is gone counts as the busiest project its name starts (`larkspur-web`), never a second one. A browser is only where the pages were, so its name and icon never stand for a card. When none of its pages is known the card is titled by the kind of work and shows a globe.
- **A session, open.** The card grows out of its row to the middle of the window in under a third of a second while the page behind it dims. It shows the summary, how the time split between the work, and each window and page under the work it was for, with its time. Each one opens the page, file or window it names. A page known from browser history is listed once by its title and site, however many addresses showed it. Two or more pages of one site are one row with the site's name, its total and how many pages; clicking it opens them in place, each with its time. Browser time whose page nothing names, and pages past the twelfth row, come last as "Other pages", so a browser's rows add up to its time. Pages history says were opened during that time are listed above it with when they were opened and no length, because which one was in front, or whether a private window was, isn't recorded. That row opens nothing. A file or window opens the file it showed, in the app that showed it, when that app reported one and the file is still there; otherwise its app opens and a toast says why. Escape, ✕ or the page behind it closes the session back into its row, which keeps the focus. With reduced motion it only fades.
- **Its words.** AI writes by the hour, and a session starts and ends where the work did, so it takes only the words that hold for its own time. An hour's words count when at least nine tenths of what was recorded in the hour, every prompt to a coding agent and every page listed from browser history fall inside the session. Its title comes from the hour it filled most and its summary from up to two. A sentence is otherwise kept whole or left out: out goes any that names a time outside the session, says how long something took (the card already counts it), says the person was away, or says nothing was recorded. With nothing left it has no summary, and its title is the page or window it was mostly spent in. This is done as the session is read, so days already written follow it with no new AI call. A well-known site goes by its name ("Gmail", not mail.google.com), and "in the browser" is left out. The person's own words are shown as they wrote them, before any other.
- **Editing.** Edit, in the open session, changes its title and note, and both are then the person's. They replace the old ones everywhere: Today, Search, Chat, assistants and day files. Undo is offered for a few seconds after saving, and stays in the open session.
  The editor has a short title and an optional note; leaving the note blank clears the old summary. Undo restores the two fields from that edit together and leaves later assistant corrections alone.
  Chat keeps the questions already asked, but replaces their old answers with an invitation to ask again after a correction. An answer still arriving cannot replace that notice. Trying again reads the corrected record.
- **Ask about this.** Takes the session's time to Chat as a question ready to finish or send.
- **Removing a source.** Removes every record of that page or file for that day and rewrites the words from what is left. Optionally, never record that site again.
- **Nothing recorded.** Time with nothing in front is left empty: no rows, blocks or labels for it. An agent working while nobody was there isn't a session. The week, the month, Search, Chat and assistants leave the same time out.
- **Browser time Daylens could not read.** Unknown browser time may be private browsing, so Daylens never presses for it. Spans under 15 minutes are simply shown as browser time. For a longer span that nothing else explains, the open session offers "What were you doing in Chrome from 2:00 to 2:20?" with a one-tap "Leave it" that never asks about that span again. Nothing is shown as a notification or on the closed session. An answer works like a correction. The same place offers the browser extension.
- **Day one.** No empty states and no "come back tomorrow". Earlier today is filled in automatically from browser history and anything else already allowed.
- **From browser history.** Pages opened while Daylens wasn't running are a session of their own, with an hour's words when they hold for it and most of the pages were opened in that hour, and otherwise named by what most of them were: one page, "Three YouTube videos", a site by the name people use ("Gmail"), or the two sites opened most. History has visits, not time, so it shows when it started and ended but no length, its pages show none, and the card, its bar and its block in the week are outlined, not filled.
- **Other days.** Previous and next buttons and a calendar picker. Days with records are marked.
- **Day, week, month.** One control at the top switches Today between the day, its week and its month.

## Week and month

The week and the month are the same calendar, stepped back.

- **Week.** Seven days side by side, hours running down. Each session is a block as tall as it was long, in the colour of its work, with its title and, where there's room, its length. The time each piece of work took across the week is above the calendar in the same colours, and the week's total beside its title. Clicking a block opens its session over the week. Time with nothing recorded is left empty.
- **Month.** Each recorded day is a folder: its date and recorded time on the front (the date alone when only browser history knows the day), and its three longest pieces of work as cards inside, with the titles and colours Today and the week give them, so a day can be looked into without opening it, as the macOS Dock fans a stack. The folder has the colour of what most of the day went to, grey when that has none, and the time each piece of work took across the month is at the top in the same colours, as in the week. The month’s name scrolls away with its days. A pointer only passing over a folder moves nothing, so a fast sweep across the month stays still; resting on it for 120 ms lifts it, and about three quarters of a second, a click, or keyboard focus fans the cards out. Open, the cards stand one behind the other inside the folder's own cell, each showing its title and hour on one line above the one in front, as passes stack in Wallet, and never cover the weekday names or another day; a narrow cell shows as many of them as fit with the date still on the front. The card under the pointer or focus lifts, and clicking it opens that session. Clicking a folder already open opens its day. Moving away folds the cards back after a moment, and Escape folds them at once while the folder has keyboard focus. Days with nothing recorded are only their date.
- **Time by app.** Under the month's folders, a row of tiles, each as wide as its app's or site's share of the month; those too small for a tile of their own share the last one, "+3". A browser is where pages were, not something done, so its time goes to its sites, by name: YouTube, never the browser or youtube.com. Google Docs, Sheets, Slides and Forms share one address but are each their own, here and wherever time is counted. A site and an app with one name, like Claude, are one. Browser time no site is known for is "Other pages", so everything adds up to the month. Each has the colour of what it was mostly for. Below the tiles are a bar for each day, stacked in the colours of its work, and a list of the ten used most. Pointing at one picks out its share of every day, and pointing at a day shows its time. Choosing one opens it in place: each bar fades but for its share of the day, and the list becomes the ten pages or windows the time went on most. Choosing it again, its ✕ or Escape goes back. Clicking a day's bar opens that day. The section keeps its height throughout, in a narrow window the list sits under the bars, and a month with nothing recorded leaves the section out. The system's own processes, like the login window, a password sheet or the Start menu, are never an app.
- **Facts first.** A session AI has not written about yet is titled by the page or window it was mostly spent in, as on Today. A week or month never waits on AI.
- **Time per piece of work.** The week shows how long each piece of work took, labeled, so it can be compared with how long it felt. Enterprise's week gathers its written hours by title, longest first, each with a bar; grouping by client and project follows once the desktop reads the firm's assignments.

## Search

Search finds anything you saw, across every day.

- **A floating layer.** It opens over whatever screen is showing, under a darker scrim that softens the page, as a solid panel with a deep shadow so it is plainly above everything. The field is focused and results sit right under it. Escape or a click outside closes it and puts focus back where it was.
- **How long.** The name of an app or site, or "time in" one, gets its time at once from the record, with no AI: the total, each day, and 7 days, 30 days or All time, drawn with the same blocks as a page in Chat. Its bars take the colour of its icon, or one of the project colours when that has none, over the rest of the day in light grey. Pointing at a bar shows its day and time, and a click opens that day; Tab reaches the bars, and Left and Right move between them. Thirty days is where it starts, or all time when those have none. "today", "yesterday", "last week", "last month" and "in October" narrow it. Part of a name is enough ("odoo" finds a company's odoo.com), and so is a letter left out of a longer name ("yutube") or two swapped, or any one wrong letter after "time in". Of names that fit as well, the one with the most time wins. The rest of the name shows faintly in the field with a small tab key after it, and Tab takes it, as in Spotlight. Enter opens the site or app. Under it are the pages, files or windows that took the most time, each opening directly. A browser lists its sites instead, and choosing one shows that site's time.
- **Asking.** With Chat, every search ends in Ask, and a question ("what did I send Dana last week?") puts it first unless the record already answers it. Nothing goes to an AI until it is chosen. The answer comes in the same panel with its sources and takes follow-ups, and Open in Chat carries on there, where the conversation is kept. With no AI chosen yet, it goes to Chat to choose one.
- **Before you type.** Recent: the last three pages and windows before your most recent break (half an hour or more with nothing in front, looking back a week), never the one in front now or a window that says only its app's name, each opening directly, the way Raycast and Linear show recents.
- **Keyboard.** Up and down move the selection, which scrolls into view; Enter opens it. Escape closes. Nothing on screen explains the keys.
- **Typing.** Results update as you type. While the next ones load, the last ones stay in place and dim, and can't be opened, so the panel never blanks or jumps.
- **Motion.** The panel rises in; one highlight slides between rows; rows arrive in a quick cascade; closing fades out.
- **Nothing found.** Says what was searched.
- Searches page titles and addresses, file names, window titles, and hour text.
- Results show the actual page, file or window first, with its icon and when you saw it, and open directly. A page shows its site's icon and name, not the browser's. The hour each result belongs to is shown under it.
- Works without AI.
- Pages, files and windows are listed together and hours apart. Each kind shows its five best matches, and Show more lists up to 25 of each.
- Example searches in the product are written the way people type them: lowercase, half-remembered, everyday. For example, "the google doc someone shared with me monday about the budget".

## Ask

Ask answers questions about any day from the same record.

- Closing Ask keeps the conversation. **New chat** clears the conversation and draft, ignores pending replies and starts the next question without earlier messages. The activity record and read log stay intact.
- An answer cites the hours and sources it used, and each one opens.
- Under the words, one card shows what the answer is about, built by code from the record, never drawn by the model. A summary or a question about time with two or more pieces of work gets the work of the time asked: one timeline of when each piece was on screen (a share bar when it spans days), with each piece's minutes beside it, three colours and grey for the rest; one piece gets it only when the question is how long. Other answers get the one page, file or window they are about: the first their first sentence cites, the newest for "when did I last", never what "before" or "after" in the question starts from. Every part opens the hour or the thing it came from, and the chips under the answer leave out what the card already opens. A copy button copies the answer's words.
- While Ask Daylens answers, a small window shows its progress. Dots gather as it works out the question, a line scans the window as it reads the record, and lines appear as each sentence arrives. A [field of dots and a soft glow](design/ask-motion.md) sit under the current step. As soon as a checked sentence arrives, it appears above a smaller version of the window. The window disappears when the answer is complete. Screen readers announce each step as it begins.
- The chips under an answer come in with it: each rises into place as the sentence that first cites it arrives, in the order they are cited. When the card arrives above them, the chips glide down to make room, and any the card now opens leave. With reduced motion they fade in.
- On the web, Reports answers from the numbers already on screen. The answer appears immediately and the window in the header draws its lines once.
- "This morning" is until noon, "this afternoon" until 6 PM, "this evening" after; Ask reads only that part of the day.
- Ask receives today's and tomorrow's local calendar dates and weekdays, including across clock changes and year ends. Answers must use those dates instead of treating any weekday in a title as tomorrow. A question about work before or after a particular task gets the adjacent piece of work. One about the time before or after a meal, a break or a clock time ("What was I doing after lunch?") is a summary of that time, so it gets the work timeline. Time totals combine separate stretches only when the record links them to the same project or item, not just the same app or kind of task. Stretches join only when their titles share a word for the same project or item; ones that share none stay apart even when one may be part of the other or they sit side by side. A title that names nothing of its own (a bare "Planning.xlsx") joins nothing, and a shared person's or company's name is no link: a client's invoice and the client's website are two pieces of work.
- **Follow-ups.** With AI on, Ask sends the chosen provider the new question and the full current conversation in a separate request. It includes each earlier question that led to an answer or search results, when it was asked and the full answer text if available. Search results themselves stay out of this request. After a question about the pricing memo, “When did I start that?” becomes “When did I start the pricing memo?” Ask uses the rewritten question to find the relevant record. Only the record and the person’s corrections count as evidence for the answer.
- A follow-up keeps any day or part of the day it names. It inherits missing details from the work it refers to. “And in the morning?” after a question about yesterday means yesterday morning. Each earlier “today” means the day that question was asked. Trying again keeps the original time and conversation.
- After a correction, Ask keeps earlier questions and leaves out answers from before the correction. After a deletion, a retention change or a replaced record, it sends none of the earlier conversation. If the record changes in one of these ways while Ask is answering, it stops before the next request or retry and asks the person to try again.
- The rewrite and answer count as one question’s usage. The read log keeps the original question and omits the rewrite. With AI off, Ask searches locally for each question on its own. A failed rewrite shows the same error as a failed answer. When the provider cannot answer, Ask explains the failure and keeps matching local results visible with Try again, or the hours of the time asked when no words match.
- Asking for a timesheet or a report ("my hours on the bank project this week") drafts it from the recorded hours, with time per piece of work and the hours it came from, ready to copy.
- Example questions lead with finding things and picking up work, then summaries and time.
- With no AI, or at the free limit, Ask still searches and shows matching results. A question about a time whose words match nothing ("What did I do this morning?", "What happened yesterday?") shows every hour of that time instead, as Today shows them: by its written title, else its first page for an hour known only from browser history, else its apps, and nothing past the retention period.
- The usage counter appears only when the user is close to their limit.

## Chat

Chat is a front end for the Claude Code or Codex already on the computer, with the person’s own sign-in. Daylens gives it the record to look things up in and nothing else.

- The first time, the person chooses an AI. Nothing goes to one they didn’t pick. The AI, model and effort sit beside the question, listed as each command offers them to that account now, so Daylens never names a model of its own. The lightest effort is the default, since the lookups do the work. Switching mid-conversation carries the conversation over.
- Each lookup shows as it happens, then folds into how long it took once the words start, or away when that was under 3 seconds. Words already on screen never move. The last question can be stopped, which keeps what was written, and asked again in its place, with another model if they like. Escape stops it from anywhere in Chat, and Cmd+N or Ctrl+N starts a new chat. A question sent while an answer is written waits under it and goes out when it lands; if the answer is stopped it comes back to the box. What is typed and not sent stays with its own chat until Daylens quits.
- Words appear one after another as they come, also when the AI sends them all at once, and the sources land after the last. An answer leads with one line, then short points with their sources, each a small raised badge numbered in order. The sources are never left cut off at the composer: if they’d show in part, the answer moves up until they show whole. A source opens the page, file, hour or agent session itself, and one for a total opens the time it counts: that app or site over the same days. A source’s date has its month unless it is this week. A citation to anything that wasn’t looked up is dropped. More than four sources show as three with the rest behind a button, and commits as six.
- **Pages.** Asked for a page, a chart, a report or to see something, Chat makes one: the AI picks its title, what it shows, the order and the kind of chart (bars, a pie, columns, a line, a week of hours) to fit the question, and writes the words. Daylens fills in every number and draws it in its own style, in light and dark. A browser’s time is shown under the sites it went to; beside a list of sites, the apps are listed on their own. How time splits is Daylens’s own kinds of work, in the colours they have on Today, so asking twice, or asking another AI, gives the same first line; the AI groups things its own way only when someone asks for that. Asking again changes it: “only December”, “make it a pie”, “leave out YouTube”. When none of its charts can show what someone wants, such as a wall calendar of the month, the AI designs that part itself in plain HTML and CSS: no scripts, nothing loaded from or sent to the web, nothing drawn outside its own place, only Daylens’s colours, and Daylens still fills in every number, leaving days still to come blank. When even that can’t, Chat makes the closest page and says in a line what is different. It sits in the answer, a long one opening where it is, with **Open in browser** and **Save** as one HTML file that works offline.
- **Report** sits beside Copy and Retry under an answer. It opens an email to us in the person’s own email app, with only a subject. They write it, add the answer if they choose, and send it themselves. Daylens shows the address too, with Copy, every time: some computers have no email app and don’t say so.
- A coding agent an answer names that needs the person gets a card with where it stands now and one click back into it. A question about what shipped lists the commits.
- When an AI is at its limit, signed out, not installed or can’t be kept apart from its own settings, Chat says which and offers the way out: sign in, install, retry or the other AI. The question stays. With No AI chosen, nothing is sent.
- Conversations are listed by day under their first real question, past any greeting, and can be deleted. Correcting an hour marks the answers that looked at it.
- **Agents** is a view inside Chat: the person’s coding agents, the ones that need them first, each with its pickup note, its commits and a button that reopens it in a terminal, in its own folder.
- Answers follow [How Daylens talks](#how-daylens-talks).

## Apps

- Day and week views.
- The system's own windows (password prompts, notifications, the lock screen, the Dock) are not apps: no list or total here, on Today, in Ask or in an hour's summary counts them.
- The day's or week's total sits at the right of its date.
- Each app shows its total time, the hours it appeared in, and the pages, documents or windows used in it, each page with its site's own icon. Each opens, and a search field narrows them when there is more than one. A browser whose pages Daylens couldn't time lists the ones in its history, with when each was opened.
- A breakdown bar is used only if each segment is labeled. Each app in the list shows its share of the recorded time as a thin bar under its name and time.
- An app's detail sits on its own card. On a day it shows a strip of the day's hours, labeled, with the ones the app was used in filled, darker for half an hour or more; on a week, the app's time on each day as labeled bars. The list and the card scroll on their own.
- The week's bars are labeled with each day's time; today's bar is ink, the others grey. Clicking a day's bar opens that day.
- Removing an app's records for a day is one action in the app's detail view, not a menu on every row. It is a trash icon with a tooltip naming exactly what it removes ("Remove Notes from 28 October"), and it confirms first.

## Agents

- Today's Claude Code and Codex sessions a person ran, and any from the last day still unfinished, so last night's stuck session is there in the morning, grouped by where each stands, the ones that need you first: stopped at a usage limit, stalled, waiting on you, working, finished. Within a group the most recent comes first. Sessions a script or another agent ran aren't listed; a subagent's work keeps its session working.
- Each session shows its project's name (the repository's, also in a worktree or a folder inside it; a scratch folder belongs to no project) and branch, the agent and the app it started in, and one line on where it is: "Limit resets at 6:40 PM" (or "Stopped at 3:20 PM" when the log doesn't say when), "Nothing since 4:45 PM", "Waiting since 5:22 PM", "Last active at 5:29 PM", "Finished at 11:50 AM". Rows move on with time alone, even while the computer sits idle: a working session turns stalled 20 minutes after its last activity, a limit's line changes once it resets, and a finished session leaves at midnight.
- Under that line, the commits the session made in its folder while it ran, newest first, each with its time and, when an agent or a bot made it, "by an agent". Three show, then how many more. They fill in after the rows are on screen. A session whose commits can't be read says why: Git isn't installed, its folder can't be found, or they couldn't be read.
- **Copy pickup note** copies a few lines another agent can resume the session from: the agent, session, folder, branch, where it stopped and when, the commits it made, and the command that resumes it in that folder. The button pulses and its icon turns into a check; a copy that fails says so.
- Chat can read and cite session messages on demand. Daylens keeps the answer, which can quote them. How each state is read is in [system design](system-design.md#ai-agent-sessions).

## Settings

- **General:** start and end of the day, notification times, launch at login (in the Windows Store package, a button to Windows Settings › Apps › Startup, which owns its startup task; on macOS, when System Settings › Login Items has Daylens switched off, "Off in System Settings" and a button straight to Login Items, as macOS only lets the person turn it back on), appearance.
- **Recording and privacy:** recording status and permissions, pause, how long history is kept, what is sent to AI and when, exclusions (apps and sites, with sensible defaults on), private windows (always skipped), apps whose window titles are kept (for apps with a built-in browser engine that Daylens does not already trust; adding one says in one line that its private windows could then be recorded), screen recording and audio recording (each off until turned on, asking for its permission when turned on), browsers (each supported browser found on the computer, whether its extension is connected, and one click to add it), usage analytics (on, with an off switch), delete history, and a link to the privacy policy.
- **Assistants:** what an assistant's own AI service can keep of what it reads, every MCP app found on the machine, connect and disconnect, a test, a log of what each one read and asked to change, and setup for any other MCP app.
- **AI:** one choice for hourly summaries, and in Enterprise for Ask too: Claude, ChatGPT, Anthropic API key or No AI. Claude uses your subscription through Claude Code and ChatGPT uses yours through Codex on this computer. Nothing is sent until you choose. No AI keeps Ask local and hours as facts, even with a key saved, and turns Chat off: an answer being written stops and nothing more is sent. Below the choice, Sent to AI lists every send: each hour summary, Ask question and follow-up's rewrite, with where it went and when. A retry is a send of its own. A send still out says "Sending", and one that got no answer says "Failed: no answer came back". In Enterprise the same choice and Sent to AI are in Account.
  - Each option says in one line what it needs, with the button that fixes it (Install Claude Code, Sign in, Add key). An option that can't be used yet can't be chosen. Sign in runs the command's own login and asks you to finish in the browser. You can cancel even after leaving Settings and coming back. Signing in again starts over. Daylens never sees the credentials, and signing in does not select a new provider.
  - A choice shows at once and is saved when the radios settle, so arrowing through them saves only the last. Leaving Settings before they settle still saves it. If it can't be saved, the choice goes back and says why. A saved key that can't be read says why instead of "No key saved."
  - A chosen subscription that stops working turns its line red and says nothing is sent until it's fixed. Daylens never switches to a paid key on its own. Settings checks again when the window comes back into focus.
  - Later: Daylens AI, usage this month split by naming hours and Ask, what each assistant read, token spend on your own key and things you told Daylens, each removable.
- **Plan:** current plan, usage, renewal or end date, payment method, cancel and resume.
- **Data:** save each day as a note in a folder you choose, let coding agents read those notes, and export everything. The tab appears when one of these ships; until then there is no Data tab, rather than a tab that says "later".

Each tab groups its settings into a few titled cards (Recording, Never record, Privacy, History), as System Settings and Linear do, rather than one long list. The selected tab's underline slides to it. Appearance is three small pictures of the window (Light, Dark, Match system); the chosen one has a ring.

Anything in Recording and privacy that deletes history or starts recording more asks first and names exactly what it does: taking the password managers out of Never record (its toast has Undo, and an "Add back" stays in their place), and shortening "Keep history for" when that deletes days. On a Mac, an app can be kept out before Daylens has ever seen it, chosen from Applications. Pause offers the same three choices as the tray (for an hour, until tomorrow, until you resume) and says what it did. Days are written as the app writes them ("30 October") and picked from its own calendar.

The Mac menu bar has Settings… (Cmd+,) in the app menu and Close (Cmd+W) under File, as every Mac app does. Builds people install have no Reload or developer tools in View.

## Assistant requests

When an assistant asks for a change that needs a yes, Daylens shows a card over whatever screen is open: "Claude Code asks: Delete everything recorded from 2:00 PM to 3:00 PM." with the main button (red, "Delete", for anything that deletes; "Allow" otherwise) and "Don't". One card at a time, oldest first. A notification says the same when the window is closed, and the menu bar menu shows "An assistant is asking you something…". Pausing and new exclusions need no card. After 10 minutes a request lapses and the card goes; answering a lapsed one says so.

## Browser extension

Offered after onboarding, from Settings and from an hour Daylens could not read, never as an onboarding step. One click per browser, with a one-line explanation: it lets Daylens see which page you were on, never in private windows. Installing Daylens registers it with every supported browser, so the extension connects the moment it's added. The one exception is the Microsoft Store build on Windows, which can't register it: there the extension shows Connect once, and Firefox also asks for one Allow in Daylens. Settings shows each browser's connection, and an extension that can't reach Daylens says so in its popup.

The extension's own popup shows whether it is connected to Daylens, a pause for that browser only, and a link that opens Daylens. Nothing else. On Windows, before the first connection, it shows one button to connect. The browser's toolbar hides the extension in private windows, so the popup has no private-window state.

## Tray and menu bar

The current hour's title, pause options (one hour, until tomorrow, until resumed), delete the last ten minutes, open Today, Search, and quit. The same menu on every platform.

## Notifications

A morning note to pick up where you left off and an evening note when the day is written up. Times follow the day's start and end and can be changed in Settings.

While paused, Daylens sends a reminder every two hours, even overnight. The clock starts when you pause and survives a restart. A one-hour pause ends before the first reminder. “Daylens is still paused” says “Paused for 2 hours. Nothing is being recorded.” The next says 4 hours, then 6, and so on. Click the notification to open Daylens. On macOS and Windows, **Resume** starts recording again and **Keep paused** leaves the next reminder on schedule. Linux opens Daylens, where you can resume from the sidebar.

## Onboarding

Onboarding is where Daylens wins or loses a user. It must feel effortless and polished.

- Eight moments or fewer.
- The first thing people see is Daylens doing something useful, such as a search that finds something real, not a form.
- Permissions are one step with one button, in the same centred column as the step after it. On macOS, the step opens System Settings with a small floating window to drag the Daylens icon into, and turns green on its own when access is granted. Once System Settings has been opened and access is still missing, one line says "Already on? Remove Daylens from the list, then add it again.": macOS can keep an old Daylens entry on while denying a build signed differently, so the recovery is to remove and re-add that entry. Browser access is part of the same step.
- Privacy is one calm line with a link to the Terms and Privacy page.
- Assistants on the machine are found automatically and connected with one button, plus setup for any other MCP app. The desktop app reads session times, project folders and branches by default. Settings shows when Chat reads agent conversations.
- AI is optional, on the last step: Claude Code and Codex, each ready to use, to sign in to or to install, looked for again when the window comes back. The one chosen answers in Chat. Open Today is always there and works with neither. Hour summaries send activity by themselves, so they are chosen only in Settings › AI, which also takes an Anthropic API key. Daylens AI joins later.
- In a Linux Wayland session, where Daylens can't see which app is in front, onboarding is one step that says so and opens Today, with no permission to ask for. On GNOME and KDE it points to the switch See the app in front in Settings › Recording & privacy, off by default, which adds a small GNOME extension or KWin script so Daylens can see the app in front and its window title; Today's notice has a Turn on button for it. On GNOME the extension loads after signing out and back in; until the helper hears from it, Today and Settings say Daylens is waiting for GNOME, and that signing out and back in loads it. The switch isn't offered on GNOME before 45, which can't load the extension. On other Wayland desktops the step points to an Xorg session where the desktop offers one. Today and Settings say the same.
- No pricing, no "what happens next" lists, no questions Daylens can answer by observing.

## Plans and payment screens

- Choose a plan, then pay by card or mobile money.
- Card payment goes through the payment provider's hosted checkout. Card numbers never pass through the Daylens interface.
- Prices show in the user's local currency.
- Every waiting, failed, expired, cancelled and successful state is drawn. A state is shown only after the payment provider confirms it. See [Billing](billing.md).

## Interface rules

- One main action per screen. Other actions sit next to the thing they change.
- No icon or menu repeated on every row when one place will do.
- Say where you are once.
- Don't repeat a fact already on screen.
- No lines explaining how the app or a control works. A setting is its name and its state. What leaves the computer is still said where a person decides it, in one short line.
- Errors say what happened and what to do next.
- Destructive actions confirm in one line.
- Corrections, edits and successes are quiet; red is reserved for destructive actions and real errors.
- Amber means now and progress: the current session, focus, the onboarding progress bar. Paused is a quiet grey, never amber.
- Each object icon has one solid piece (the clock's hands, the bin's lid, the sliders' knobs); action icons stay line. The sidebar shows the screen you're on with its filled icon.
- Buttons darken on hover, darken further and sink slightly when pressed, and show a spinner in place of the label while they work, at the same width. A disabled main button keeps its fill and dims its label, so it doesn't jump when it enables.
- The Return hint is printed only on onboarding's main button, where Return advances every step. Nowhere else prints a shortcut.
- Floating layers (Search, dialogs) sit on a scrim that dims and slightly blurs the page; menus and popovers get a shadow with a hairline ring instead of a border. The button that opens a menu or the calendar closes it too, and a day picked in the calendar opens as a day, whichever view was showing.
- A title that doesn't fit fades out over its last few letters instead of ending in "…". Text that fits is never faded. A block in the week wraps its title over as many lines as it has room for, and only then ends in "…". A session's summary does the same over two lines.
- When something succeeds, its button pulses (a small swell and a ring that fades) instead of swapping its label for "Copied" or "Saved". A Copy button also turns its icon into a check for a moment (a crossfade with a little scale and blur, the check drawing itself as it comes in), and screen readers hear "Copied".
- A toast with Undo rises from the row it changed (the session just edited, the password managers row) and settles at the bottom of the window in 250ms, with no overshoot. Only its entrance moves. With reduced motion it fades in where it settles.
- Saving an Anthropic key folds it into four dots where it was typed: the dots between the first two and last two blur out from the centre, the last two slide in, and the line under the field closes, all within 400ms, before what the key was for goes ahead. With reduced motion the four dots replace the key at once. The saved key always shows as those four dots.
- An app this computer has no icon for (it isn't installed here, or the record came from another computer) is drawn as its initial on a tile, never an empty square. Daylens always draws its own icon.
- A site is drawn with its own icon, copied from the browsers on this computer and saved with the record; Daylens never asks the internet for one. Part of a site with no icon of its own takes the site's, and a site with none gets its initial. When the last page of a site is deleted or passes retention, its icon goes too. Linux and Enterprise on Windows read no browser files, so sites there show initials.
- Enterprise's day and week axes read in 12-hour time ("9 AM", "12 PM"), like the rest of Daylens.
- A month's day folders move on damped springs: the cards fan and fold in about 500 ms with a slight overshoot, a lifted card peaks at 276 ms, and the front of the folder leans toward the pointer and sinks into the pocket as it opens. Only transforms and opacity move: nothing is laid out, blurred or repainted while the pointer crosses the month. Reversing midway starts from where everything is on screen. With reduced motion the folder opens and closes at once, with no dwell past the pointer settling, and the cards' words still fade.
- Opening one in the month's Time by app outlines its tile in 120ms, grows each day's bar to the app's share in 240ms and crossfades the list in 160ms. Nothing else moves. With reduced motion it switches at once.
- In Enterprise's sign-in code boxes, each digit rises into its box out of a blur. While the code is checked, the digits dim in a wave from the left. A wrong code turns red and shakes, then after a moment clears from the right, box by box, leaving the message under it. With reduced motion the digits fade in, dim together while checking, and a wrong code clears all at once.
- With reduced motion on, movement goes (slides, scales) and fades and colour changes stay. Spinners keep turning. Ask shows the current step with a still window and text, and skips the Reports animation.
