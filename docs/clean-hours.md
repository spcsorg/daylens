# Clean hours

## Goal

A lead can open a day in People, read what happened for a client across apps, and check a total in Intelligence. The person can correct a client or project, keep time private or leave a project open.

## Reference and approach

In Daylens, Today already groups work into sessions. People shows the timing and app details when a lead opens a block. Intelligence links back to People. Keep that sequence. Join the work on the laptop, preserve the individual active intervals for accounting and show the joined task in People. Give a lead a number they can check without sharing filenames or browsing history.

## Done when

An ordinary day, a day with interruptions and a newcomer with ambiguous work all reconcile to the second. A synthetic week measures both correct matches and missed work. Check what the laptop queues, what the firm stores and what each role sees in answers and links. Keep the existing edit, delay, deletion and managed-app rules.

## Mira’s Monday

All examples below come from the invented week in [clean-week.test.ts](../v2/web/tests/clean-week.test.ts). The left column abbreviates repeated title text. Every work title starts with “Copper Brook” and the task. The four windows in each work row end in “brief”, “notes”, “draft 41” and “review”, in that order.

| Local start | Windows on Mira’s laptop, in order | Copper Brook in People | Active time |
| --- | --- | --- | ---: |
| 08:00 | VAT return · Outlook 25s, Edge 35s, Excel 47m, Outlook 10m | Worked on the VAT return. Tax filing | 58m |
| 08:58 | Edge 1m · film trailer | Private | — |
| 08:59 | Annual accounts · Outlook 25s, Edge 35s, gap 1m, Excel 1h, Outlook 10m | Worked on the annual accounts. Annual accounts | 1h 11m |
| 10:11 | Edge 10m · banking site with a work title | Private | — |
| 10:21 | Invoices · Outlook 25s, Edge 35s, Excel 1h 13m, Outlook 10m | Worked on invoices. Annual accounts | 1h 24m |
| 11:45 | Outlook 8m · doctor’s results with a work title | Private | — |
| 12:33 | Edge 8s · New tab | Left out | — |
| 12:33:08 | Ledger · Outlook 25s, Edge 35s, Excel 49m, Outlook 10m | Worked on the ledger. Needs a project | 1h |
| 13:33:08 | Excel 2m · private | Private | — |
| 13:35:08 | VAT return · Outlook 25s, Edge 35s, Excel 1h 2m, Outlook 10m | Worked on the VAT return. Tax filing | 1h 13m |
| 14:48:08 | Edge 13s · New tab | Left out | — |
| **Total** | **26 windows** | **5 automatic matches** | **5h 46m** |

“Private” and “Left out” explain the omissions here. The firm sees no row for them. Excel accounts for 4h 51m, Outlook for 52m 5s and Edge for 2m 55s.

## Seven days, five people

The script defines the intended work before creating the windows. It varies start times, time in each app, gaps and weekend work. It checks the desktop queue, sends each batch twice to a disposable database, then checks the task label, client, project, start, end, active seconds, apps and daily total in People.

| Person | Role | Windows | Private | Correct client and timing | Projects identified / known | Recorded | Missed |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mira Vale | Tax accountant | 132 | 22 | 24/25 | 19/20 | 30h 27m | 1h 8m |
| Ivo Dell | Audit lead | 136 | 22 | 25/26 | 20/21 | 31h 31m | 1h 11m |
| Nia Finch | Dispatcher | 141 | 23 | 26/27 | 26/27 | 33h 17m | 1h 14m |
| Sol Kite | Product engineer | 141 | 23 | 26/27 | 26/27 | 32h 44m | 1h 17m |
| Uma Fern | New payroll assistant | 132 | 22 | 24/25 | 9/15 | 30h 19m | 1h 20m |
| **Total** | | **682** | **112** | **125/130** | **100/110** | **158h 18m** | **6h 10m** |

Daylens named 115 tasks correctly. Ten entries said the task was unclear. Five Thursday tasks lacked a client name and stayed on the laptop. No client or project was assigned incorrectly. Five supplier payment blocks lacked enough evidence for their known project. Another 20 blocks were deliberately ambiguous. All 25 showed that a project was needed. Fifty brief new tabs added no time.

## What the lead can check

With Copper Brook selected, “How much time did this client take?” returned **37h 1m** for the selected week. Mira contributed 30h 27m and Ivo contributed 6h 34m. The 25 supporting rows add up to the answer. Each links to the person’s day. All this time was matched automatically and 6h 19m still needed a project. The owner saw **55h 53m**, including Uma’s 18h 52m.

The five people asked for each person’s hours. Five self requests and one request from a lead for a team member succeeded. The other 19 returned no figures, links or suggestions. After Mira left the team, her name and links disappeared and the total changed. Marking the client restricted removed it and its projects from the clean catalogue and suppressed the named answer. Separate tests cover HR, named approvers, inactive accounts, statistics-only access and overlapping work.

No queued interval overlapped any of the 112 private windows. The test also checked for raw title fragments and addresses in the queue. Separate desktop cases cover private flags, bank sites, encoded addresses, medical and film titles, manual corrections, keeping work private after sync and withdrawing a correction used to match later work.

## Limits and reproduction

The week repeats a controlled set of English phrases. These scores describe this fixture only. An unfamiliar private page with an ordinary work title may evade the rules. A legitimate work title containing a personal term can be withheld. Unrecognized apps, titles without a distinctive client, and isolated fragments under a minute can undercount time. Check Uma’s open projects and the five missing Thursday tasks first.

The desktop requests the new catalogue at sync. The server keeps the older format for desktops without that capability. Recognized tasks use fixed descriptions and app names. Related windows can bridge up to two minutes, with only active intervals added to totals. The firm receives those intervals with a common start marker. The local matching signals and raw windows stay off this path. The question parser supports specific wording and date ranges.

A local Linux timing check used 960 alternating 30-second Outlook and Excel windows, with every thirtieth private. The old day matcher produced 960 pieces. The clean matcher produced 32 groups. Median warm runs were 7 ms and 12 ms respectively. This measures desktop matching only.

Use Node 24, the dependencies in both v2 and v2/web, and a disposable local PostgreSQL 17 server with permission to create test databases. Set DATABASE_URL to that server. From v2/web, run the following to save the synthetic inputs, scores, answer and three rendered People pages outside the repository.

```sh
CLEAN_WEEK=/tmp/clean-week.json CLEAN_SCREENS=/tmp/clean-screens.json npm test -- tests/clean-week.test.ts
```

The three pages show Mira on Monday, Nia on Thursday and Uma on Monday. They use the People page component with a simulated signed-in viewer. The branch workflow also runs the standalone matcher and question tests. No hosted model is needed.

## Follow-up goal

Find the missing Thursday work and help people finish the open projects. In My timesheet a person can already see unmatched time, then add a rounded entry. People and Intelligence use the underlying active time. Let the person review the exact task and apps locally and choose a project for those intervals. Only a named client can benefit from repeated project corrections. Private breaks always end a run.

The check is the unchanged week with no edits, followed by a separate pass with explicitly counted human choices. The original week has no prior corrections. Every proposal must stay off the wire until accepted. A private or withdrawn example must stop teaching later work.

## Replaying the same week

The command above writes a second set of results with `.reviewed` appended to each filename. Both passes use the same 682 windows. Without assistance, the new matcher reproduces the original clean rows exactly. The second pass simulates seven decisions on the laptop.

| Measure | No decisions | Seven decisions |
| --- | ---: | ---: |
| Recorded active time | 158h 18m | 164h 28m |
| Correct client and timing | 125/130 | 130/130 |
| Clear task descriptions | 115/130 | 120/130 |
| Correct projects where the answer is known | 100/110 | 110/110 |
| Recorded blocks needing a project | 25 | 20 |
| Incorrect clients or projects | 0 | 0 |
| Private windows in the queue | 0/112 | 0/112 |
| Out-of-scope requests returning figures | 0/19 | 0/19 |

Each person confirmed one Thursday task. The apps and task matched earlier work on three days, but the windows lacked a client name and private breaks separated them from other work. All five stayed local until confirmed. These five decisions account for all 6h 10m gained and five of the ten additional project matches.

Uma chose Annual accounts for Copper Brook supplier payments on Monday and Tuesday. Daylens applied those choices to three later repeats totalling 3h 36m. These five payments were already in the time total. An automatic repeat needs the same person, client, task and window sequence, two earlier consistent decisions and a project still available to that person. A changed or withdrawn example stops counting. Within a single named task, matching project evidence on both sides can also fill a gap. A private break or conflicting project prevents that match.

The remaining 20 blocks already count towards client hours. Ten ledger blocks (13h 1m) fit both tax and accounts. Ten “Client work” blocks (12h 2m) lack a specific task. The week gives neither group a unique project. Generic work never teaches an automatic match.

The lead’s Copper Brook answer rose to **38h 9m** across 26 records. Mira contributed 31h 35m and Ivo 6h 34m. The owner saw **57h 1m**, including Uma. The lead still had 6h 19m awaiting a project.
