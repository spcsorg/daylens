import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/desktop/sync/route";
import { updateProject } from "@/lib/data/catalog";
import { appDb } from "@/lib/db/client";
import { authenticateDesktop } from "@/lib/work-email";
import { seededDatabase } from "./db";

vi.mock("@/lib/work-email", () => ({ authenticateDesktop: vi.fn() }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

const url = "https://work.example.com/api/desktop/sync";
const memberId = randomUUID();
const otherOrg = randomUUID();
const otherMember = randomUUID();
const otherClient = randomUUID();
const otherProject = randomUUID();
const teamId = randomUUID();
const midnight = Date.parse("2026-11-27T22:00:00Z"); // Midnight in the sample firm's time zone.
const minute = 60_000;
let env: Awaited<ReturnType<typeof seededDatabase>>;
const org = () => env.tables.orgs[0]!;
const project = (index: number) => env.tables.projects[index]!;
const identity = () => ({ memberId, orgId: org().id, name: "Example employee", email: "staff@example.com", role: "employee" as const, orgName: org().name });
const accountHeaders = () => ({ "X-Daylens-Org": org().id, "X-Daylens-Member": memberId });

beforeAll(async () => {
  env = await seededDatabase();
  const { pool } = env;
  const oid = org().id;
  await pool.query("insert into orgs (id, name, short_name, domains, policy, retention) select $1, 'Other firm', 'Other', '{}', policy, retention from orgs where id = $2", [otherOrg, oid]);
  await pool.query(`insert into members (id, org_id, email, name, title, role, status) values
    ($1, $2, 'staff@example.com', 'Example employee', 'Staff', 'employee', 'active'),
    ($3, $4, 'staff@example.com', 'Other employee', 'Staff', 'employee', 'active')`, [memberId, oid, otherMember, otherOrg]);
  await pool.query("insert into teams (id, org_id, name) values ($1, $2, 'Example team')", [teamId, oid]);
  await pool.query("insert into team_members (org_id, team_id, member_id, is_admin_scope) values ($1, $2, $3, false)", [oid, teamId, memberId]);
  await pool.query("insert into clients (id, org_id, name, code, aliases, domains, billable) values ($1, $2, 'Other client', 'OTHER', '{}', '{}', true)", [otherClient, otherOrg]);
  await pool.query("insert into projects (id, org_id, client_id, name, code, billable, keywords) values ($1, $2, $3, 'Other project', 'OTHER', true, '{}')", [otherProject, otherOrg, otherClient]);
  await pool.query("insert into client_assignments (org_id, member_id, client_id) values ($1, $2, $3)", [oid, memberId, project(2).clientId]);
  await pool.query(`insert into assignments (org_id, member_id, team_id, project_id, starts_at, ends_at) values
    ($1, null, $2, $4, null, null),
    ($1, $3, null, $5, '2026-11-28', '2026-11-28'),
    ($1, $3, null, $6, null, '2026-11-27'),
    ($1, $3, null, $7, '2026-11-29', null),
    ($8, $9, null, $10, null, null)`,
    [oid, teamId, memberId, project(0).id, project(1).id, project(2).id, project(3).id, otherOrg, otherMember, otherProject]);
});

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(midnight + minute);
  vi.mocked(appDb).mockReturnValue(env.db);
  vi.mocked(authenticateDesktop).mockResolvedValue({ status: 200, member: identity() });
});

afterAll(async () => {
  vi.restoreAllMocks();
  await env.pool.end();
  await env.drop();
});

function block() {
  return {
    id: "local-1", revision: 1, startMs: midnight - minute, endMs: midnight + minute, kind: "work",
    label: "Reviewed figures", summary: "Checked totals", app: "Example app", clientId: project(0).clientId,
    projectId: project(0).id, confidence: 0.9, deleted: false,
  };
}
const batch = (deviceId: string, ...blocks: unknown[]) => ({ deviceId, platform: "macos", appVersion: "2.0", blocks });
async function send(body: unknown, status = 200, headers: HeadersInit = accountHeaders()) {
  const response = await POST(new Request(url, { method: "POST", headers, body: JSON.stringify(body) }));
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.status).toBe(status);
  const data = await response.json();
  if (status === 200) expect(data).toEqual({ ok: true });
  return data;
}

it("returns the clients of active individual and team projects plus direct clients on the firm's local date", async () => {
  const response = await GET(new Request(url, { headers: accountHeaders() }));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const data = await response.json();
  const clients = env.tables.clients.filter((c) => [0, 1, 2].some((i) => project(i).clientId === c.id))
    .map(({ id, name, domains, aliases, emailDomains }) => ({ id, name, code: "", domains, aliases: aliases.filter((x) => x.includes(" ")), emailDomains }));
  expect(data).toEqual({ clients: expect.arrayContaining(clients), projects: [], timeZone: org().policy.timeZone, timesheet: { weekStart: "2026-11-16", dueMs: Date.parse("2026-11-20T16:00:00Z") } });
  expect(data.clients).toHaveLength(clients.length);
});

it("recounts both dates, ignores stale retries and clears prior content even after an assignment ends", async () => {
  const device = randomUUID();
  const totals = async () => (await env.pool.query("select date::text, seconds, billable_seconds from daily_rollups where member_id = $1 and project_id = $2 order by date", [memberId, project(1).id])).rows;
  const input = { ...block(), projectId: project(1).id, clientId: project(1).clientId };
  await send(batch(device, input));
  await send(batch(device, input));
  expect(await totals()).toEqual([
    { date: "2026-11-27", seconds: 60, billable_seconds: 60 },
    { date: "2026-11-28", seconds: 60, billable_seconds: 60 },
  ]);
  const moved = { ...input, revision: 2, startMs: midnight, endMs: midnight + minute * 3 };
  await send(batch(device, moved, input));
  vi.mocked(Date.now).mockReturnValue(midnight + 24 * 60 * minute);
  await send(batch(device, input));
  expect(await totals()).toEqual([{ date: "2026-11-28", seconds: 180, billable_seconds: 180 }]);
  await send(batch(device, { ...moved, revision: 3, deleted: true }));
  await send(batch(device, moved));
  expect(await totals()).toEqual([]);
  const stored = await env.pool.query("select revision, deleted, label, summary, app, title, site_domain, evidence, client_id, project_id, confidence from blocks where device_id = $1", [device]);
  expect(stored.rows).toEqual([{ revision: 3, deleted: true, label: null, summary: null, app: null, title: null, site_domain: null, evidence: null, client_id: null, project_id: null, confidence: null }]);
});

it("keeps what Daylens calls the work, and never the words someone typed about it", async () => {
  const device = randomUUID();
  const typed = { ...block(), id: "typed", label: "Called the clinic about my results", summary: "Then the ledger" };
  const all = async () => (await env.pool.query(`select coalesce((select string_agg(b::text, ' ') from blocks b where device_id = $1), '') ||
    coalesce((select string_agg(a::text, ' ') from audit_log a), '') as text`, [device])).rows[0].text as string;
  const label = async () => (await env.pool.query("select label, summary from blocks where device_id = $1", [device])).rows;
  await send(batch(device, typed));
  expect(await label()).toEqual([{ label: "App activity", summary: null }]);
  await send(batch(device, { ...typed, revision: 2, attribution: "corrected", summary: "Client: Example. After the clinic" }));
  expect(await label()).toEqual([{ label: "App activity", summary: null }]);
  expect(await all()).not.toMatch(/clinic|ledger/i);
  for (const [i, own] of ["Meeting", "Email", "Web activity", "Document", "App activity"].entries()) {
    await send(batch(device, { ...typed, revision: 3 + i, label: own, summary: null }));
    expect(await label()).toEqual([{ label: own, summary: null }]);
  }
  // Words an earlier version stored go the next time the app sends that hour, even when the firm keeps its time.
  await env.pool.query("update blocks set label = 'Called the clinic', summary = 'Results' where device_id = $1", [device]);
  await POST(new Request(url, { method: "POST", headers: accountHeaders(), body: JSON.stringify(batch(device, { ...typed, revision: 9, label: null, summary: null, app: null, clientId: null, projectId: null })) }));
  expect(await label()).toEqual([{ label: "App activity", summary: null }]);
  await env.pool.query("delete from blocks where device_id = $1", [device]);
  await env.pool.query("delete from daily_rollups where member_id = $1", [memberId]);
});

it("keeps the same local ID distinct on two devices and serializes concurrent totals and heartbeats", async () => {
  const one = randomUUID();
  const two = randomUUID();
  await Promise.all([send(batch(one, block())), send(batch(two, block()))]);
  const totals = await env.pool.query("select seconds from daily_rollups where member_id = $1 and project_id = $2", [memberId, project(0).id]);
  // Both devices keep their block, and the minutes they share count once.
  expect((await env.pool.query("select count(*)::int as n from blocks where device_id = any($1)", [[one, two]])).rows).toEqual([{ n: 2 }]);
  expect(totals.rows).toEqual([{ seconds: 60 }, { seconds: 60 }]);
  vi.mocked(Date.now).mockReturnValue(midnight + 2 * minute);
  await send({ ...batch(one), appVersion: "2.1" });
  const device = await env.pool.query("select app_version, member_id, org_id, last_seen_at from devices where id = $1", [one]);
  expect(device.rows).toEqual([{ app_version: "2.1", member_id: memberId, org_id: org().id, last_seen_at: new Date(midnight + 2 * minute) }]);
});

it("accepts a direct client without a project and counts idle and away time separately from work", async () => {
  const item = { ...block(), projectId: null, clientId: null, confidence: null, label: null, summary: null, app: null };
  await send(batch(randomUUID(),
    { ...item, clientId: project(2).clientId, startMs: midnight },
    { ...item, id: "break", kind: "idle", startMs: midnight + minute, endMs: midnight + 2 * minute },
    { ...item, id: "away", kind: "away", startMs: midnight + 2 * minute, endMs: midnight + 3 * minute },
  ));
  const totals = await env.pool.query("select seconds, idle_seconds from daily_rollups where member_id = $1 and project_id is null", [memberId]);
  expect(totals.rows).toEqual([{ seconds: 60, idle_seconds: 120 }]);
});

it("refuses foreign IDs and any unassigned project, rolling back the whole upload", async () => {
  const device = randomUUID();
  const item = block();
  for (const change of [{ clientId: otherClient, projectId: otherProject }, { clientId: project(2).clientId, projectId: project(2).id }, { clientId: project(2).clientId }]) {
    const error = await send(batch(device, item, { ...item, id: "local-2", ...change }), 400);
    expect(error).toEqual({ error: "invalid_attribution" });
  }
  expect((await env.pool.query("select id from devices where id = $1", [device])).rows).toEqual([]);
  await send(batch(device));
  vi.mocked(authenticateDesktop).mockResolvedValueOnce({ status: 200, member: { ...identity(), memberId: otherMember, orgId: otherOrg } });
  await send(batch(device), 400, { "X-Daylens-Org": otherOrg, "X-Daylens-Member": otherMember });
  expect((await env.pool.query("select member_id from devices where id = $1", [device])).rows).toEqual([{ member_id: memberId }]);
});

it("stores who attributed each block, keeps older desktops without the field syncing, and updates a change to it alone", async () => {
  const device = randomUUID();
  const stored = async () => (await env.pool.query("select revision, attribution, deleted from blocks where device_id = $1", [device])).rows;
  await send(batch(device, block()));
  expect(await stored()).toEqual([{ revision: 1, attribution: null, deleted: false }]);
  await send(batch(device, { ...block(), revision: 2, attribution: "auto" }));
  expect(await stored()).toEqual([{ revision: 2, attribution: "auto", deleted: false }]);
  await send(batch(device, { ...block(), revision: 3, attribution: "corrected", confidence: 1 }));
  expect(await stored()).toEqual([{ revision: 3, attribution: "corrected", deleted: false }]);
  await send(batch(device, { ...block(), revision: 4, clientId: null, projectId: null, confidence: null, attribution: null }));
  expect(await stored()).toEqual([{ revision: 4, attribution: null, deleted: false }]);
  await send(batch(device, { ...block(), revision: 5, clientId: null, projectId: null, confidence: null, attribution: "corrected" }));
  expect(await stored()).toEqual([{ revision: 5, attribution: "corrected", deleted: false }]);
  await send(batch(device, { ...block(), revision: 6, deleted: true, attribution: null }));
  expect(await stored()).toEqual([{ revision: 6, attribution: null, deleted: true }]);
});

it("refuses any attribution other than auto, corrected or null", async () => {
  const device = randomUUID();
  for (const attribution of ["manual", "Auto", "", 1, true, {}, ["auto"]]) {
    await send(batch(device, { ...block(), attribution }), 400);
  }
  expect((await env.pool.query("select id from devices where id = $1", [device])).rows).toEqual([]);
});

it("requires both desktop account headers to match the authenticated membership on reads and uploads", async () => {
  const device = randomUUID();
  for (const [name, wrong] of [["X-Daylens-Org", otherOrg], ["X-Daylens-Member", otherMember]] as const) {
    const headers = new Headers(accountHeaders());
    for (const value of [null, wrong]) {
      if (value === null) headers.delete(name);
      else headers.set(name, value);
      expect((await GET(new Request(url, { headers }))).status).toBe(403);
      expect(await send(batch(device), 403, headers)).toEqual({ error: "denied" });
    }
  }
  expect((await env.pool.query("select id from devices where id = $1", [device])).rows).toEqual([]);
});

it("keeps nothing dated before the firm's retention window, and still answers ok", async () => {
  const device = randomUUID();
  const item = { ...block(), projectId: null, clientId: null };
  const hour = 60 * minute;
  const at = (id: string, startMs: number) => ({ ...item, id, startMs, endMs: startMs + hour });
  await send(batch(device,
    at("1971", Date.UTC(1971, 0, 4, 8)),
    at("before retention", Date.parse("2025-10-27T08:00:00Z")),
    at("this morning", midnight + 6 * hour),
  ));
  const stored = await env.pool.query("select count(*)::int as n from blocks where device_id = $1", [device]);
  expect(stored.rows[0].n).toBe(1);
  const days = await env.pool.query("select distinct date::text from daily_rollups where member_id = $1 and date < '2025-10-28'", [memberId]);
  expect(days.rows).toEqual([]);
});

it("rejects unauthenticated requests, extra fields, invalid times and oversize batches", async () => {
  vi.mocked(authenticateDesktop).mockResolvedValueOnce({ status: 401 });
  expect((await GET(new Request(url))).status).toBe(401);
  const device = randomUUID();
  vi.mocked(authenticateDesktop).mockResolvedValueOnce({ status: 403 });
  await send(batch(device), 403);
  await send({ ...batch(device), orgId: otherOrg }, 400);
  await send(batch(device, { ...block(), title: "Never sent" }), 400);
  await send(batch(device, { ...block(), endMs: 0 }), 400);
  await send(batch(device, ...Array(101).fill(block())), 400);
});

it("updates both stored days when billing changes, even with an unchanged retry or concurrent upload", async () => {
  const admin = { memberId: env.tables.members.find((m) => m.role === "admin")!.id };
  const job = project(1);
  const device = randomUUID();
  // Earlier tests leave work in the same minutes, which would share this block's time.
  await env.pool.query("delete from blocks where member_id = $1", [memberId]);
  const input = { ...block(), projectId: job.id, clientId: job.clientId };
  const totals = async () => (await env.pool.query(
    "select seconds, billable_seconds from daily_rollups where org_id = $1 and member_id = $2 and project_id = $3 order by date",
    [org().id, memberId, job.id],
  )).rows;
  await send(batch(device, input));
  expect(await totals()).toEqual(Array(2).fill({ seconds: 60, billable_seconds: 60 }));
  await updateProject(admin, job.id, { billable: false }, env.db);
  expect(await totals()).toEqual(Array(2).fill({ seconds: 60, billable_seconds: 0 }));
  await send(batch(device, input));
  expect(await totals()).toEqual(Array(2).fill({ seconds: 60, billable_seconds: 0 }));
  await Promise.all([
    updateProject(admin, job.id, { billable: true }, env.db),
    send(batch(device, { ...input, revision: 2, endMs: midnight + 2 * minute })),
  ]);
  expect(await totals()).toEqual([{ seconds: 60, billable_seconds: 60 }, { seconds: 120, billable_seconds: 120 }]);
});

it("names last week until it's sent, whether or not anything was recorded in it", async () => {
  const read = async (now: string) => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(now));
    return (await (await GET(new Request(url, { headers: accountHeaders() }))).json()).timesheet;
  };
  const status = async (value: string) => {
    await env.pool.query("delete from timesheets where member_id = $1 and week_start = '2027-01-04'", [memberId]);
    await env.pool.query(`insert into timesheets (org_id, member_id, week_start, status, submitted_at, approved_by, approved_at, review_note) values ($1, $2, '2027-01-04', $3, now(), $4, $5, $6)`,
      [org().id, memberId, value, value === "approved" ? memberId : null, value === "approved" ? new Date() : null, value === "rejected" ? "Check Monday." : null]);
  };
  const last = { weekStart: "2027-01-04", dueMs: Date.parse("2027-01-08T16:00:00Z") };
  expect(await read("2027-01-10T21:59:00Z")).toMatchObject({ weekStart: "2026-12-28" });
  expect(await read("2027-01-10T22:00:00Z")).toEqual(last); // Monday, midnight in Kigali.
  expect(await read("2027-01-17T21:59:00Z")).toEqual(last);
  for (const [value, answer] of [["draft", last], ["submitted", null], ["rejected", last], ["approved", null]] as const) {
    await status(value);
    expect(await read("2027-01-12T08:00:00Z")).toEqual(answer);
  }
  expect(await read("2027-01-18T08:00:00Z")).toMatchObject({ weekStart: "2027-01-11" });
});

it("stops a member's sync as soon as they're deactivated, on reads and uploads", async () => {
  const device = randomUUID();
  await env.pool.query("update members set status = 'deactivated' where id = $1", [memberId]);
  try {
    const read = await GET(new Request(url, { headers: accountHeaders() }));
    expect(read.status).toBe(403);
    expect(await read.json()).toEqual({ error: "denied" });
    expect(await send(batch(device, block()), 403)).toEqual({ error: "denied" });
    expect((await env.pool.query("select id from devices where id = $1", [device])).rows).toEqual([]);
  } finally {
    await env.pool.query("update members set status = 'active' where id = $1", [memberId]);
  }
});

it("uses a client's only open project that day, counts the time once and leaves every real choice to the person", async () => {
  const oid = org().id;
  const clientId = randomUUID();
  const [only, second] = [randomUUID(), randomUUID()];
  const device = randomUUID();
  const query = (text: string, values: unknown[]) => env.pool.query(text, values);
  await query("insert into clients (id, org_id, name, code, aliases, domains, billable) values ($1, $2, 'Orchard Hotels', 'ORCH', '{}', '{}', true)", [clientId, oid]);
  await query(`insert into projects (id, org_id, client_id, name, code, billable, keywords) values
    ($1, $3, $4, 'Payroll', 'PAY', true, '{}'), ($2, $3, $4, 'Year-end audit', 'YEA', true, '{}')`, [only, second, oid, clientId]);
  await query("insert into client_assignments (org_id, member_id, client_id) values ($1, $2, $3)", [oid, memberId, clientId]);
  await query("insert into assignments (org_id, member_id, project_id, starts_at) values ($1, $2, $3, '2026-11-28')", [oid, memberId, only]);

  let revision = 0;
  const clientOnly = { ...block(), id: "orchard", clientId, projectId: null, confidence: null, attribution: "auto", startMs: midnight, endMs: midnight + minute };
  const stored = async (changes = {}) => {
    await send(batch(device, { ...clientOnly, revision: ++revision, ...changes }));
    return (await query("select project_id from blocks where device_id = $1", [device])).rows[0].project_id;
  };
  const totals = async () => (await query("select date::text, project_id, seconds from daily_rollups where member_id = $1 and project_id = any($2)", [memberId, [only, second]])).rows;

  expect(await stored()).toBe(only);
  expect(await totals()).toEqual([{ date: "2026-11-28", project_id: only, seconds: 60 }]);
  expect(await stored({ attribution: undefined })).toBe(only);
  expect(await stored({ attribution: "corrected" })).toBeNull();
  expect(await stored({ startMs: midnight - minute, endMs: midnight })).toBeNull();

  await query("insert into assignments (org_id, team_id, project_id) values ($1, $2, $3)", [oid, teamId, second]);
  expect(await stored()).toBeNull();
  expect(await totals()).toEqual([]);
  await query("update assignments set ends_at = '2026-11-27' where project_id = $1", [second]);
  expect(await stored()).toBe(only);
  // It ended yesterday, but it was still a choice then.
  await query("update assignments set starts_at = null where project_id = $1", [only]);
  expect(await stored({ startMs: midnight - minute, endMs: midnight })).toBeNull();
  await query("update assignments set ends_at = null where project_id = $1", [second]);
  await query("update projects set archived_at = now() where id = $1", [second]);
  expect(await stored()).toBe(only);
  await query("update projects set archived_at = now() where id = $1", [only]);
  expect(await stored({ endMs: midnight + 2 * minute, label: "Payroll run", summary: "Checked the payroll run" })).toBe(only);
  expect((await query("select label, summary, extract(epoch from \"end\" - start)::int as seconds from blocks where device_id = $1", [device])).rows)
    .toEqual([{ label: "App activity", summary: null, seconds: 120 }]);
  expect(await totals()).toEqual([{ date: "2026-11-28", project_id: only, seconds: 120 }]);
  await query("update projects set archived_at = null where id = $1", [second]);
  await query("update assignments set ends_at = null where project_id = $1", [second]);
  expect(await stored({ endMs: midnight + 3 * minute, projectId: second })).toBe(only);
  expect(await totals()).toEqual([{ date: "2026-11-28", project_id: only, seconds: 180 }]);
  await query("update projects set archived_at = now() where id = $1", [second]);
  await query("delete from blocks where device_id = $1", [device]);
  expect(await stored()).toBeNull();
});

it("negotiates assigned projects and leaves a clean client-only block open even with one project", async () => {
  const response = await GET(new Request(url, { headers: { ...accountHeaders(), "X-Daylens-Clean-Hours": "1" } }));
  const data = await response.json();
  expect(data.cleanHours).toBe(true);
  expect(data.projects.map((p: { id: string }) => p.id).sort()).toEqual([project(0).id, project(1).id].sort());
  const device = randomUUID();
  const clean = { ...block(), groupStartMs: midnight, startMs: midnight, projectId: null, confidence: 0.5,
    attribution: "auto", label: "Ledger entries", app: "Excel", summary: null };
  await send(batch(device, clean));
  const read = async () => (await env.pool.query("select project_id, label, summary from blocks where device_id=$1", [device])).rows;
  expect(await read()).toEqual([{ project_id: null, label: "Ledger entries", summary: "Worked on the ledger." }]);
  for (const extra of [{ label: "My own words" }, { app: "An unknown app" }, { summary: "A typed note" }, { url: "example.invalid" }])
    await send(batch(device, { ...clean, ...extra, revision: 2 }), 400);
  await send(batch(device, { ...clean, id: "past", groupStartMs: midnight - minute, startMs: midnight - minute,
    endMs: midnight, projectId: project(1).id, clientId: project(1).clientId }));
  expect((await read()).every(r => r.project_id === null)).toBe(true);
});
