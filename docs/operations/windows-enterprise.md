# Windows Enterprise pilot

Daylens Enterprise is an unsigned per-user x64 installer. It installs `Daylens Enterprise.exe` in `%LOCALAPPDATA%\Programs\daylens-enterprise` with app ID `com.daylens.enterprise`. It uses `%APPDATA%\Daylens V2 Shell Enterprise` and keeps each work account in a separate member folder. It can coexist with the [personal Store app](windows-store.md). A hosted build updates itself from the firm's dashboard. Nothing is recorded until the person presses Start Daylens on the last welcome page.

## Build a desktop installer for a hosted server

For a hosted pilot with monitoring, set the GitHub Actions repository secrets `DAYLENS_WEB_URL`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` and `NEXT_PUBLIC_SENTRY_DSN` to the dashboard’s public settings. All five are readable in the installer. Never include a server key or database URL.

Run **Hosted Windows pilot** (Actions › Hosted Windows pilot › Run workflow, from `main`). It fails, after installing dependencies and before packaging, unless the Clerk key is valid, the web address is an HTTPS origin and the PostHog pair and Sentry DSN are valid, so a hosted installer always carries monitoring. It then checks the packaged settings and release safeguards before and after installation, and uninstalls the app. Download `windows-enterprise-x64-pilot` within one day. The artifact is accessible to readers of this public repository. For loopback, use the [local pilot](#local-windows-pilot) instead.

### Hosted pilot, in order

The installer carries the dashboard's address and Clerk key, so the dashboard comes first.

1. Create a Postgres 16 or later database in the region the firm agreed to and run `npm run db:migrate` against it from `v2/web`. Use the server's direct connection, not a connection pooler, for migrations and backups, which need a plain session.
2. In Clerk, use an instance for the dashboard's HTTPS origin: email codes on, sign-ups restricted to provisioned users, the Native API on and `daylens://app` allowed.
3. Deploy the dashboard ([Railway steps](../../v2/web/README.md#deploy-the-dashboard-on-railway), or any host that runs `v2/web/Dockerfile`) with `DATABASE_URL`, `DAYLENS_WEB_URL`, both Clerk keys, `ODOO_KEY_SECRET` and the same `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` and `NEXT_PUBLIC_SENTRY_DSN` as the installer, so the web and server checks below have somewhere to report. Open `/sign-in`.
4. Set up the firm from one private file with `db:set-up-firm`, or only the firm and its owner with `db:create-org`, a dry run first ([Set up a firm](../../v2/web/README.md#set-up-a-firm)).
5. Set the five repository secrets above and run **Hosted Windows pilot**.
6. Install on a Windows 11 PC, sign in as the owner and run the [analytics](#before-go-live) and [error report](#enterprise-error-reports) checks with invented data.
7. Schedule `db:prune -- --apply` daily and `db:backup`, and `db:sync-leave` daily if the firm brings in leave from Odoo. Until `db:prune` runs, nothing older than the retention setting is deleted.
8. [Publish the installer](#publish-it-to-the-firm), add the staff in Directory, then send them `<dashboard address>/start`.

### Build on a Windows PC

Use Windows x64 with Node 24, the .NET 10 SDK and the native build tools for SQLite. From `v2/` in PowerShell 7, set the two **public** values for the intended environment. Keep the Clerk secret on the server. The Windows installer ignores the web app’s local environment file.

```powershell
$env:VITE_DAYLENS_ENTERPRISE = '1'
$env:DAYLENS_WEB_URL = '<bare HTTPS origin of the Daylens web app>'
$env:NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = '<Clerk publishable key>'
npm ci && npm run build:sqlite
npm run app:package -- --dir && node app/package/checkRelease.ts && npm run app:package -- --prepackaged
```

Keep the same environment through all three packaging steps. The last step wraps the checked folder in `build/enterprise/Daylens-Enterprise-pilot-<version>-win-x64.exe`. The installer opens Daylens when it finishes. Sign-in needs a provisioned work email on the configured server.

For a hosted build, leave `DAYLENS_LOCAL_DASHBOARD` unset. If either public value is missing, both are left blank. The output is labelled `unconfigured-test` and cannot sign in.

Packaging does not sign or publish. Keep these builds out of public releases: personal Daylens looks there for its own updates.

## Publish it to the firm

People get Daylens from `<dashboard address>/start`, and installed copies update from the same place. Both need a private S3-compatible bucket, such as a Railway bucket beside the dashboard. The dashboard checks that the person or the app belongs to a firm, then gives a link to the file that works for five minutes. The bucket itself stays closed.

1. Create a private bucket, and set `INSTALLER_BUCKET_ENDPOINT`, `INSTALLER_BUCKET`, `INSTALLER_BUCKET_REGION`, `INSTALLER_BUCKET_KEY_ID` and `INSTALLER_BUCKET_SECRET` on the dashboard. The bucket must answer at `<name>.<endpoint host>`.
2. Raise `version` in `v2/package.json` before building, and write what's new for it in `v2/app/whatsNew.json`. An installed copy takes only a higher version, and a version without those lines can't be published.
3. Test the installer from **Hosted Windows pilot**. On the release Mac, [sign its manifest](mac-enterprise.md#let-personal-daylens-install-enterprise) and keep it beside the installer. An unsigned manifest disables installation from personal Daylens.
4. After approval to deploy, publish that exact file from `v2/` with the same five settings using `node app/package/publishEnterprise.ts <Daylens-Enterprise-pilot-<version>-win-x64.exe>`. It uploads the file, reads it back, compares the two, and only then makes it the newest. It prints the SHA-256 to give IT.
5. Open `/start` on a Windows computer and download it.

Daylens asks the dashboard for a newer version ten seconds after sign-in and every four hours. It downloads in the background, carries on from where a lost connection left it, and refuses a file whose SHA-512 differs from the one the dashboard gave. It says once what's new, and installs when Daylens quits, or at once from that message, Settings › General or the tray. To stop a bad version, publish the previous file again: nobody new gets the bad one, but whoever has it keeps it until a higher version is published.

Installers made before 27 December 2026 have no updater. Install the current one over them once: the record, the sign-in and the settings stay.

## Looking after the laptops

| What someone says | What it is | What to do |
|---|---|---|
| Windows blocked it, with no Run anyway | Smart App Control is on, or the firm’s own policy allows only known apps. Neither can let one unsigned app through from that box | The firm’s IT decides: turn Smart App Control off in Windows Security › App & browser control, allow the installer by its SHA-256 in the policy, or wait for a signed installer. Try it on one of the firm’s laptops first |
| The antivirus removed or held Daylens | An unsigned app that watches the window in front | Allow the installer by its SHA-256 and the folder `%LOCALAPPDATA%\Programs\daylens-enterprise` |
| “It asks for an administrator” | Not Daylens: it installs for one person | Check that they opened the file from `/start` |
| “Daylens can’t save what it records” | Usually the disk is full. A little waits in memory, then is lost | Free some space. The message goes by itself |
| Hours missing after lunch or overnight | Asleep, locked or away isn’t work | Add an entry in My timesheet |
| “Offline” in Settings › Account | No way to the dashboard | Work is kept and sent later. A firewall must allow the dashboard, Clerk and the installer bucket over HTTPS |
| A new laptop | The record stays on the old one | Install from `/start` and sign in. Weeks already sent, and work already matched to clients, are on the dashboard |
| Someone leaves | | Deactivate them in Settings › Members. Daylens signs them out when it next reaches the dashboard. Their record stays on the laptop until `%APPDATA%\Daylens V2 Shell Enterprise` is deleted |
| Uninstalling | The app, its shortcuts and its startup entry go. The record stays, so installing again carries on | Delete that same folder to remove the record too |

Settings › General names the version, which a report of a fault should give.

## Local Windows pilot

### Start the local dashboard

Use one trusted Windows x64 PC for the dashboard and desktop pilot. The dashboard runs on this PC without a hosting subscription. It needs Clerk and a PostgreSQL database. Other PCs and phones cannot reach this loopback server. Never distribute the server credentials to employee machines.

1. In GitHub Actions, open the successful **Web** run for the chosen commit, download `daylens-dashboard-windows-x64` (kept for 7 days) and extract the whole archive. Web runs only when `v2/web`, its shared files or its workflow change, and its artifact expires after 7 days; if none is left, build it yourself. It includes Node. To build it yourself on Windows x64 with Node 24, run `npm ci` then `npm run package:local` from `v2/web/`. The output is `v2/web/.next/dashboard/`.
2. Use a [migrated development database](../../v2/web/README.md) with a provisioned member whose Clerk user ID and verified primary email match; `db:create-org` makes the owner and their Clerk user ([Set up a firm](../../v2/web/README.md#set-up-a-firm)). In the Clerk development instance, enable email codes and the Native API for `daylens://app`. The launcher accepts only Clerk test keys and a `localhost` address.
3. In the trusted Windows user's profile, create `%LOCALAPPDATA%\Daylens Dashboard\.env`. Keep this file private, outside the extracted folder. Replace the placeholders below.
4. Double-click `Daylens Dashboard.cmd`. The dashboard opens in a Microsoft Edge app window. If Edge is unavailable, open the local address printed in the console. Keep that console open while using Daylens. Press Ctrl+C in it to stop the server.

```dotenv
DAYLENS_WEB_URL=http://localhost:3000
DATABASE_URL=postgresql://<development connection>
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_<publishable key>
CLERK_SECRET_KEY=sk_test_<secret key>
ODOO_KEY_SECRET=<32 random bytes in base64, only to connect Odoo>
```

The dashboard runs in production mode with the sample account picker disabled. Sign in with a work email and the code from Clerk. If the port is busy, close the program using it before starting the dashboard. Use `localhost` and the same port in both apps. An IP address changes the sign-in origin.

### Connect the desktop

1. Launch the extracted dashboard with `Daylens Dashboard.cmd` first. Once the sign-in page responds, the launcher writes `%LOCALAPPDATA%\Daylens Dashboard\desktop.json` with the local address, Clerk publishable key and any valid public telemetry settings you enabled. Leave the console running.
2. In GitHub Actions, open the successful **E2E** run for the same commit and download `windows-enterprise-x64-local` (kept for 7 days). Extract the archive and run `Daylens-Enterprise-local-<version>-win-x64.exe` on the same PC under the same Windows account.
3. Open Daylens Enterprise from Start. Sign in with the provisioned work email and the code sent by Clerk. If the dashboard settings change, restart the dashboard first and then the desktop app.

To update, update the dashboard first: run `npm run db:migrate` against its database from the new commit's `v2/web`, start the new dashboard, then install the desktop from the same commit. An older dashboard can refuse fields a newer desktop sends, such as who attributed each block; the desktop then shows sync as offline and keeps its queue until the dashboard catches up.

The local installer uses `DAYLENS_LOCAL_DASHBOARD=1` at build time. It reads the public connection file at launch. The dashboard keeps the database URL, the Clerk secret and the Odoo key secret private. Both apps start with telemetry off unless you enable it below.

## Signing

The installer and the app inside it are not signed. Windows SmartScreen shows “Windows protected your PC” on first run, with the publisher unknown; **More info › Run anyway** continues. `v2/app/package/build.ts` turns executable signing off for the pilot, and there is no signing workflow or certificate. Signing needs an Authenticode certificate, which is the maintainer's to buy. Give IT the installer's hash (`Get-FileHash <installer>`) so it can allow the file by hash.

## Enterprise analytics

Analytics are off by default. For the local pilot, set both public variables in the dashboard’s private `.env`. Restart the dashboard and then the desktop app. For a hosted desktop build, set them at build time. Use separate projects for testing and production.

- `NEXT_PUBLIC_POSTHOG_KEY` is the public project token beginning with `phc_`. Never use a personal API key.
- `NEXT_PUBLIC_POSTHOG_HOST` is the project’s ingestion origin, either `https://eu.i.posthog.com` or `https://us.i.posthog.com`, without a trailing slash.

A missing or invalid pair disables delivery. Only hosted desktop builds require a new installer to change these settings.

### Before go-live

Use a provisioned test account and invented data. Verify the [capture requests](https://posthog.com/docs/api/capture) in PostHog’s live events for the intended project. Check each source and the [privacy boundary](../privacy-and-security.md#where-data-lives-and-what-can-leave-the-computer). Only the event, source, temporary ID, timestamp, privacy controls and numeric Ask usage belong in the payload alongside the public token.

1. Build the way in from `installed` (once for each computer), `signed_in` (by browser or email code), `welcome_completed`, `first_hour_recorded` (once for each person on a computer), then the server’s `week_submitted` and `week_approved`. For email codes alone, use `code_requested`, `code_sent` and `code_verified`. Versions before 2.0.0-beta.4 also sent `welcome_calendar`, `welcome_capture` and `welcome_ask`, one for each page they had. Check the first three on web too. A refused attempt emits `sign_in_failed`.
2. Check `sync_succeeded` and `sync_failed` on changes of sync outcome. Block only the sync endpoint to reproduce failure. Confirm recovery. `ask_requested` counts each Chat question sent or asked again, with nothing of the question.
3. Check web `reports_opened`, `reports_asked` and `report_exported`. Check server `member_provisioned`, `directory_updated`, `week_submitted`, `week_approved`, `week_returned` and `week_reopened` on committed actions. A bulk approval counts once.
4. Block PostHog and confirm sign-in, work and submissions still succeed. Offline events can be lost. The desktop launch, Ask process, browser page and each server write have separate random IDs. Use event counts for totals and limit funnels to one visit.

## Enterprise error reports

Sentry is independent of PostHog and off by default. Set `NEXT_PUBLIC_SENTRY_DSN` to the public Sentry Cloud project DSN in the dashboard’s private `.env` or in the hosted desktop build environment. Use dedicated test and production projects, disable IP storage in Sentry and check the event quota before enabling delivery. After changing it for the local pilot, restart the dashboard and then the desktop app. For a hosted desktop build, replace the installer.

Reports use [Sentry envelopes](https://develop.sentry.dev/sdk/foundations/envelopes/) with fixed categories, an event ID and time, and the desktop version when available. Process exits include a known reason. Each reporter sends at most one event per category per minute. Delivery is best effort. An abrupt main-process or machine shutdown can leave no report. A stopped native helper is a health signal and does not prove a crash.

Before go-live, use an isolated Windows test build and web deployment with invented data. Verify a synthetic renderer error, a test renderer crash and a failed server action reach the intended project. Check the raw events for the expected category and absence of request data, staff details, stack frames, attachments and memory dumps. Block Sentry and confirm the original error handling still works.

## Client attribution

The reader uses the member’s current assignments. A repeated service name needs a matching client or unique project clue. Conflicting clues stay unassigned. Two consistent, explicit corrections of separate hours can fill a missing project on later repeats of the same title in the same app and site. The current evidence must independently identify the same client. A repeated title alone cannot establish a client. Hours with mixed titles do not teach a rule. The evidence stays local and follows undo, deletion and retention. Check reused templates when an engagement changes hands.

Run `node tools/evalAttribution.ts` from `v2/`. The fixed fixture uses 40 invented staff over four working weeks. Six corrections per person in the first two weeks teach three recurring titles. The same last two weeks run with and without corrections, including two new engagements per person, shared services, missing titles, conflicting names and misleading templates. Only the scorer sees the answer key. Precision counts correct client minutes among assigned minutes. Coverage counts assigned minutes among all foreground minutes, including internal work. Wrong-client minutes per employee-day divide all incorrect assignments by 400. Attribution makes no model calls. This measures a synthetic mix and cannot establish a pilot accuracy rate.
