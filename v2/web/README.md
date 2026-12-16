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
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Public key for the same Clerk instance as the desktop app. Set before building. |
| `CLERK_SECRET_KEY` | Server-only key for that instance. |
| `DAYLENS_WEB_URL` | Trusted origin for web sessions, such as `https://work.example.com` or `http://localhost:3000` for development. |
| `BACKUP_DIR` | Where `db:backup` writes, if no directory is passed. Defaults to `backups/`. |

For work sign-in, configure both keys and the web origin. Enable email codes in Clerk and restrict sign-ups to provisioned users. Daylens checks the active session, verified primary email and Clerk user ID against an existing active member. Only owners and admins can open the dashboard.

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
