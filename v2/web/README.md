# Daylens Enterprise admin

The admin dashboard for firms: Overview, People, with each person's day, week and month, Clients and projects with their assignments, Timesheets, where admins approve, send back and reopen them, Attendance and leave, where admins record leave and see the days that don't add up, and Settings, where an owner sets the firm's policy and people's roles. People, Timesheets and Attendance each export to Excel and CSV. Design and decisions: [System design](../../docs/system-design.md#enterprise-admin-dashboard-and-org-database).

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

Open http://localhost:3000, pick Paul Mwangi (owner, whole firm) or Diane Ingabire (admin of Audit and Tax). "Active now" counts heartbeats from the last 5 minutes, so run `npm run db:seed` again to bring the invented firm back to the present.

| Variable | What it does |
|---|---|
| `DATABASE_URL` | Postgres connection string. The only database setting. |
| `DAYLENS_DEV_SIGN_IN` | `1` enables sample members only outside production when neither Clerk key is configured. |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Public key for the same Clerk instance as the desktop app. The standalone server reads this at launch. |
| `CLERK_SECRET_KEY` | Server-only key for that instance. |
| `ODOO_KEY_SECRET` | Server-only. 32 random bytes in base64 (`openssl rand -base64 32`) that encrypt the firm's Odoo API key. Needed to save or use an Odoo connection, and by `db:migrate` if an older key is stored unencrypted. Use the same value wherever the server and `db:migrate` run, and back it up separately from the database backups, in a secrets manager. Without it, a saved key can't be read and an owner has to paste it again. |
| `DAYLENS_WEB_URL` | Trusted origin for web sessions, such as `https://work.example.com` or `http://localhost:3000` for development. |
| `BACKUP_DIR` | Where `db:backup` writes, if no directory is passed. Defaults to `backups/`. |

For work sign-in, configure both keys and the web origin. Enable email codes in Clerk and restrict sign-ups to provisioned users. Daylens checks the active session, verified primary email and Clerk user ID against an existing active member. Only owners and admins can open the dashboard.

## Deploy the dashboard on Railway

Use `/v2` as the service root and `web/Dockerfile` as the Dockerfile path. To build the same image locally, run `docker build -f web/Dockerfile -t daylens-web .` from `v2/`. Only the web package installs dependencies. The standalone server listens on Railway’s `PORT`.

Set `DATABASE_URL` to the migrated staging database, `DAYLENS_WEB_URL` to the HTTPS origin, both Clerk keys and `ODOO_KEY_SECRET` on the service. When an update encrypts stored data, as the Odoo key change does, set the secret first, then run `db:migrate` with the same value, then deploy; Odoo is unavailable in between. Leave `DAYLENS_DEV_SIGN_IN` unset. To enable staging telemetry, set `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` and `NEXT_PUBLIC_SENTRY_DSN` there too. Keep all settings out of the image. Verify `/sign-in` and open Reports as a provisioned firm owner.

## Set up a firm

Each firm starts with one owner. Run this against the firm's migrated database, with the same `DATABASE_URL` and Clerk keys as the dashboard:

```sh
npm run db:create-org -- --name "Larchmont Partners" --short-name Larchmont --domains larchmont.example,larchmont-rw.example \
  --time-zone Africa/Kigali --owner-name "Ines Mukamana" --owner-email ines@larchmont.example
```

On its own it's a dry run. It checks everything it can without writing, including that no other firm uses the domains, and prints the firm, policy and owner it would create. Read that, then run the same command again with `--apply` to create them. The dry run doesn't contact Clerk, so an owner email already bound to another firm is caught only by `--apply`, which then writes nothing.

With `--apply` it creates the owner's Clerk account if there isn't one. The owner signs in with their work email and adds everyone else from Directory. The short name is shown in the sidebar and defaults to the name, up to 40 characters. The time zone must be an IANA name such as `Africa/Kigali`, not an offset.

## Keep data to each firm's retention setting

Each firm's owner sets how long activity (including questions logged in Reports) and sent timesheets are kept, in Settings › Policy. This deletes what's older, for every firm in the database:

```sh
npm run db:prune             # dry run: prints, per firm, what it would delete
npm run db:prune -- --apply  # deletes it
```

Run it once a day with `--apply`, from a checkout of `v2/web` after `npm ci` (like `db:migrate`; the dashboard image doesn't include the scripts), against the same `DATABASE_URL` as the dashboard. For example, use a daily cron entry such as `0 2 * * *` on the machine you run migrations from, or a scheduled CI job that holds `DATABASE_URL` as a secret. Until it's scheduled, nothing older is deleted. Run it without `--apply` first and read what it would remove.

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
