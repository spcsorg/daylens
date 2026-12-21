# Daylens for work: privacy policy

**Draft for the owner's approval, not published.** Written from what the code does today ([Privacy and security](../privacy-and-security.md) is the source). The same text is the page at christian-tonny.dev/daylens/work-privacy once approved. This is not legal advice; have it reviewed before publishing.

Last updated: 21 December 2026

## Who this covers

This policy is for people whose employer or firm uses Daylens for work (Daylens Enterprise): the people who install the desktop app and sign in with a work email, and the owners, admins and approvers who use the Daylens dashboard on the web.

Your firm decides to use Daylens, chooses its settings and decides who can see what. For the information your firm's Daylens server holds, your firm is responsible for how it is used, and Christian Tonny, who runs Daylens, runs the service for it. Firms are expected to tell their staff that they use Daylens. Questions about your firm's use go to your firm first; you can also reach us at hello@christian-tonny.dev.

The personal Daylens app has its own policy at https://christian-tonny.dev/daylens/privacy.

## What the desktop app records on your computer

While it runs, the app records on your computer:

- which app is in front and its window titles, and on a Mac the path of the file a window shows, when the app reports one;
- the page in normal browser windows, with its title and its address, after tracking codes, tokens and most other parameters are removed;
- when the computer is idle, locked or asleep;
- when Claude Code and Codex sessions ran, in which project folder and branch, and when a message was submitted, unless you turn that off. Never what was said.

It never records keystrokes or anything you type, file contents, or pages and titles in private or incognito windows. It records nothing in an app or site you exclude, or while you pause it. It doesn't record the screen or audio.

This record stays in a database on your computer. Daylens doesn't encrypt it; your computer's disk encryption (FileVault or BitLocker), if it's on, protects it at rest. On a Mac only your account can open it. On Windows, local administrators, such as your firm's IT, and any program running as you can read it.

## What goes to your firm

While you're signed in to your work account, the app sends your firm's Daylens server:

- a random device ID, your operating system and the app's version;
- your work blocks. Each block has its start and end times, an activity type (work, idle or away) and a general label such as "Meeting". It can include the app name, the client and project it was matched to, and how confident that match was;
- titles and notes you edit yourself. Only the fields you change are sent.

Window titles, page titles, web addresses, browsing history, file paths and AI-written text that you haven't edited are not sent to your firm. Some of them go to the AI you choose, if you choose one (see AI below).

The app syncs at startup, on wake, after changes and every 15 minutes. If you delete work on your computer, or keep less of it there, the change reaches your firm's copy at the next successful sync, and the server keeps only a marker so an old upload can't bring it back. Timesheets you already sent are separate and stay. Signing out stops uploads; changes not yet sent wait on your computer.

## What your firm can see

On the dashboard, your firm's owners and admins can see what is synced for the people in their scope. An admin may cover the whole firm or chosen teams. They see:

- your hours by day, week and month, by client and project, how much was billable, time inside and outside core hours, and idle time;
- your work blocks, with the details listed above;
- your weekly timesheet, which you review and send, and whether it was approved or sent back, with any comment;
- who is active now and on which project, your first and last activity of the day, and the apps you used most;
- leave recorded for you, and days with no activity;
- an audit log of changes made in Daylens: who changed what, and when.

They can also download these as exports. Approvers see the timesheets of the people they approve, with your tracked hours for each day of that week. You see your own week and timesheet in My week.

## AI

- **On your computer:** hourly summaries and Ask in the desktop app use the AI you choose in Account: Claude or ChatGPT through your own subscription, your own Anthropic API key, or No AI. It goes directly to that provider, under its own terms:
  - for each hour's summary: that hour's window and page titles, web addresses, app names and times, agent sessions and their projects, the previous hour's text and your corrections from nearby hours;
  - for Ask: your question, the earlier conversation, and excerpts from your record for the days or hours it asks about.

  With Claude Code, Claude Code adds your Claude account's email address, which goes only to Anthropic. Nothing is sent with No AI. Account lists the last 50 sends the AI answered, and when.
- **On the dashboard:** Ask in Reports works its answers out from the report's own numbers, without sending anything to an AI provider. Each question an admin asks is logged with its answer, up to a daily limit; the firm's owners and the admin who asked can read it.
- **Summaries on the dashboard:** a person's day or week, the weekly digest and a client summary are written from the firm's numbers. An AI rewrite of them is off unless a firm's deployment turns it on, and it is off for the Andersen pilot. If it is on, the server sends people's first names, client and project names, hours and timesheet descriptions to Anthropic, and we say so in the firm's agreement.

## Sign-in

Work sign-in uses a one-time code sent to your work email, through Clerk, our sign-in provider. Clerk holds your work email and session. Your firm's server checks on every request that you're still an active member. A person your firm deactivates loses access, and their desktop's next sync, within 15 minutes while it's on and online, is refused.

## Other services

| Service | What it receives | When |
| --- | --- | --- |
| Clerk | Your work email, sign-in codes and session | When your firm adds you, at sign-in, and each time the app or dashboard checks your session |
| Railway (the dashboard, in Amsterdam, Netherlands) and Neon (the database, in Frankfurt, Germany) | Everything your firm's server stores, described above | While your firm uses Daylens |
| Your firm's Odoo | For each approved timesheet line: date, hours, description, project and employee, plus your work email and the project codes used to find them in Odoo | When an admin sends an approved week to Odoo, if your firm connected Odoo |
| PostHog | Product milestones and Ask token counts and cost, with temporary random IDs, and the connection's IP address. No names, accounts, work records, questions, answers or addresses | We turn it on or off for each firm's deployment and say so in the firm's agreement. It is on for the Andersen pilot, in PostHog's EU region, with the connection's address discarded |
| Sentry | A fixed failure category, severity, a random ID, the time, the app version and why a process exited, and the connection's IP address. No error text or work content | We turn it on or off for each firm's deployment and say so in the firm's agreement. It is on for the Andersen pilot, with Sentry set not to store the connection's address |

We don't sell your information, and we don't use it for advertising.

## How long it's kept

- Work blocks, daily totals, timesheets never sent, and questions asked in Reports with their answers: your firm's activity setting, 13 months by default.
- Timesheets that were sent: your firm's timesheet setting, 7 years by default.
- Your name, work email, title, role and teams, your firm's clients and projects, recorded leave, devices, deletion markers and the rest of the audit log: as long as your firm uses Daylens, including after you're deactivated.
- On your computer: as long as you choose in Settings. You can also delete an app's or a site's activity from your record.

Your firm's owners set the activity and timesheet limits in the dashboard's Settings. Older data is deleted by a daily clean-up on the server.

When a firm asks, its data is deleted from the live database and its people's sign-in accounts are removed. Backups are deleted within 7 days, so after that a deleted firm's data is gone from them too.

## Security

Each firm's data is kept apart. Every read on the server is filtered to the signed-in person's firm and scope, and the database checks the same rules again. Your firm's Odoo API key is stored encrypted and can't be read back by any page. Everything is sent over HTTPS, and the database host encrypts what it stores.

## Your choices and rights

- Pause recording, exclude apps and sites, choose how long your computer keeps its record, and delete an app's or a site's activity in the desktop app.
- Sign out to stop sending anything to your firm.
- To see, correct or delete what your firm holds, ask your firm. Rwanda's Law No 058/2021 on the protection of personal data and privacy gives you rights over your personal data, such as to see it, correct it and have it deleted. Write to hello@christian-tonny.dev and we will answer within one month. If you are not satisfied, you can complain to Rwanda's National Cyber Security Authority.

## Changes

We'll update this page when Daylens changes what it records or sends, and change the date at the top. For a change that matters, we email your firm's owners before it applies, and they are expected to tell their staff.

## Contact

Christian Tonny, Kigali, Rwanda. hello@christian-tonny.dev.
