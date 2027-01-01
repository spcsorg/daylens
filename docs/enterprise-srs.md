# DayLens Enterprise SRS v0.1

## Launch direction

These decisions take precedence over the earlier draft below.

- Employees and Approvers have no admin access. An Admin sees what an owner gives them: totals or everything, for the whole organisation or selected teams. At least one active Admin must have access to the whole firm and settings. Internally, that role is called `owner`.
- Postgres checks that team memberships, named approvers and client and project assignments stay within one organisation. Work email is unique within the organisation, ignoring case and surrounding spaces. Each linked Clerk subject identifies one member. Entra IDs are optional.
- Postgres limits member and direct client assignment rows to an admin’s scope. The client catalogue remains available to admins across the firm. In the directory, an organisation admin sees all active clients. A team admin sees only active clients directly assigned to active people in scope. Project assignments stay separate.
- The directory shows an employee’s named approver only when that person is an active Approver in the admin’s scope. “Weeks go to” names that approver, or whoever leads their team, or an owner. When a team admin can’t see who it is, nobody is named.
- The People page calls an employee Staff, an owner Owner, and an admin who sees everything in their own teams and approves their weeks a Director. Only an owner gives or changes the Director and Admin roles.

### Enterprise welcome

Sign-in, the welcome and, on a Mac, the window permission stand beside one painted lake (`Daylight.tsx`, shared with the dashboard's setup). Its sun can be dragged, or moved with the arrow keys, from morning to evening, and stays where it was left from page to page. Nothing on screen explains the painting. It draws only while something moves, and with reduced motion it doesn't drift.

After sign-in, pick a department and clients from your current assignments. The choices put your usual work first in the project picker and can be changed in Settings › Account. If your server predates folders, go straight to the welcome.

The final page has a greeting by first name, the firm, what a week looks like, and Start Daylens. Before it is pressed no work is recorded, read or sent, and nothing from before then joins the record automatically. After Start, a person can review and explicitly import older activity from personal Daylens. Client matches from this import can sync to the firm (`recordFrom` in `v2/storage/index.ts`). Setup doesn't say what the firm sees. That list is whole in Settings › Account and behind the link on the web's /start; the words are `FIRM_SEES` and `PRIVATE_ITEMS` in `v2/app/renderer/src/screens/onboarding/copy.ts`, and must agree with [Work account sync](privacy-and-security.md#work-account-sync).

### Work email sign-in

After downloading from `/start`, choose **Sign in with your browser** in the desktop app and confirm the account and firm. Daylens listens on a temporary IPv4 loopback port for up to five minutes. The browser returns a one-use code bound to that app with PKCE. The code and the Clerk sign-in ticket it buys each last one minute. The app checks the native session against the confirmed member and firm before saving it. If the browser can’t return to Daylens, cancel and use an email code in the app. Run `npm run db:migrate` in `v2/web` before switching on this version of the dashboard.

For launch, Clerk’s six-digit work email code supersedes the Entra plan below. Enable email codes and the Native API for desktop in Clerk. Allow `daylens://app` as the origin. Sign-in must finish with the code alone. SSO and additional factors are unsupported.

Provision an active Daylens member with the Clerk user ID and matching verified primary email before sign-in. The server checks both at sign-in and on restart. Until it confirms membership and the person presses Start Daylens, capture, history and the tray stay off. Each member has a separate local record.

The session is kept in the computer’s secure storage: the Keychain on macOS, DPAPI on Windows, the Secret Service or KWallet on Linux. When it can’t be saved there, sign-in stops and says the session couldn’t be saved or read securely and what to do (unlock or start the keychain or keyring), on all three platforms, instead of saying the email has no access. A saved session that secure storage can’t read right now (a locked keyring at startup) is kept, not deleted, and a running sync retries instead of stopping as denied. On Linux, Electron picks the keyring from the desktop session. A session with no recognised desktop (`XDG_CURRENT_DESKTOP` unset, as on a bare X server) falls back to a fixed password, which Daylens refuses. The check gives the same answer at ready and later, so it isn’t a timing problem. Starting with `--password-store=gnome-libsecret` (or `kwallet6`) selects the keyring.

Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` for both the web server and desktop build, `CLERK_SECRET_KEY` on the server only, and `DAYLENS_WEB_URL` to the web app’s HTTPS origin for the build. The build reads its two public values from the environment or `v2/web/.env.local` and packages only the public key and origin.

The isolated source test uses invented members and simulated Clerk and server responses. It checks access, recording and sign-out. Live email delivery and the deployed Clerk configuration need a separate check.

When the app starts with a saved sign-in and the server no longer matches it to an active member (the firm deactivated or removed them), the sign-in screen says at once: “Your access to Daylens was removed. If that’s a mistake, ask your firm’s admin to restore it.” A session that has only lapsed (Clerk no longer accepts it) says “Sign in again to continue.” A new sign-in with an address the firm never added says the email doesn’t have access: the server can’t tell never added from removed, and the person has no earlier access to lose.

The sidebar holds the firm's pages below the person's own. Everyone has My timesheet, approvers also have Approvals, and owners and admins have the ones their rights give them of Approvals, Clients, People and Reports. They open inside the app and nothing in the sidebar or menus opens a browser. The dashboard still holds what the app doesn't: editing clients and people, approving several weeks at once, exports, sending to Odoo, attendance and leave, Intelligence and the firm's settings.

On a submitted or approved week, choose **Request a change** in My timesheet and explain what needs correcting. The reviewer sees the request in Approvals. If the week was already approved, an admin reopens it first. After the reviewer sends it back, the employee edits and resubmits. The same request can be made through the dashboard or the separate Claude connection under My week.

### Desktop work sync

After sign-in, the desktop app checks in at startup, on wake, after edits or deletions and every 15 minutes while online. A check-in updates the device’s last contact even with no new work. The app builds [work blocks](privacy-and-security.md#work-account-sync) from recorded activity across the member’s retained history. It skips gaps and visits known only from browser history.

The server checks the organisation and member on every request. The app matches work locally against current client and project assignments, and sends only blocks matched to a client. An ambiguous match counts as none. Time that matched a client when it was sent stays with the organisation when it later matches nothing: the person lost that client or project, its names changed, or a second client came to fit. It is taken back when the person keeps it private or deletes it, and moves when it comes to match another client the person still has. Browser work from today waits until the day is over unless the person sends it sooner. The server checks assignments again before accepting changes. If a match is no longer valid, the app refreshes assignments and scans again.

An already signed-in app can keep recording offline. It queues revisions using the last available assignments and retries with increasing delays up to two minutes. Without a first download, work stays in the local record until the app can build blocks. After a restart without internet, it opens the signed-in person's own record and keeps recording, so work goes on through an outage. It asks the server as soon as it reconnects. If the person has been removed, it closes their record and signs them out. Sign-out or an access denial stops sync.

### Windows desktop build

From `v2/` on Windows x64, run `npm ci` and `npm run build:sqlite`. In PowerShell, build Enterprise and check the welcome flow with invented data.

```powershell
$env:VITE_DAYLENS_ENTERPRISE = '1'
npm run app:build
npm run e2e -- 'enterprise-[^/\\]*\.spec\.ts$' --output build/e2e/windows-enterprise
npm run app:package -- --dir
node app/package/checkRelease.ts
```

Keep the flag set because packaging rebuilds the renderer. For an MSIX, follow the [Windows Store build](operations/windows-store.md) with the same flag. To return to the personal build, run `Remove-Item Env:VITE_DAYLENS_ENTERPRISE` and `npm run app:build`.

---

Version 0.1, 27 Nov 2026. Owner: Christian Tonny. Status: draft for the dev team.

Targets: public beta Tue 29 Dec 2026, general launch Tue 26 Jan 2027. Launch customer: Andersen Rwanda.

## 1. Purpose and scope

DayLens Enterprise turns the DayLens desktop app into a firm-wide product. Employees sign in with their work Microsoft account. The app captures their work, attributes it to clients and projects, and drafts their timesheet. Admins get a web dashboard with time breakdowns for every employee, AI summaries, and a chat to ask questions about the firm's data.

In scope: Entra SSO, orgs and teams, agent data sync, admin dashboard, admin AI Q&A, client and project model with assignment and attribution, timesheets, AI summaries, exports to Excel and Odoo.

Out of scope for January: Google Workspace and Okta SSO, payroll, mobile apps, screenshots or screen recording for admins, invoicing.

## 2. Current state (repo `spcsorg/daylens`, main at PR #74, 25 Nov)

- Electron desktop app v1.0.45 for macOS, Windows and Linux. React renderer, local SQLite (`better-sqlite3`), native capture helpers (Swift, C#).
- Data spine: `app_sessions`, `website_visits`, `activity_state_events` feed `timeline_blocks`, corrections, entities and memory. Only foreground time counts.
- Attribution already exists locally: `clients`, `projects`, aliases, `attribution_rules`, `segment_attributions`, `work_sessions` (`src/main/services/attribution.ts`, confidence threshold 0.75).
- AI: in-app agent on Anthropic (OpenAI also wired), local MCP server, MiniLM embeddings on device.
- Web: `apps/web` is Next.js 16 plus Convex. Workspaces, devices (with unused `orgId` and `userId` fields), day snapshots, filtered day sync, web AI. Frozen, no new features.
- Billing service in `services/billing`. Windows Store MSIX build merged 25 Nov.
- Quality (V2 journal eval): names the work 85%, never names a tool 97%, honest about gaps 95%.
- Gaps for enterprise: no SSO, no org model, no admin surface, no timesheets, sync is personal and frozen.

## 3. Users and roles

| Role | Who | Can do |
|---|---|---|
| Employee | Any staff member | Install the agent, sign in, view own timeline and timesheet, correct attributions, submit timesheets |
| Admin | Managers, partners, HR | Everything employees see for the people in their scope, all dashboards, AI Q&A, assign projects, approve timesheets, export |
| Org owner | The firm's sponsor or IT lead | Everything admins do, plus SSO setup, roles, teams, policy, retention, billing |

## 4. Functional requirements

### 4.1 SSO (Microsoft Entra ID)

- FR-1 Employees and admins sign in with Microsoft Entra ID using OIDC with PKCE through the system browser on desktop and a redirect flow on web.
- FR-2 DayLens is a multi-tenant Entra app. The org owner grants admin consent once for the tenant.
- FR-3 A user whose verified email domain matches an org's domain joins that org automatically as Employee.
- FR-4 Entra groups can map to DayLens teams and roles (configurable by org owner).
- FR-5 Sessions refresh silently; removing a user in Entra or in DayLens stops sync within 1 hour.
- FR-6 SCIM provisioning is a post-launch item.

### 4.2 Org and team model

- FR-7 An org has teams, members, roles, clients, projects, policy and retention settings.
- FR-8 A member belongs to one or more teams. An owner gives each admin a level for the whole firm or for each team, Statistics (totals only) or Everything, and switches for leave, approving weeks, export, and adding people and clients. An approver can make one team of their own from people in their department.
- FR-9 Org owner can invite, deactivate and change roles of members.
- FR-10 Org policy sets working days, time zone and leave types.
- FR-11 Every org action is written to an audit log (who, what, when).

### 4.3 Agent data sync

- FR-12 The desktop agent, once signed in to an org, uploads per-employee activity: work blocks with start, end, app, document or site title, inferred client and project, confidence, labels and idle periods.
- FR-13 Sync is incremental and idempotent: each record has a stable id and revision, uploads resume after failure, and duplicates are ignored.
- FR-14 Sync runs at least every 15 minutes while online plus a live heartbeat for presence. Offline data queues locally and uploads on reconnect.
- FR-15 Employee corrections (relabels, reattributions) sync as new revisions and update admin views.
- FR-16 The agent pulls org config: client and project list, assignments, policy, attribution rules.
- FR-17 Raw keystrokes, screen content and full browser history are never uploaded.
- FR-18 Admins can see everything synced for employees in the teams where they have Everything. Statistics shows a finished week's totals, never fewer than four people's. Employees see in the app exactly what their admins see. Firms are expected to disclose DayLens monitoring to their staff.

### 4.4 Admin dashboard and per-employee time breakdowns

- FR-19 Firm overview: total hours, hours by client and project, billable share. People's recorded work ends at yesterday, because a day reaches the firm once it is over or its week is sent.
- FR-20 Per-employee view for any day, week or month: timeline of blocks, time by app, site, document, client and project, and idle time.
- FR-21 Filters on every view: team, employee, client, project, date range, billable flag.
- FR-22 Team comparison table: hours, billable share, timesheet status per employee.
- FR-23 Attendance and leave: days worked and leave days recorded. Leave is typed in, or comes from the firm's Odoo every day.
- FR-24 Any table exports to Excel (.xlsx) and CSV.

### 4.5 Admin AI Q&A

- FR-25 Admins ask questions in natural language over org data, for example "who worked on Client X last month" or "how much time did the audit team spend in email this week".
- FR-26 Answers cite the underlying blocks, people and date ranges and link to the dashboard view.
- FR-27 Q&A respects what an admin sees; an admin never gets data outside their teams, and one with only Statistics can't ask.
- FR-28 Numbers in answers come from database queries, never from model estimation.
- FR-29 Every question and answer is logged per admin.

### 4.6 Client and project model, assignment, attribution

- FR-30 Admins create clients and projects (name, code, billable flag, aliases, keywords, domains, file paths, email domains).
- FR-31 Admins assign projects to users or teams with optional start and end dates.
- FR-32 The agent attributes each work block to a client and project using: assignments (prior), org attribution rules, aliases and keywords in document and site titles, email and meeting participants' domains, calendar events, and the user's past corrections.
- FR-33 Each attribution stores a confidence and the evidence used. Below threshold the block is marked unattributed and queued for the employee to confirm.
- FR-34 Employee and admin corrections become rules or training examples that improve future attribution for that org.
- FR-35 Admins can filter every dashboard and Q&A result by project, client and assignee.
- FR-36 An attribution report shows accuracy per org: share auto-attributed, share corrected, share unattributed.

### 4.7 Timesheets

- FR-37 The agent auto-drafts a weekly timesheet per employee from attributed blocks: rows by client, project and day, with short AI descriptions.
- FR-38 Employees review, edit and submit each week. There is no deadline.
- FR-39 Admins approve, reject with a comment, or bulk approve. States: draft, submitted, approved, rejected.
- FR-40 Reminders go to employees with unsubmitted timesheets and admins with pending approvals.
- FR-41 Approved timesheets export to Excel and push to Odoo timesheets (`account.analytic.line`) through the Odoo API, mapping projects by code.
- FR-42 Approved timesheets are locked; changes need a reopen by an admin and are audited.

### 4.8 AI summaries

- FR-43 Daily and weekly summary per employee: what they worked on, by client and project, in plain language.
- FR-44 Weekly team and firm digest for admins: hours, top clients, notable changes, unattributed time, overdue timesheets.
- FR-45 Per-client summary for a date range, usable as a billing narrative.
- FR-46 Summaries are generated from stored facts with every number grounded in the data (reuse the desktop fact-table approach).
- FR-47 Admins can schedule digests by email.

## 5. Non-functional requirements

| Area | Requirement |
|---|---|
| Security | TLS 1.2+ in transit, encryption at rest, per-org data isolation enforced in every query, role checks on every endpoint, audit log, secrets in a managed vault, SOC 2 style controls documented by launch |
| Data residency | Standard Postgres on a host that can move ([System design](system-design.md#enterprise-admin-dashboard-and-org-database)), in a region agreed with the firm; many firms share one database, so a firm that needs its own region gets its own. Data export and deletion per org on request |
| Retention | Org sets retention (default 13 months for activity, 7 years for approved timesheets) |
| Performance | Dashboard views load under 2 s for an org of 500 users over 3 months; Q&A answers under 10 s; agent uses under 3% CPU and 300 MB RAM on average |
| Scale | Launch: 5 orgs, 500 users. Design for 10,000 users and about 200 blocks per user per day |
| Availability | 99.5% for the web and ingest API at launch; agent works fully offline and catches up |
| Compatibility | Windows 10 and 11 (MSIX, Intune), macOS 13+, Chrome and Edge for the dashboard |
| Cost | AI cost under USD 1.50 per user per month at launch volumes |

## 6. Data model sketch (cloud)

- `orgs` (id, name, domains, entraTenantId, policy, retention)
- `members` (id, orgId, entraObjectId, email, name, role, status)
- `teams`, `team_members` (teamId, memberId, isAdminScope)
- `devices` (id, memberId, platform, appVersion, lastSeenAt)
- `clients` (id, orgId, name, code, aliases, domains, billable, private)
- `client_teams` (clientId, teamId)
- `projects` (id, orgId, clientId, name, code, keywords, billable, odooId)
- `assignments` (id, projectId, memberId or teamId, startsAt, endsAt)
- `attribution_rules` (id, orgId, signalType, pattern, projectId, weight, source)
- `blocks` (id, orgId, memberId, deviceId, start, end, kind, label, app, title, siteDomain, clientId, projectId, confidence, evidence, revision, deleted)
- `presence` (memberId, deviceId, state, heartbeatAt)
- `daily_rollups` (orgId, memberId, date, projectId, seconds, billableSeconds)
- `timesheets` (id, memberId, weekStart, status, submittedAt, approvedBy, approvedAt)
- `timesheet_lines` (timesheetId, date, projectId, hours, description)
- `summaries` (id, orgId, scope, scopeId, period, text, factsJson)
- `qa_log` (id, adminId, question, sqlOrToolCalls, answer, citations)
- `audit_log` (id, orgId, actorId, action, target, at)

## 7. Architecture

```
Desktop agent (Electron, local SQLite, attribution)
   -> Ingest API (Convex HTTP actions, Entra token check, contract v3)
   -> Store (Convex tables, org-scoped; rollups by scheduled functions)
   -> Admin dashboard (Next.js 16 in apps/web, new /org routes)
   -> AI services (Convex actions calling Anthropic: summaries, Q&A agent)
   -> Exports (xlsx generation, Odoo XML-RPC/JSON-RPC push)
```

Recommended stack, consistent with current code:

- Desktop: keep Electron, SQLite and the existing attribution pipeline. Add an org mode, MSAL-style OIDC sign-in, and a new sync module on `packages/remote-contract` (new version).
- Backend: Convex (already in `apps/web`), deployed in EU region, new org-scoped schema alongside the frozen personal tables.
- Web: Next.js 16 in `apps/web`, new authenticated `/org` area.
- Auth: Entra ID OIDC, validated in Convex custom auth. Add WorkOS later if more identity providers are needed.
- AI: Anthropic (current provider) with prompt caching; small model for summaries, larger model for Q&A.
- If Convex query limits block large analytics, add a Postgres read replica (Supabase or Azure Postgres) for rollups and Q&A SQL. Decide by 18 Dec based on load test.

## 8. Key engineering challenges

1. Attribution accuracy. Multitaskers sit near 60% today. Approach: assignments as priors, org rules, title and domain matching, calendar and email participants, then a per-org learned layer from corrections. Unattributed beats wrong: confidence threshold plus an employee confirm queue. Measure with FR-36 and a labelled pilot week.
2. Q&A over activity data. Use a tool-calling SQL agent over rollups and blocks, not pure RAG: the model picks from safe, parameterised query tools (time by person, by project, by app, list blocks) with org and scope injected server-side. Use embeddings only for fuzzy lookup of titles and summaries. Every number comes from a query result.
3. Cost. Summaries run on rollups, not raw blocks, batched nightly. Cache prompts per org. Cap Q&A per admin per day. Track AI spend per org (reuse `aiSpendGuardrails`).
4. Sync at scale and correctness. Idempotent upserts by id and revision, server-side rollups, backfill on first sign-in limited to 30 days.
5. Agent footprint and deployment. Signed MSIX through Intune, silent updates, no admin rights needed.

## 9. Approach strategy

### Workstreams

| Workstream | Scope | Owner |
|---|---|---|
| A. Identity and org | Entra SSO desktop and web, orgs, teams, roles, audit | TBD |
| B. Agent sync | Org mode in desktop, contract v3, ingest API, presence | TBD |
| C. Admin dashboard | Overview, per-employee breakdowns, filters, exports | TBD |
| D. Attribution | Cloud client and project model, assignments, rules sync, confirm queue, accuracy report | Tonny |
| E. Timesheets and Odoo | Draft, submit, approve, Excel, Odoo push | TBD |
| F. AI | Summaries, digests, Q&A agent, cost controls | TBD |
| G. Release | Signing, MSIX and Intune, onboarding, pilot support | TBD |

### Milestones

| Milestone | Date | Done when |
|---|---|---|
| M0 Spec and design | Fri 4 Dec | This SRS accepted, Figma for dashboard and agent org mode, Entra app registered |
| M1 Sign-in and sync | Fri 11 Dec | A test tenant user signs in on desktop and web, blocks reach Convex |
| M2 Dashboard MVP | Fri 18 Dec | Admin sees overview and per-employee breakdowns with filters; load test done |
| M3 Timesheets and projects | Thu 24 Dec | Projects assigned, blocks attributed, timesheet drafted, submitted, approved, exported |
| Public beta | Tue 29 Dec | Andersen pilot (10 to 15 users) live, waitlist teams invited |
| M4 AI | Fri 15 Jan | Summaries, weekly digest and Q&A live for pilot admins |
| M5 Odoo and hardening | Fri 22 Jan | Odoo push, Intune rollout, accuracy report, fixes from beta |
| General launch | Tue 26 Jan | Firm-wide at Andersen, self-serve sign-up for teams |

### First 2 weeks of tickets (27 Nov to 11 Dec)

| # | Ticket | Stream | Due |
|---|---|---|---|
| T-01 | Register multi-tenant Entra app (dev and prod), redirect URIs for desktop loopback and web | A | 30 Nov |
| T-02 | Convex org schema: orgs, members, teams, team_members, devices, audit_log | A | 2 Dec |
| T-03 | Entra OIDC on web: sign-in, token validation in Convex custom auth, domain auto-join | A | 4 Dec |
| T-04 | Entra OIDC on desktop: system browser plus PKCE, token storage in OS keychain, silent refresh | A | 8 Dec |
| T-05 | Define remote contract v3 for org blocks, presence and config pull, with contract tests | B | 2 Dec |
| T-06 | Ingest HTTP actions: upsert blocks by id and revision, heartbeat, config endpoint, auth and scope checks | B | 7 Dec |
| T-07 | Desktop org-mode sync module: queue, 15-minute schedule, retry, 30-day backfill | B | 10 Dec |
| T-08 | Daily rollups scheduled function (member, date, project, seconds) | C | 9 Dec |
| T-09 | Figma: admin overview, per-employee view, timesheet review, agent sign-in and "what my admin sees" | C | 4 Dec |
| T-10 | Dashboard shell in `apps/web/app/(org)`: nav, role guard, team and date filters | C | 9 Dec |
| T-11 | Per-employee breakdown page from rollups and blocks | C | 11 Dec |
| T-12 | Cloud clients, projects, assignments tables plus admin CRUD UI | D | 8 Dec |
| T-13 | Sync org clients, projects, assignments and rules to the desktop attribution pipeline | D | 11 Dec |
| T-14 | Labelled pilot dataset: 1 week from 3 volunteers for attribution accuracy baseline | D | 11 Dec |
| T-15 | Timesheet data model and draft generator from attributed blocks (backend only) | E | 11 Dec |
| T-16 | Windows signing certificate and Intune deployment test of the MSIX | G | 11 Dec |
| T-17 | Update privacy spec and in-app disclosure for org mode per FR-18 | G | 4 Dec |
| T-18 | Load test harness: 500 synthetic users, 3 months of blocks | C | 11 Dec |

## 10. Open questions

1. Data residency: is Convex EU acceptable for Andersen for the pilot, or is an Azure region required before launch?
2. Pricing for Teams and Enterprise, and terms for the Andersen pilot.
3. Windows only for January, or macOS too?
4. Should employees be able to pause tracking, and does a pause show to admins?
5. Odoo version and access at Andersen (Online or self-hosted, API user).
6. Who staffs workstreams A, B, C, E, F and G?
7. Timesheet granularity: hours rounded to 0.25 or exact minutes?

### Staff and weeks

The owner can choose HR in Settings → Access. This replaces dashboard grants and other powers. HR and owners can see names, work emails, whether a device has checked in, which weeks have been sent and total submitted or approved hours. The missing list compares current staff against the selected week, without inferring when they joined. No individual activity, clients, apps, notes or lines are included. HR can add staff without assigning access, deactivate them and restore them. Owners manage privileged accounts, assignments and roles.
