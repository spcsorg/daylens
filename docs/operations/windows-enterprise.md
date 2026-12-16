# Windows Enterprise pilot

Daylens Enterprise is an unsigned per-user x64 installer for internal testing. It installs `Daylens Enterprise.exe` in `%LOCALAPPDATA%\Programs\daylens-enterprise` with app ID `com.daylens.enterprise`. It uses `%APPDATA%\Daylens V2 Shell Enterprise` and keeps each work account in a separate member folder. It can coexist with the [personal Store app](windows-store.md). Updates are manual.

## Build and verify

Use Windows x64 with Node 24, the .NET 10 SDK and the native build tools for SQLite. From `v2/` in PowerShell 7, set the two **public** values for the intended environment. Keep the Clerk secret on the server. The Windows installer ignores the web app’s local environment file.

```powershell
$env:VITE_DAYLENS_ENTERPRISE = '1'
$env:DAYLENS_WEB_URL = '<bare HTTPS origin of the Daylens web app>'
$env:NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = '<Clerk publishable key>'
npm ci && npm run build:sqlite
npm run app:package -- --dir && node app/package/checkRelease.ts && npm run app:package -- --prepackaged
```

Keep the same environment through all three packaging steps. The last step wraps the checked folder in `build/enterprise/Daylens-Enterprise-pilot-<version>-win-x64.exe`. The installer leaves the app closed. Open Daylens Enterprise from Start. Sign-in needs a provisioned work email on the configured server.

If either public value is missing, both are left blank. The output is labelled `unconfigured-test` and cannot sign in. CI builds only this version. It installs silently, checks the installed app under a temporary home with the native capture helper, then uninstalls it. The `windows-enterprise-x64-unconfigured-test` artifact stays in Actions for seven days.

Packaging does not sign or publish. Keep these builds out of public releases.

## Local Windows pilot

Run the [web app](../../v2/web/README.md) on the same PC with a development database. Set `DAYLENS_WEB_URL=http://localhost:3000` and the Clerk development key pair on the server. Leave `DAYLENS_DEV_SIGN_IN`, PostHog and Sentry unset. From `v2/web/`, start it with `npm run dev -- --hostname localhost --port 3000`. Keep it running while testing.

Use `localhost` consistently for the server, browser and desktop so Clerk’s development redirects work.

Enable email codes and the Native API for `daylens://app` in Clerk. Provision an active sample member with the matching Clerk user ID and verified primary email. Sign-in still contacts Clerk.

In a separate PowerShell window, use the build steps above with `$env:DAYLENS_WEB_URL = 'http://localhost:3000'` and the matching `pk_test_` publishable key. Leave telemetry unset here too. HTTP requires a bare loopback origin on `127.0.0.1`, `localhost` or `[::1]`. The private installer is `build/enterprise/Daylens-Enterprise-local-<version>-win-x64.exe`.

## Enterprise analytics

Analytics are off by default. Set both public variables in the Windows build environment and the Vercel build environment for `v2/web`. Use separate projects for testing and production.

- `NEXT_PUBLIC_POSTHOG_KEY` is the public project token beginning with `phc_`. Never use a personal API key.
- `NEXT_PUBLIC_POSTHOG_HOST` is the project’s ingestion origin, either `https://eu.i.posthog.com` or `https://us.i.posthog.com`, without a trailing slash.

Keep the variables set through packaging and verification. A missing or invalid pair disables delivery. To disable later, remove both and rebuild and replace the web and desktop deployments. Installed copies retain their original settings until replaced.

### Before go-live

Use a provisioned test account and invented data. Verify the [capture requests](https://posthog.com/docs/api/capture) in PostHog’s live events for the intended project. Check each source and the [privacy boundary](../privacy-and-security.md#where-data-lives-and-what-can-leave-the-computer). Only the event, source, temporary ID, timestamp, privacy controls and numeric Ask usage belong in the payload alongside the public token.

1. Build a desktop funnel from `code_requested`, `code_sent`, `code_verified`, `welcome_calendar`, `welcome_capture`, `welcome_ask` and `welcome_completed`. The middle three record Continue. Check the first three on web too. A refused attempt emits `sign_in_failed`.
2. Check `sync_succeeded` and `sync_failed` on changes of sync outcome. Block only the sync endpoint to reproduce failure. Confirm recovery. Ask Daylens emits `ask_requested` even for a cache hit. Only a usage ledger entry emits `ask_usage` with `input_tokens`, `output_tokens` and `cost_micro_usd`. Cost uses the ledger’s rates and may differ from the invoice.
3. Check web `reports_opened`, `reports_asked` and `report_exported`. Check server `member_provisioned`, `directory_updated`, `week_submitted`, `week_approved`, `week_returned` and `week_reopened` on committed actions. A bulk approval counts once.
4. Block PostHog and confirm sign-in, work and submissions still succeed. Offline events can be lost. The desktop launch, Ask process, browser page and each server write have separate random IDs. Use event counts for totals and limit funnels to one visit.

## Enterprise error reports

Sentry is independent of PostHog and off by default. Set `NEXT_PUBLIC_SENTRY_DSN` to the public Sentry Cloud project DSN in each build environment. Use dedicated test and production projects, disable IP storage in Sentry and check the event quota before enabling delivery. Keep the value unchanged through Windows packaging and verification. Remove it and replace the builds to disable delivery.

Reports use [Sentry envelopes](https://develop.sentry.dev/sdk/foundations/envelopes/) with fixed categories, an event ID and time, and the desktop version when available. Process exits include a known reason. Each reporter sends at most one event per category per minute. Delivery is best effort. An abrupt main-process or machine shutdown can leave no report. A stopped native helper is a health signal and does not prove a crash.

Before go-live, use an isolated Windows test build and web deployment with invented data. Verify a synthetic renderer error, a test renderer crash and a failed server action reach the intended project. Check the raw events for the expected category and absence of request data, staff details, stack frames, attachments and memory dumps. Block Sentry and confirm the original error handling still works.

## Client attribution

The reader uses the member’s current assignments. A repeated service name needs a matching client or unique project clue. Conflicting clues stay unassigned. Two consistent, explicit corrections of separate hours can fill a missing project on later repeats of the same title in the same app and site. The current evidence must independently identify the same client. A repeated title alone cannot establish a client. Hours with mixed titles do not teach a rule. The evidence stays local and follows undo, deletion and retention. Check reused templates when an engagement changes hands.

Run `node tools/evalAttribution.ts` from `v2/`. The fixed fixture uses 40 invented staff over four working weeks. Six corrections per person in the first two weeks teach three recurring titles. The same last two weeks run with and without corrections, including two new engagements per person, shared services, missing titles, conflicting names and misleading templates. Only the scorer sees the answer key. Precision counts correct client minutes among assigned minutes. Coverage counts assigned minutes among all foreground minutes, including internal work. Wrong-client minutes per employee-day divide all incorrect assignments by 400. Attribution makes no model calls. This measures a synthetic mix and cannot establish a pilot accuracy rate.
