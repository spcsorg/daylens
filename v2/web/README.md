# Daylens Enterprise admin

The admin dashboard for firms: Overview, People, with each person's day, week and month, Clients with their projects and who works on them, Timesheets, where admins approve, send back and reopen them, Attendance and leave, where admins see the days worked and record leave, and Settings, where an owner sets the firm's policy and people's roles. People, Timesheets and Attendance each export to Excel and CSV. Design and decisions: [System design](../../docs/system-design.md#enterprise-admin-dashboard-and-org-database).

## Run it locally

You need Node 24 or later and a stock Postgres 16+ server. Docker is the quickest:

```sh
docker run -d --name daylens-pg -e POSTGRES_USER=daylens -e POSTGRES_PASSWORD=daylens -e POSTGRES_DB=daylens -p 54329:5432 postgres:17
export DATABASE_URL=postgres://daylens:daylens@localhost:54329/daylens
npm ci
npm run db:migrate
npm run db:seed
DAYLENS_DEV_SIGN_IN=1 npm run dev
```

Open http://localhost:3000, pick Paul Mwangi (owner, whole firm) or Diane Ingabire (admin of Audit and Tax). "Active now" counts work from the last 20 minutes, so run `npm run db:seed` again to bring the invented firm back to the present. The seed replaces every firm in the database, so it stops without changing anything if the database holds a firm other than the invented one.

| Variable | What it does |
|---|---|
| `DATABASE_URL` | Postgres connection string. The only database setting. |
| `DAYLENS_DEV_SIGN_IN` | `1` enables sample members only outside production when neither Clerk key is configured. |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Public key for the same Clerk instance as the desktop app. The standalone server reads this at launch. |
| `CLERK_SECRET_KEY` | Server-only key for that instance. |
| `ODOO_KEY_SECRET` | Server-only. 32 random bytes in base64 (`openssl rand -base64 32`) that encrypt the firm's Odoo API key. Needed to save or use an Odoo connection, and by `db:migrate` if an older key is stored unencrypted. Use the same value wherever the server and `db:migrate` run, and back it up separately from the database backups, in a secrets manager. Without it, a saved key can't be read and an owner has to paste it again. To change it, see [Rotate the Odoo key secret](#rotate-the-odoo-key-secret). |
| `DAYLENS_WEB_URL` | Trusted origin for web sessions and for Claude, such as `https://work.example.com` or `http://localhost:3000` for development. |
| `DAYLENS_SUMMARY_PROVIDER` | Server-only. `anthropic` turns on AI rewrites of a person's week summary on My week. Unset, or any other value, keeps them off: summaries are written from the facts alone. What is sent: [privacy](../../docs/privacy-and-security.md#what-leaves-the-computer-today). |
| `DAYLENS_SUMMARY_API_KEY` | Server-only. The provider's API key. Rewrites stay off without it. Never logged. |
| `DAYLENS_SUMMARY_MODEL` | Optional. The model to ask; defaults to `claude-haiku-5-5`, sent with thinking off. Only `claude-haiku*` models are supported for now: others keep thinking on and will mostly time out and fall back to the facts text. A rewrite that fails the grounding check isn't asked for again until the facts change or the server restarts. |
| `DAYLENS_SUMMARY_BASE_URL` | For tests and a local stand-in provider only. Replaces `https://api.anthropic.com`; the key is sent to it. It must be https, or http on `localhost` or `127.0.0.1`, or rewrites stay off. Leave unset in deployments. |
| `DAYLENS_CHAT_API_KEY` | Server-only. The Anthropic API key Chat in Daylens Enterprise uses. Chat stays off without it, and for every firm without a [cap](#turn-on-chat-for-a-firm). Never logged. What is sent: [privacy](../../docs/privacy-and-security.md#what-leaves-the-computer-today). |
| `DAYLENS_CHAT_BASE_URL` | For tests and a local stand-in only, with the same rules as `DAYLENS_SUMMARY_BASE_URL`. Leave unset in deployments. |
| `INSTALLER_BUCKET_ENDPOINT`, `INSTALLER_BUCKET`, `INSTALLER_BUCKET_REGION`, `INSTALLER_BUCKET_KEY_ID`, `INSTALLER_BUCKET_SECRET` | Server-only. The private S3-compatible bucket that holds Daylens Enterprise, for `/start` and for its updates. Without them nobody can download it and no update is offered. See [Publish Daylens Enterprise](../../docs/operations/windows-enterprise.md#publish-it-to-the-firm). |
| `BACKUP_DIR` | Where `db:backup` writes, if no directory is passed. Defaults to `backups/`. |

For work sign-in, configure both keys and the web origin. Enable email codes in Clerk and restrict sign-ups to provisioned users. Daylens checks the active session, verified primary email and Clerk user ID against an existing active member. Only owners and admins can open the dashboard.

## Deploy the dashboard on Railway

Use `/v2` as the service root and `web/Dockerfile` as the Dockerfile path. To build the same image locally, run `docker build -f web/Dockerfile -t daylens-web .` from `v2/`. Only the web package installs dependencies. The standalone server listens on Railway’s `PORT`.

Set `DATABASE_URL` to the migrated staging database, `DAYLENS_WEB_URL` to the HTTPS origin, both Clerk keys and `ODOO_KEY_SECRET` on the service. When an update encrypts stored data, as the Odoo key change does, set the secret first, then run `db:migrate` with the same value, then deploy; Odoo is unavailable in between. Leave `DAYLENS_DEV_SIGN_IN` unset. To turn on AI rewrites of summaries, also set `DAYLENS_SUMMARY_PROVIDER` and `DAYLENS_SUMMARY_API_KEY`; they're off without them. To enable staging telemetry, set `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` and `NEXT_PUBLIC_SENTRY_DSN` there too. Keep all settings out of the image. Verify `/sign-in` and open Reports as a provisioned firm owner.

## Connect Claude

Anyone active in the firm adds Daylens to their own Claude: **Connect** beside Claude in Settings › Account in the app, beside Claude at the bottom of My week on the web, or Settings › Claude for owners and admins. Claude's page opens with Daylens filled in; they add it, sign in with their work email and press **Allow**. It then works in Claude on the web, on a phone, in the Claude app and in Claude Code. On a Claude Team or Enterprise plan, an owner of that plan adds Daylens once with the address `https://<the dashboard>/mcp`, and each person then connects it.

Claude answers at the person's own level, checked again on every question: staff about their own weeks, reviewers also about the weeks sent to them, directors and admins about their people and clients, HR about who has joined and sent a week, and owners about all of it. It can't enter, send or approve hours. It can ask a reviewer to send a week back, after the person says yes, and owners and admins who may add clients can have it send a list of clients to check. The audit log says when someone read about other people through Claude. Connections made before this keep only what they were allowed.

It needs `DAYLENS_WEB_URL` set to an address Claude's servers can reach over HTTPS, so it doesn't work with a dashboard on `localhost`; Claude Code on the same computer does. How it works: [System design](../../docs/system-design.md#enterprise-admin-dashboard-and-org-database).

## Turn on Chat for a firm

Chat starts off. For local use, an owner can choose **Claude** or **Codex** under Settings › Policy. **Claude Code first** uses a signed-in local account and lets someone without one choose whether to use the firm's service. **Firm-hosted Claude** uses the firm's service directly. Both hosted options need `DAYLENS_CHAT_API_KEY` on the server and positive monthly limits for the firm and each person. Never put this key in the app or its public build settings. The owner can set the limits themselves in Settings › Usage.

Only configure spending with the firm's approval. Use the following examples with the firm's `DATABASE_URL`. Amounts are US dollars.

```sh
npm run db:chat-cap                                                        # each firm's caps, and its cost this month
npm run db:chat-cap -- --name "Exact firm name" --firm 50 --person 5          # says what it would set
npm run db:chat-cap -- --name "Exact firm name" --firm 50 --person 5 --apply  # sets it
```

`--firm` is the most the whole firm can spend in a month and `--person` the most any one person can. Zero for either stops new hosted calls. If a provider may have charged for an interrupted answer, the reservation stays against the cap. The month follows the firm's own calendar.

## Set up a firm

To set up a whole firm in one step, write its details in a private JSON file outside this checkout:

```json
{
  "name": "Larchmont Partners", "domains": ["larchmont.example"], "timeZone": "Africa/Kigali",
  "owner": { "name": "Ines Mukamana", "email": "ines@larchmont.example" },
  "departments": ["Audit", "Tax"],
  "clients": [{ "name": "Corner Café", "departments": ["Audit"], "projects": ["Year-end audit"] }],
  "people": [
    { "name": "Eric Mugabo", "email": "eric@larchmont.example", "role": "director", "department": "Audit" },
    { "name": "Divine Ishimwe", "email": "divine@larchmont.example", "department": "Tax", "reportsTo": "eric@larchmont.example" }
  ],
  "projectAssignments": [
    { "client": "Corner Café", "project": "Year-end audit", "assignedPeople": ["divine@larchmont.example"] }
  ],
  "chat": { "firm": 50, "person": 5 }
}
```

Use `reportsTo` on a person or the owner for their manager’s work email. Leave it out or use `null` for no manager. A manager gains no new role. If the manager is an approver, staff and approvers without a named reviewer also send them their weeks. An existing reviewer stays in place.

List each project under its client. In `projectAssignments`, match that client and project by name and list individual work emails from this file. Use `"private": true` to keep a project limited to named people. Assigning a department to a non-private client still includes the whole department. Review notes under `reviewOnly` never grant access.

The check rejects reporting loops, missing references and duplicate assignments. Reruns skip deactivated people, archived work and previously removed assignments. A conflicting manager stops the import. Migrate an older database before checking an existing firm.

A firm needs one client for its own work, so everyone has somewhere to put hours that aren't a client's: `{ "name": "Larchmont", "billable": false, "projects": ["Internal"] }`. With no `departments` it's for the whole firm. The check says the firm isn't ready while anyone has no project; add `--who` to see their names.

A director can run more than one department: `"department": "Audit", "alsoDirects": ["Tax"]`.

A role is `staff` (the default), `approver`, `director`, `admin` or `hr`. A director needs a department. `chat` is what firm Chat may cost in US dollars a month; leave it out to keep Chat off. A client can also be `"private": true` or `"billable": false`.

```sh
npm run db:set-up-firm -- --file ~/private/firm.json          # checks the file and counts what it would add
npm run db:set-up-firm -- --file ~/private/firm.json --apply  # brings the database up to date and adds it
```

It needs `DATABASE_URL` and both Clerk keys. It prints counts and the place of any fault, never a name or an address, and refuses a file inside this public checkout. Run it again to finish a run that stopped, or to add people later: what's there already stays as it is. It sends no email. Delete the file once the firm is running.

To make only the firm and its owner:


Each firm starts with one owner. Run this against the firm's migrated database, with the same `DATABASE_URL` and Clerk keys as the dashboard:

```sh
npm run db:create-org -- --name "Larchmont Partners" --short-name Larchmont --domains larchmont.example,larchmont-rw.example \
  --time-zone Africa/Kigali --owner-name "Ines Mukamana" --owner-email ines@larchmont.example
```

On its own it's a dry run. It checks everything it can without writing, including that no other firm uses the domains, and prints the firm, policy and owner it would create. Read that, then run the same command again with `--apply` to create them. The dry run doesn't contact Clerk, so an owner email already bound to another firm is caught only by `--apply`, which then writes nothing.

With `--apply` it creates the owner's Clerk account if there isn't one. The owner signs in with their work email and adds everyone else from Directory. The short name is shown in the sidebar and defaults to the name, up to 40 characters. The time zone must be an IANA name such as `Africa/Kigali`, not an offset.

For private setup, supply `DAYLENS_FIRM_NAME`, `DAYLENS_FIRM_DOMAINS` (comma separated), `DAYLENS_TIME_ZONE`, `DAYLENS_OWNER_NAME` and `DAYLENS_OWNER_EMAIL` through the server environment. A long firm name also needs `DAYLENS_FIRM_SHORT_NAME`. Keep these values outside the checkout. Run `npm run db:create-org -- --from-env` to check them or `npm run db:create-org -- --from-env --apply` to provision once. This mode omits names and addresses from the output. Check the connected database and approved email domains privately before applying. Setup leaves firm chat off and sends no invitations.

## Keep data to each firm's retention setting

Each firm's owner sets how long activity (including questions asked in Intelligence) and sent timesheets are kept, in Settings › Policy. This deletes what's older, for every firm in the database:

```sh
npm run db:prune             # dry run: prints, per firm, what it would delete
npm run db:prune -- --apply  # deletes it
```

Run it once a day with `--apply`, against the same `DATABASE_URL` as the dashboard. Until it's scheduled, nothing older is deleted.

`web/jobs.Dockerfile` builds an image that does this and exits. Build it from `v2/` and do the dry run first, to read what it would remove:

```sh
docker build -f web/jobs.Dockerfile -t daylens-jobs .
docker run --rm -e DATABASE_URL daylens-jobs node_modules/.bin/tsx scripts/prune.ts  # dry run
docker run --rm -e DATABASE_URL daylens-jobs                                         # deletes it
```

On Railway, add a service in the dashboard's project from the same repository, with `/v2` as its root, `web/jobs.Dockerfile` as its Dockerfile path, `0 2 * * *` as its cron schedule (UTC) and `DATABASE_URL` as its only variable. Elsewhere, run the image daily, or `npm run db:prune -- --apply` from a checkout of `v2/web` after `npm ci`.

## Rebuild the daily totals

An update can change how daily totals are counted, and older days keep the old count until they sync again. This counts every firm's days again from its recorded blocks:

```sh
npm run db:rebuild-totals             # dry run: prints, per firm, how its billable hours would change
npm run db:rebuild-totals -- --apply  # changes them
```

Run it from a checkout of `v2/web` after `npm ci`, once the new dashboard is live. It only ever changes billable time, using each client's and project's billable setting as it is now, and adds a line to the firm's audit log when it does. If a firm's recorded, core or idle hours would change, it leaves that firm as it was, says so and exits with 1. Syncing waits for a moment while each firm is done.

## Import confirmed orders from Odoo

In Odoo, set up the service product to create a project and task when a sale is confirmed. In Daylens an owner can then use **Settings › Odoo › Import orders**. Run it again after new sales. The import reads confirmed orders with an active linked project. It leaves drafts alone. If an order has no project, check the service product and the project's status in Odoo before retrying.

New clients stay private. Assign the right people in **Clients**, then check the project and task on the employee's week before approving it. The import keeps existing assignments. Resolve conflicting links before retrying an import. Only send approved work to the configured Odoo database. Test the full round trip on a disposable database before connecting a live one.

## Rotate the Odoo key secret

`ODOO_KEY_SECRET` encrypts each firm's saved Odoo API key. To change it, for example when the old value may have leaked, re-seal every stored key under a new secret first, then switch the dashboard to it. Run this from a checkout of `v2/web` after `npm ci`, against the same `DATABASE_URL` as the dashboard. Both secrets go in the environment, never on the command line, so they stay out of shell history and the process list: `ODOO_KEY_SECRET_OLD` is the secret the dashboard uses now and `ODOO_KEY_SECRET` is the new one.

1. Make the new secret with `openssl rand -base64 32` and save it in the secrets manager next to the old one.
2. Do a dry run with both secrets. It opens every stored key with the old secret, counts what it would re-seal and writes nothing:

   ```sh
   read -rs ODOO_KEY_SECRET_OLD && export ODOO_KEY_SECRET_OLD  # paste the secret the dashboard uses now
   read -rs ODOO_KEY_SECRET && export ODOO_KEY_SECRET          # paste the new secret
   npm run db:rotate-odoo-key                                   # dry run: lists each firm it would re-seal
   ```

   If it warns that no key opened with `ODOO_KEY_SECRET_OLD` and every firm shows as already sealed with the new secret, the two secrets are probably swapped. Check them before going on.

3. Apply it: `npm run db:rotate-odoo-key -- --apply`. Every key is re-sealed in one transaction, bound to the same firm and Odoo address, with an `org.odoo_key_rotated` audit row per firm.
4. Straight away, set `ODOO_KEY_SECRET` on the dashboard service to the new secret and restart it, and use the new value wherever you run `db:migrate`. On the Windows local dashboard the secret is in `%LOCALAPPDATA%\Daylens Dashboard\.env` ([Windows setup](../../docs/operations/windows-enterprise.md)); edit it there and restart the dashboard. Until the restart, the running dashboard can't open the re-sealed keys, so sending to Odoo fails with a message saying so, and owners must not paste their key again in those minutes. Run the rotation at a quiet time.
5. Once every dashboard instance still on the old secret has stopped, run the dry run again with the same two secrets. Every firm should show as already sealed with the new secret. A firm that shows as "would re-seal" had its key saved again while the old secret was still running; run step 3 again.
6. Check that a firm can send to Odoo. Keep the old secret until then, and for as long as you keep backups taken before the rotation, because the keys in those backups are sealed with it. After restoring one, run this again with the old secret as `ODOO_KEY_SECRET_OLD`.

The script refuses a secret that isn't 32 random bytes in standard base64, and refuses two that are the same. If any firm's key opens with neither secret, it names those firms, exits with an error and changes nothing, in a dry run or with `--apply`. Each firm is named with its id, since two firms can share a name. Most often `ODOO_KEY_SECRET_OLD` isn't the secret the dashboard uses now, so check it. If it is, the dashboard can't read that firm's key today either: have the firm's owner paste the API key again in Settings › Odoo, which seals it with the current secret, then start again from step 2. A key still stored in plain text fails the same way; run `db:migrate` with the current secret first. With `--apply` it waits up to 10 seconds for a save in progress, then stops without changing anything; run it again. After any other error, run the dry run to confirm nothing changed. Keys that already open with the new secret are reported and left as they are, so running it again is safe. It never prints a secret or a key.

## Skip setup for a firm

An owner's first sign-in opens setup, whatever the firm has already recorded. For a firm that needs none:

```sh
npm run db:finish-setup -- --name "Larchmont Partners"            # dry run: lists the steps left
npm run db:finish-setup -- --name "Larchmont Partners" --apply    # marks it as set up
```

The name must match exactly. It changes nothing else, and adds a line to the firm's audit log.

## Add people's photos

Photos come from the firm's own staff list, such as Odoo's `image_128`. Pipe them in as JSON, so they never sit in a file:

```sh
your-reader | npm run db:load-photos -- --name "Larchmont Partners"            # dry run: counts only
your-reader | npm run db:load-photos -- --name "Larchmont Partners" --apply    # saves them
```

`your-reader` prints `[{"email": "...", "photo": "<JPEG in base64>"}]`. People match by work email, each photo is at most 100 KB, and anything that isn't a JPEG is left out, which covers the initials Odoo draws for people without a photo. A run replaces every photo the firm has. To remove them all, run `delete from photos where org_id = '<firm id>'`. The command prints counts, never names.

## Delete a firm

When a firm asks for its data to be deleted:

```sh
npm run db:delete-org -- --name "Larchmont Partners" --confirm "Larchmont Partners"            # dry run: lists every table's rows
npm run db:delete-org -- --name "Larchmont Partners" --confirm "Larchmont Partners" --apply    # deletes
```

The name must match exactly, twice. With `--apply` it deletes the firm and everything it has in one transaction, then its people's Clerk users, using the same Clerk keys as the dashboard. It lists any Clerk users it couldn't remove, so you can delete them in the Clerk dashboard. Backups taken before still hold the firm's data until they're deleted.

## Checks

```sh
npm run typecheck && npm run lint && npm test && npm run build
```

`npm test` needs `DATABASE_URL` pointing at a server where it may create and drop databases, and `pg_dump`/`pg_restore` on the `PATH`.

## Backups

```sh
npm run db:backup -- /path/to/dir
npm run db:restore -- /path/to/dir/daylens-2026-01-01T00-00-00-000Z.dump
```

Restore into an empty database, then point `DATABASE_URL` at it. A restore over a database that has been updated since the backup fails and changes nothing.

To undo an update that went wrong, put the earlier version of the dashboard back and leave the database as it is. Before each update, check on a copy that the earlier version still works with the updated database. Go back to the backup only if the data itself is wrong: it loses everything recorded since.

## Dashboard performance regression test

The local fixture uses 30 invented people, 90 external clients and 13 weeks of work. The seed refuses to replace an existing firm.

Use Node 24, the locked dependencies in both `v2` and `v2/web`, Chromium from Playwright or a system Chromium, and a dedicated, empty local PostgreSQL database called `daylens_bench`. Enable `pg_stat_statements` in `shared_preload_libraries` and turn on `pg_stat_statements.track_planning`. Use a local role able to migrate the schema and install that extension. Keep Clerk keys unset. Run these commands in the web package, setting `DATABASE_URL` to the local benchmark database in both terminals.

```sh
export DAYLENS_DEV_SIGN_IN=1
npm run db:migrate
npm run db:dashboard-fixture
npm run dev -- --hostname 127.0.0.1 --port 3131
```

In another terminal, run the browser check with the same environment. Set `CHROMIUM` if using the system browser. To keep JSON samples, screen text and pictures, set `DAYLENS_PROOF_DIR` to a different directory outside the repository for each run.

```sh
export DAYLENS_DEV_SIGN_IN=1
npm run test:dashboard
npm run test:dashboard -- --history
```

A permitted view fails if its median ready time or isolated GET reaches 1,000 ms. A navigation path fails if its median response reaches 100 ms. The check also asserts the fixture size, role destinations and access outcomes. The regular test suite checks permission changes, overlap corrections, named review scope and which report fields reach the browser. Development builds can incur extra compilation and instrumentation costs. Compare like builds on the same host.
