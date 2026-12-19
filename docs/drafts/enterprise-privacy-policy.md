# Daylens for work: privacy policy

**Draft, not published, for the owner to edit.** Written from what the code does today ([Privacy and security](../privacy-and-security.md) is the source). Text in [square brackets] is for the owner to fill in or decide. This is not legal advice; have it reviewed before publishing.

Last updated: [date]

## Who this covers

This policy is for people whose employer or firm uses Daylens for work (Daylens Enterprise): the people who install the desktop app and sign in with a work email, and the owners, admins and approvers who use the Daylens dashboard on the web.

Your firm decides to use Daylens, chooses its settings and decides who can see what. For the information your firm's Daylens server holds, your firm is responsible for how it is used, and [Daylens operator name] runs the service for it. Firms are expected to tell their staff that they use Daylens. Questions about your firm's use go to your firm first; you can also reach us at [contact email].

The personal Daylens app has its own policy at https://christian-tonny.dev/daylens/privacy.

## What the desktop app records on your computer

While it runs, the app records on your computer:

- which app is in front and its window titles;
- the page in normal browser windows, with its title and its address, after tracking codes, tokens and most other parameters are removed;
- when the computer is idle, locked or asleep;
- when Claude Code and Codex sessions ran and in which project folder, unless you turn that off. Never what was said.

It never records keystrokes or anything you type, file contents, or pages and titles in private or incognito windows. It records nothing in an app or site you exclude, or while you pause it. It doesn't record the screen or audio.

This record stays in a database on your computer. Daylens doesn't encrypt it; your computer's disk encryption (FileVault or BitLocker), if it's on, protects it at rest.

## What goes to your firm

While you're signed in to your work account, the app sends your firm's Daylens server:

- a random device ID, your operating system and the app's version;
- your work blocks. Each block has its start and end times, an activity type (work, idle or away) and a general label such as "Meeting". It can include the app name, the client and project it was matched to, and how confident that match was;
- titles and notes you edit yourself. Only the fields you change are sent.

Window titles, page titles, web addresses, browsing history, file paths and AI-written text that you haven't edited stay on your computer.

The app syncs at startup, on wake, after changes and every 15 minutes. If you delete work on your computer, the deletion reaches your firm's copy at the next sync, and the server keeps only a marker so an old upload can't bring it back. Signing out stops uploads.

## What your firm can see

On the dashboard, your firm's owners and admins can see what is synced for the people in their scope. An admin may cover the whole firm or chosen teams. They see:

- your hours by day, week and month, by client and project, how much was billable, time inside and outside core hours, and idle time;
- your work blocks, with the details listed above;
- your weekly timesheet, which you review and send, and whether it was approved or sent back, with any comment;
- leave recorded for you, and days with no activity;
- an audit log of changes made in Daylens: who changed what, and when.

Approvers see the timesheets of the people they approve. You see your own week and timesheet in My week.

## AI

- **On your computer:** hourly summaries and Ask in the desktop app use the AI you choose in Account: Claude or ChatGPT through your own subscription, your own Anthropic API key, or No AI. Each choice sends that hour's facts or your question directly to that provider, under its own terms. Nothing is sent with No AI. Account lists what was sent to AI and when.
- **On the dashboard:** Ask in Reports answers from the report's own numbers on your firm's server, without sending anything to an AI provider. Each question an admin asks is logged with its answer; the firm's owners and the admin who asked can read it.

## Sign-in

Work sign-in uses a one-time code sent to your work email, through Clerk, our sign-in provider. Clerk holds your work email and session. Your firm's server checks on every request that you're still an active member. A person your firm deactivates loses access, and their desktop stops syncing within 15 minutes.

## Other services

| Service | What it receives | When |
| --- | --- | --- |
| Clerk | Your work email, sign-in codes and session | At sign-in |
| [Hosting provider and region] | Everything your firm's server stores, described above | While your firm uses Daylens |
| Your firm's Odoo | For each approved timesheet line: date, hours, description, project and employee | When an admin sends an approved week to Odoo, if your firm connected Odoo |
| PostHog | Product milestones and AI usage counts and cost, with temporary random IDs. No names, accounts, work records, questions, answers or addresses | Only if your firm's deployment turns it on |
| Sentry | A fixed failure category, a random ID, the time and the app version. No error text or work content | Only if your firm's deployment turns it on |

We don't sell your information, and we don't use it for advertising.

## How long it's kept

- Work blocks, daily totals, timesheets never sent, and questions asked in Reports with their answers: your firm's activity setting, 13 months by default.
- Timesheets that were sent: your firm's timesheet setting, 7 years by default.
- Recorded leave, devices and the rest of the audit log: as long as your firm uses Daylens.
- On your computer: as long as you choose in Settings. You can delete the last ten minutes, an hour, a day, a range or everything.

Your firm's owners set the activity and timesheet limits in the dashboard's Settings. Older data is deleted by a daily clean-up on the server. [Owner to confirm the clean-up is scheduled before publishing.]

When a firm asks, all of its data is deleted from the server.

## Security

Each firm's data is kept apart. Every read on the server is filtered to the signed-in person's firm and scope, and the database checks the same rules again. Your firm's Odoo API key is stored encrypted and can't be read back by any page. [Encryption in transit and at rest on the hosting provider: owner to confirm.]

## Your choices and rights

- Pause recording, exclude apps and sites, and delete work in the desktop app.
- Sign out to stop sending anything to your firm.
- To see, correct or delete what your firm holds, ask your firm. [Where applicable law gives you further rights, such as under Rwanda's Law No 058/2021 on personal data protection: owner to add how to exercise them and how to complain to the supervisory authority.]

## Changes

We'll update this page when Daylens changes what it records or sends, and change the date at the top. [How firms and staff are told about material changes: owner to decide.]

## Contact

[Operator name, address and contact email.]
