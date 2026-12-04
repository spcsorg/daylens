# Daylens org API, v1

The contract between the Daylens desktop app (org mode) and the enterprise web app (`v2/web`). The org-server thread owns this file; changes are announced in the enterprise handoff's `status/org-server.md` with a line starting CONTRACT CHANGE.

All endpoints are under `/api/org/v1`, JSON in and out, HTTPS in production. Errors are `{ "error": "<code>", "message": "<a sentence a person can read>" }` with 401 `signed_out` (token missing, revoked or expired), 403 `deactivated` (member deactivated) or `not_in_org`, 409 `conflict` (stale version, wrong timesheet state), 413 `too_many`, 422 `invalid` (with `fields`, a map from field name to what is wrong with it), 429 `slow_down` (with `retryAfter` seconds), 5xx `unavailable`. The app shows each one in words and never fails silently.

## Connecting a computer (OAuth 2.0 authorization code with PKCE over a loopback redirect, RFC 8252)

1. The app starts a one-shot listener on `http://127.0.0.1:<random port>/callback` and opens the system browser to
   `GET {base}/connect?redirect_uri=<that URL>&code_challenge=<S256>&code_challenge_method=S256&state=<random>&device_name=<computer name>&platform=windows|macos|linux&app_version=<semver>`.
2. The web app signs the person in with Microsoft (Entra ID) if they aren't, finds their org by tenant and their member row by object ID or, on first sign-in, by email, and shows "Connect this computer to <Org>?" with what the org will see and a "See exactly what's shared" list. Connect redirects to `redirect_uri?code=<one-time, 60 s>&state=<state>`. Cancel redirects with `error=access_denied`. No org or no member row shows why, with a link that redirects with `error=not_in_org`; a deactivated member gets `error=deactivated` the same way. A link that is not exactly this shape (a non-loopback redirect, a plain code challenge) is refused outright, and nothing is sent to it.
3. The app posts `POST /api/org/v1/token` `{ code, code_verifier, redirect_uri }` and gets `{ token, deviceId, org: { id, name, shortName }, member: { id, name, email } }`. The token is opaque, 256-bit random, stored by the server only as a SHA-256 hash, valid until revoked. The app keeps it in `safeStorage`. A code works once, expires in 60 seconds, and a wrong verifier, wrong redirect URI or expired code is a 422 `invalid` that says to sign in again.
4. `DELETE /api/org/v1/device` revokes the token (Sign out in the app) and returns 204. Admins can revoke a device from the person's page; the computer's next call returns 401 `signed_out`.

All other calls send `Authorization: Bearer <token>`.

## Reading the org

`GET /api/org/v1/me` returns
```json
{
  "org": { "id": "", "name": "", "shortName": "", "policy": { "timeZone": "Africa/Kigali", "coreStart": 480, "coreEnd": 1020, "workingDays": [1,2,3,4,5] } },
  "member": { "id": "", "name": "", "email": "", "role": "employee" },
  "sharing": { "titles": "full" },
  "projects": [ { "id": "", "code": "", "name": "", "billable": true, "keywords": [], "client": { "id": "", "name": "", "code": "", "aliases": [], "domains": [], "emailDomains": [] } } ],
  "timesheetDeadline": { "weekday": 5, "minutes": 1080 }
}
```
`projects` are the active projects assigned to the member or one of their teams on today's date in the org's time zone, plus every active internal (non-billable) project. `sharing.titles` is `"full"` or `"minimised"`; minimised means the app uploads no window titles or page titles, only app, site domain, label and project. (The server also drops any title that arrives while sharing is minimised.) `coreStart`, `coreEnd` and `minutes` are minutes after midnight, `workingDays` and `weekday` are ISO weekdays (Monday is 1). The app refreshes `me` at start, every 30 minutes and after any 409.

## Presence

`POST /api/org/v1/heartbeat` `{ appVersion, platform, at }` returns 204 and sets the device's `lastSeenAt`. The app sends it once a minute while capture is running and not paused. "Active now" on the dashboard is a heartbeat in the last 5 minutes.

## Activity

`PUT /api/org/v1/blocks` `{ "blocks": [Block, ...] }`, at most 500 per call, returns `{ "accepted": n, "stale": n }`.

```json
{ "id": "<stable, made by the app, unique among the member's blocks>", "revision": 3, "start": "ISO-8601 with offset", "end": "ISO-8601 with offset",
  "kind": "work|idle|away", "label": "Budget review for Lakeview", "summary": "one or two sentences in Daylens's voice, or null",
  "app": "Excel", "title": "window or page title, or null when minimised", "siteDomain": "example.com or null",
  "projectId": "uuid or null", "confidence": 0.0, "evidence": ["keyword:LKB", "domain:lakeview.example"], "deleted": false }
```
- Upsert by `id` within the member: a block replaces the stored one only when its `revision` is higher; otherwise it counts as stale. The same request twice changes nothing. Ids stay the same when a computer reconnects, so a fresh install re-uploading its queue replaces what the old connection sent instead of duplicating it.
- `deleted: true` blanks the stored block's label, summary, app, title, site, project, confidence and evidence and drops it from every total. A deletion in the app reaches the server on the next upload.
- Blocks never overlap within a device. Each is at most one hour and never crosses a local midnight in the org's time zone. The server refuses ones that do with 422 `invalid`, naming the block.
- A `projectId` must come from the current `/me` list, or the upload is refused with 422 naming the block.
- The server rebuilds `daily_rollups` for every member-day a call touched, including days a replaced block used to span, in the same transaction.
- The app uploads only what `docs/privacy-and-security.md` and the "What's shared" screen say is shared. Nothing from excluded apps or sites, private windows, paused time, or anything deleted before upload. Never keystrokes, screen content, screenshots, audio, file contents or browser history.
- The app keeps an upload queue on disk, retries with backoff, and uploads from the start of the day it joined, never earlier.

## Timesheets

A timesheet is per member and week. `version` starts at 1 and bumps on every change to the timesheet or its lines; every write names the version the app last saw, and a mismatch is a 409 the app answers by re-reading.

- `GET /api/org/v1/timesheets/{weekStart}` (a Monday, `YYYY-MM-DD`) returns `{ status: "missing|draft|submitted|approved|rejected", version, reviewNote, submittedAt, lines: [{ date, projectId, hours, description }] }`. A week with no timesheet is `status: "missing"`, `version: 0`, `reviewNote: null`, `submittedAt: null`, `lines: []`.
- `PUT /api/org/v1/timesheets/{weekStart}` `{ version, lines, submit }` saves the draft and, with `submit: true`, submits it, and returns the timesheet in the same shape as GET. Hours are quarter hours, more than 0 and at most 24 a line and a day, each line's date in the week, no two lines for the same project and day, every project from the current `/me` list. Refused with 409 when the stored version differs, when the timesheet is submitted (take it back first) or approved (locked; an admin reopens it). A rejected (sent back) timesheet keeps its `reviewNote` while it is edited, until it is submitted again, and can be edited and submitted again. Submitting an empty week is a 422.
- `POST /api/org/v1/timesheets/{weekStart}/take-back` `{ version }` moves submitted back to draft while nobody has approved it, and returns the timesheet.
- Every write adds its `audit_log` row (`timesheet.submitted`, `timesheet.taken_back`, `device.connected`, `device.revoked`, `blocks.uploaded` once per call) in the same transaction.

## Isolation
Desktop calls run as `daylens_app` with `app.member_id` set for the transaction (never `app.admin_id`, so a person who is also an admin gets no admin reach from their computer). Row-level security policies let a member read their own row, their org, their teams and assignments, and the projects they can log time to, and write only their own devices, blocks, rollups and timesheets in draft or submitted state, and timesheet lines only while the sheet is a draft. A deactivated member reads and writes nothing. Tests prove a member can't read or write another member's blocks or timesheets, through the module or with raw SQL under RLS.
