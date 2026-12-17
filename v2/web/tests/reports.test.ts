import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { AccessError } from "@/lib/data/access";
import { askReports } from "@/lib/data/askReports";
import { getReportPage, getReports } from "@/lib/data/reports";
import { appDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import * as store from "@/lib/db/store";
import { desktopSync } from "@/lib/desktop-sync";
import { dayStart } from "@/lib/domain/time";
import { seededDatabase } from "./db";

vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const as = (name: string) => ({ memberId: env.tables.members.find((m) => m.name === name)!.id });
const owner = () => as("Paul Mwangi");
const admin = () => as("Diane Ingabire");
const team = (name: string) => env.tables.teams.find((t) => t.name === name)!.id;
const weekStart = "2026-11-23";

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
});
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("loads both weeks in at most three reads plus transaction and scope setup", async () => {
  const logQuery = vi.fn();
  const db = drizzle(env.pool, { schema, casing: "snake_case", logger: { logQuery } });
  await getReports(owner(), { weekStart }, db);
  // BEGIN, role, member, organisation, approvals, hours, COMMIT.
  expect(logQuery.mock.calls.length).toBeLessThanOrEqual(7);
});

it("opens Reports in one scoped transaction using the firm's Monday and clamps a future date", async () => {
  const logQuery = vi.fn();
  const db = drizzle(env.pool, { schema, casing: "snake_case", logger: { logQuery } });
  const now = Date.parse("2026-11-22T22:30:00Z");
  const teamId = team("Audit");
  const page = await getReportPage(admin(), { date: "2026-12-01", teamId }, db, now);
  expect(logQuery.mock.calls.length).toBeLessThanOrEqual(7);
  expect(page).toEqual({ now: weekStart, data: await getReports(admin(), { weekStart, teamId }, env.db) });
  await expect(getReportPage(admin(), { date: "2026-11-19" }, db, now)).resolves.toMatchObject({ data: { weekStart: "2026-11-16" } });
  await expect(getReportPage(admin(), { teamId: team("Advisory") }, db, now)).rejects.toThrow(AccessError);
});

it("sends employees and approvers back to their own screens without loading report totals", async () => {
  await expect(getReportPage(as("Grace Mukamana"), {}, env.db)).resolves.toBe("employee");
  await expect(getReportPage(as("Patrick Mugisha"), {}, env.db)).resolves.toBe("approver");
  await expect(getReportPage({ memberId: randomUUID() }, {}, env.db)).rejects.toThrow(AccessError);
});

it("reconciles recorded, billable and internal time and approved weeks once per person across both weeks", async () => {
  const report = await getReports(owner(), { weekStart }, env.db);
  expect(report.people).toHaveLength(env.tables.members.length);
  expect(report.people.filter((p) => p.id === admin().memberId)).toHaveLength(1);
  expect(report.clients.some((c) => c.internal && c.seconds > 0)).toBe(true);
  for (const [start, end, total, field] of [
    ["2026-11-23", "2026-11-30", report.current, "seconds"],
    ["2026-11-16", "2026-11-23", report.previous, "previousSeconds"],
  ] as const) {
    const rows = env.tables.dailyRollups.filter((r) => r.date >= start && r.date < end);
    expect(total).toEqual({
      seconds: rows.reduce((n, r) => n + r.seconds, 0),
      billableSeconds: rows.reduce((n, r) => n + r.billableSeconds, 0),
      unattributedSeconds: rows.filter((r) => !r.projectId).reduce((n, r) => n + r.seconds, 0),
      approved: env.tables.timesheets.filter((s) => s.weekStart === start && s.status === "approved").length,
    });
    expect(report.people.reduce((n, p) => n + p[field], 0)).toBe(total.seconds);
    expect(report.clients.reduce((n, c) => n + c[field], 0)).toBe(total.seconds);
  }
});

it("keeps team scope on the people, client details and answers and denies staff and foreign teams", async () => {
  const teamId = team("Audit");
  const scoped = await getReports(admin(), { weekStart, teamId }, env.db);
  const ids = new Set(env.tables.teamMembers.filter((x) => x.teamId === teamId).map((x) => x.memberId));
  expect(scoped.teams.map((t) => t.name)).toEqual(["Audit", "Tax"]);
  expect(new Set(scoped.people.map((p) => p.id))).toEqual(ids);
  expect(scoped.clients.every((c) => c.contributors.every((p) => ids.has(p.id)))).toBe(true);
  expect(JSON.stringify(scoped)).not.toContain("Tomás Herrera");
  await expect(getReports(admin(), { weekStart, teamId: team("Advisory") }, env.db)).rejects.toThrow(AccessError);
  await expect(getReports(owner(), { weekStart, teamId: randomUUID() }, env.db)).rejects.toThrow(AccessError);
  await expect(getReports(as("Grace Mukamana"), { weekStart }, env.db)).rejects.toThrow(AccessError);
  await expect(getReports(owner(), { weekStart: "2026-11-24" }, env.db)).rejects.toThrow(AccessError);
});

it("keeps every client option in the selected team's two weeks after filtering", async () => {
  const teamId = team("Audit");
  const all = await getReports(admin(), { weekStart, teamId }, env.db);
  const [first, second] = all.clients.filter((c) => c.id);
  const filtered = await getReports(admin(), { weekStart, teamId, clientId: first!.id! }, env.db);
  expect(filtered.clients).toEqual([first]);
  expect(filtered.clientOptions).toContainEqual({ id: second!.id, name: second!.name });
  expect(filtered.clientOptions).toEqual(all.clientOptions);
  expect(filtered.clientOptions).toHaveLength(all.clients.length);
});

it("answers client comparisons for a selected internal client with recorded hours", async () => {
  const all = await getReports(owner(), { weekStart }, env.db);
  const internal = all.clients.find((c) => c.internal && c.seconds > 0)!;
  const filtered = await getReports(owner(), { weekStart, clientId: internal.id! }, env.db);
  expect(askReports(filtered, "Which client recorded the most hours?").client).toEqual(internal);
});

it("keeps one snapshot when a new rollup commits after the firm policy is read", async () => {
  const weekStart = "2031-03-10";
  const project = env.tables.projects[0]!;
  const load = store.loadOrg;
  const spy = vi.spyOn(store, "loadOrg").mockImplementationOnce(async (tx, adminId) => {
    const data = await load(tx, adminId);
    await env.pool.query(`insert into daily_rollups (org_id, member_id, project_id, date, seconds, billable_seconds, core_seconds, idle_seconds)
      values ($1,$2,$3,$4,3600,3600,0,0)`, [project.orgId, as("Grace Mukamana").memberId, project.id, weekStart]);
    return data;
  });
  try {
    expect((await getReports(owner(), { weekStart }, env.db)).current.seconds).toBe(0);
    expect((await getReports(owner(), { weekStart }, env.db)).current.seconds).toBe(3600);
  } finally {
    spy.mockRestore();
  }
});

it("excludes another firm's hours and names, even when its client ID is supplied", async () => {
  const orgId = randomUUID(), memberId = randomUUID(), clientId = randomUUID(), projectId = randomUUID();
  const { pool } = env;
  const before = await getReports(owner(), { weekStart }, env.db);
  await pool.query("insert into orgs (id, name, short_name, domains, policy, retention) values ($1, 'Other', 'Other', '{}', '{}', '{}')", [orgId]);
  await pool.query("insert into members (id, org_id, email, name, title, role, status) values ($1,$2,'other@example.test','Other owner','Owner','owner','active')", [memberId, orgId]);
  await pool.query("insert into clients (id, org_id, name, code, aliases, domains, billable) values ($1,$2,'Other client','OTHER','{}','{}',true)", [clientId, orgId]);
  await pool.query("insert into projects (id, org_id, client_id, name, code, keywords, billable) values ($1,$2,$3,'Other project','OTHER','{}',true)", [projectId, orgId, clientId]);
  await pool.query(`insert into daily_rollups (org_id, member_id, project_id, date, seconds, billable_seconds, core_seconds, idle_seconds)
    values ($1,$2,$3,$4,7200,7200,0,0)`, [orgId, memberId, projectId, weekStart]);
  expect(await getReports(owner(), { weekStart }, env.db)).toEqual(before);
  const filtered = await getReports(owner(), { weekStart, clientId }, env.db);
  expect(filtered.clientOptions).toEqual(before.clientOptions);
  expect(filtered.clients).toEqual([]);
  expect(filtered.people).toEqual([]);
});

it("splits direct client work at local midnight, applies corrections and answers from only the filtered weeks", async () => {
  const weekStart = "2031-02-10";
  const org = env.tables.orgs[0]!;
  const start = dayStart(weekStart, org.policy.timeZone);
  const scope = { orgId: org.id, ...as("Grace Mukamana") };
  const project = env.tables.projects.find((p) => p.code === "LKB-AUD-26")!;
  const direct = randomUUID();
  await env.pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Bakery','BAKE','{}','{}',true)", [direct, org.id]);
  await env.pool.query("insert into client_assignments (org_id,member_id,client_id) values ($1,$2,$3)", [org.id, scope.memberId, direct]);
  const deviceId = randomUUID();
  const block = (from: number, to: number) => ({
    id: String(from), revision: 1, startMs: start + from * 3_600_000, endMs: start + to * 3_600_000, kind: "work",
    clientId: null, projectId: null, app: null, label: "Private sample", summary: null, deleted: false, confidence: null,
  });
  const send = (...blocks: unknown[]) => desktopSync(scope, { deviceId, platform: "windows", appVersion: "2", blocks });
  const clientOnly = { ...block(-1, 1), clientId: direct };
  const assigned = { ...block(2, 5), clientId: project.clientId, projectId: project.id };
  await send(clientOnly, block(1, 2), assigned, { ...block(5, 6), kind: "idle" });
  const read = (clientId?: string) => getReports(admin(), { weekStart, teamId: team("Audit"), clientId }, env.db);
  const data = await read();
  expect(data.current).toEqual({ seconds: 18000, billableSeconds: 14400, approved: 0, unattributedSeconds: 3600 });
  expect(data.previous).toEqual({ seconds: 3600, billableSeconds: 3600, approved: 0, unattributedSeconds: 0 });
  expect(JSON.stringify(data)).not.toContain("Private sample");
  const bakery = await read(direct);
  expect(bakery.people).toMatchObject([{ name: "Grace Mukamana", seconds: 3600, previousSeconds: 3600 }]);
  expect(bakery.clients).toMatchObject([{ name: "Bakery", projects: [], seconds: 3600, previousSeconds: 3600 }]);
  expect((await read("unattributed")).current.seconds).toBe(3600);
  const answer = askReports(data, "Which client grew most this week?");
  expect(answer.client).toMatchObject({ id: project.clientId, seconds: 10800, previousSeconds: 0 });
  expect(answer.text).toContain(project.name);
  expect(answer.text).toContain("Grace Mukamana");
  expect(askReports(data, "How much was billable?").text).toContain("80%");
  expect(askReports(data, "Who recorded the most hours?").text).toContain("Grace Mukamana");
  expect(askReports(data, "What is the weather?").text).toContain("I can’t answer");
  await send({ ...clientOnly, revision: 2, deleted: true }, { ...assigned, revision: 2, clientId: direct, projectId: null });
  await send(clientOnly, assigned);
  const updated = await read();
  expect(updated.current).toEqual({ seconds: 14400, billableSeconds: 10800, approved: 0, unattributedSeconds: 3600 });
  expect(updated.previous.seconds).toBe(0);
  expect(askReports(updated, "Which client grew most this week?").client?.id).toBe(direct);
});

it("compares the active subject against the same filtered snapshot and loses it outside the filter", async () => {
  const data = await getReports(owner(), { weekStart }, env.db);
  const hours = askReports(data, "How many hours did the firm record this week?");
  expect(hours.metric).toMatchObject({ seconds: data.current.seconds, previousSeconds: data.previous.seconds });
  const comparison = askReports(data, "Compare that with last week", hours);
  expect(comparison.rows).toEqual(data.clients);
  expect(comparison.comparison).toBe(true);
  expect(askReports(data, "What about last week?").topic).toBeUndefined();
  const first = askReports(data, "Which client had the most hours?");
  const client = data.clients.find(c => c.id)!;
  const projects = askReports(data, "Show projects", first);
  expect(projects.rows).toEqual(client.projects);
  const contributors = askReports(data, "Who worked on it?", projects);
  expect(contributors.rows).toEqual(client.contributors);
  const filtered = await getReports(owner(), { weekStart, clientId: "unattributed" }, env.db);
  expect(askReports(filtered, "Compare it to last week", first).client).toBeUndefined();
  expect(askReports(filtered, "Show projects", first).rows).toBeUndefined();
  expect(askReports(filtered, "How about last week?", hours).metric?.seconds).toBe(filtered.current.seconds);
  expect(askReports(data, "Compare that to last year", first).topic).toBeUndefined();
});
