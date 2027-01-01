import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET as exportReports } from "@/app/(admin)/reports/export/route";
import { AccessError } from "@/lib/data/access";
import { askReports } from "@/lib/data/askReports";
import { getOverview, getPeople, getPerson, updateClient, updatePolicy } from "@/lib/data";
import { clientText, getClientSummary } from "@/lib/data/client-summary";
import { getReportPage, getReports, type ReportClient } from "@/lib/data/reports";
import { appDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import * as store from "@/lib/db/store";
import { desktopSync } from "@/lib/desktop-sync";
import { dayStart } from "@/lib/domain/time";
import { peopleTable } from "@/lib/tables";
import { seededDatabase } from "./db";

vi.mock("@/lib/auth", () => ({ currentSession: async () => owner() }));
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

it("opens Reports in one scoped transaction using the firm's calendar and clamps a future date to yesterday", async () => {
  const logQuery = vi.fn();
  const db = drizzle(env.pool, { schema, casing: "snake_case", logger: { logQuery } });
  const now = Date.parse("2026-11-22T22:30:00Z");
  const teamId = team("Accounting");
  const page = await getReportPage(admin(), { date: "2026-12-01", teamId }, db, now);
  expect(logQuery.mock.calls.length).toBeLessThanOrEqual(7);
  expect(page).toEqual({ now: weekStart, data: await getReports(admin(), { weekStart: "2026-11-16", teamId }, env.db, now) });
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

it("compares this week up to yesterday with the same days last week, never a part week against a whole one", async () => {
  for (const [instant, shown, through] of [["2026-11-24T10:00:00Z", weekStart, "2026-11-16"], ["2026-11-26T10:00:00Z", weekStart, "2026-11-18"], ["2026-11-23T10:00:00Z", "2026-11-16", "2026-11-15"]] as const) {
    const page = await getReportPage(owner(), {}, env.db, Date.parse(instant));
    if (typeof page === "string") throw new Error(page);
    const { data } = page;
    const rows = env.tables.dailyRollups.filter((r) => r.date >= data.previousWeekStart && r.date <= through);
    expect(data.weekStart).toBe(shown);
    expect(data.previous.seconds).toBe(rows.reduce((n, r) => n + r.seconds, 0));
    expect(data.clients.reduce((n, c) => n + c.previousSeconds, 0)).toBe(data.previous.seconds);
    expect(data.people.reduce((n, p) => n + p.previousSeconds, 0)).toBe(data.previous.seconds);
    expect(data.previousThrough).toBe(through);
  }
  // An app that still asks for the week on its Monday.
  expect((await getReports(owner(), { weekStart }, env.db, Date.parse("2026-11-23T10:00:00Z"))).previousThrough).toBe("2026-11-16");
  expect((await getReports(owner(), { weekStart }, env.db, Date.parse("2026-12-21T10:00:00Z"))).previousThrough).toBe("2026-11-22");
});

it("keeps team scope on the people, client details and answers and denies staff and foreign teams", async () => {
  const teamId = team("Accounting");
  const scoped = await getReports(admin(), { weekStart, teamId }, env.db);
  const ids = new Set(env.tables.teamMembers.filter((x) => x.teamId === teamId).map((x) => x.memberId));
  expect(scoped.teams.map((t) => t.name)).toEqual(["Accounting", "Tax"]);
  expect(new Set(scoped.people.map((p) => p.id))).toEqual(ids);
  expect(scoped.clients.every((c) => c.contributors.every((p) => ids.has(p.id)))).toBe(true);
  expect(JSON.stringify(scoped)).not.toContain("Tomás Herrera");
  await expect(getReports(admin(), { weekStart, teamId: team("Advisory") }, env.db)).rejects.toThrow(AccessError);
  await expect(getReports(owner(), { weekStart, teamId: randomUUID() }, env.db)).rejects.toThrow(AccessError);
  await expect(getReports(as("Grace Mukamana"), { weekStart }, env.db)).rejects.toThrow(AccessError);
  await expect(getReports(owner(), { weekStart: "2026-11-24" }, env.db)).rejects.toThrow(AccessError);
});

it("keeps every client option in the selected team's two weeks after filtering", async () => {
  const teamId = team("Accounting");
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
  const project = env.tables.projects.find((p) => p.code === "LKB-ACC-26")!;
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
  const read = (clientId?: string) => getReports(admin(), { weekStart, teamId: team("Accounting"), clientId }, env.db);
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

it("answers who worked on a named client as it answers the same follow-up, and refuses what it can't answer", async () => {
  const data = await getReports(owner(), { weekStart }, env.db);
  const client = data.clients.find((c) => c.id && c.contributors.some((p) => p.seconds > 0))!;
  const followUp = askReports(data, "Who worked on it?", askReports(data, "Which client had the most hours?"));
  const direct = askReports(data, `Who worked on ${client.name.toUpperCase()} this week?`);
  expect(direct).toEqual(askReports(data, "Who worked on it?", { text: "", topic: "client", client }));
  expect(direct.rows).toEqual(client.contributors);
  expect(followUp.client?.id).toBe(data.clients.find((c) => c.id)!.id);
  expect(askReports(data, `Which projects for ${client.name}?`).rows).toEqual(client.projects);
  for (const q of [`Who worked on ${client.name} last week?`, `Who did not work on ${client.name}?`, "Who worked on Nobody Ltd?"]) {
    expect(askReports(data, q).text).toContain("I can’t answer");
  }

  const [a, b] = data.clients.filter((c) => c.id) as [ReportClient, ReportClient];
  const renamed = (...names: [ReportClient, string][]) => ({ ...data, clients: data.clients.map((c) => ({ ...c, name: names.find(([n]) => n.id === c.id)?.[1] ?? c.name })) });
  expect(askReports(renamed([a, "Apex Projects"]), "Who worked on Apex Projects?").rows).toEqual(a.contributors);
  expect(askReports(renamed([a, "Harbor"], [b, "Harbor Studio"]), "Who worked on Harbor Studio?").client?.id).toBe(b.id);
  expect(askReports(renamed([a, "Port"]), "Who worked on Portside?").text).toContain("I can’t answer");
  expect(askReports(renamed([a, "It"]), "Who worked on it?").text).toContain("I can’t answer");
  expect(askReports(renamed([a, "It"]), "Who worked on It?", { text: "", topic: "client", client: b }).client?.id).toBe(a.id);
  expect(askReports(renamed([a, "MTN"]), "who worked on mtn?").client?.id).toBe(a.id);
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

it("splits the week's work into auto, corrected and unattributed hours that add up to the report's own totals", async () => {
  const report = await getReports(owner(), { weekStart }, env.db);
  const { attribution, current } = report;
  const shares = ["autoSeconds", "correctedSeconds", "unattributedSeconds", "inferredSeconds"] as const;
  expect(attribution.autoSeconds + attribution.correctedSeconds + attribution.unattributedSeconds).toBeCloseTo(current.seconds, 0);
  expect(attribution.unattributedSeconds).toBeCloseTo(current.unattributedSeconds, 0);
  for (const key of shares) {
    expect(attribution[key]).toBeGreaterThan(0);
    expect(attribution.people.reduce((n, p) => n + p[key], 0)).toBeCloseTo(attribution[key], 0);
  }
  expect(attribution.autoSeconds).toBeGreaterThan(attribution.correctedSeconds);
  for (const person of attribution.people) {
    const row = report.people.find((p) => p.id === person.id)!;
    expect(person.autoSeconds + person.correctedSeconds + person.unattributedSeconds).toBeCloseTo(row.seconds, 0);
  }
  expect(attribution.people.length).toBe(report.people.filter((p) => p.seconds > 0).length);
});

it("infers who attributed work from older desktops, counts only this week's live work and keeps to the admin's scope", async () => {
  const weekStart = "2031-05-05";
  const org = env.tables.orgs[0]!;
  const start = dayStart(weekStart, org.policy.timeZone);
  const grace = { orgId: org.id, ...as("Grace Mukamana") };
  const tomas = { orgId: org.id, ...as("Tomás Herrera") };
  const direct = randomUUID();
  await env.pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Atelier','ATEL','{}','{}',true)", [direct, org.id]);
  for (const who of [grace, tomas]) {
    await env.pool.query("insert into client_assignments (org_id,member_id,client_id) values ($1,$2,$3)", [org.id, who.memberId, direct]);
  }
  const block = (from: number, to: number, changes: Record<string, unknown> = {}) => ({
    id: String(from), revision: 1, startMs: start + from * 3_600_000, endMs: start + to * 3_600_000, kind: "work",
    clientId: direct, projectId: null, app: null, label: "Sample work", summary: null, deleted: false, confidence: null, ...changes,
  });
  const send = (scope: typeof grace, deviceId: string, ...blocks: unknown[]) =>
    desktopSync(scope, { deviceId, platform: "linux", appVersion: "2", blocks });
  const device = randomUUID();
  await send(grace, device,
    block(1 - 31 * 24, 1, { attribution: "auto" }),
    block(1, 2, { attribution: "corrected", confidence: 1 }),
    block(2, 3, { confidence: 1 }),
    block(3, 4, { confidence: 0.8 }),
    block(4, 5, { clientId: null }),
    block(5, 6, { clientId: null, attribution: "corrected" }),
    block(6, 7, { kind: "idle", clientId: null, attribution: null }),
    block(7, 8, { attribution: "auto" }),
  );
  await send(grace, device, block(7, 8, { revision: 2, deleted: true, clientId: null, attribution: null }));
  await send(tomas, randomUUID(), block(0, 2, { attribution: "auto" }));

  const hour = 3600;
  const graceRow = { id: grace.memberId, name: "Grace Mukamana", autoSeconds: 2 * hour, correctedSeconds: 2 * hour, unattributedSeconds: 2 * hour, inferredSeconds: 2 * hour };
  const tomasRow = { id: tomas.memberId, name: "Tomás Herrera", autoSeconds: 2 * hour, correctedSeconds: 0, unattributedSeconds: 0, inferredSeconds: 0 };
  const firm = await getReports(owner(), { weekStart }, env.db);
  expect(firm.attribution).toEqual({ autoSeconds: 4 * hour, correctedSeconds: 2 * hour, unattributedSeconds: 2 * hour, inferredSeconds: 2 * hour, people: [graceRow, tomasRow] });
  expect(firm.current.seconds).toBe(8 * hour);

  const scoped = await getReports(admin(), { weekStart }, env.db);
  expect(scoped.attribution).toEqual({ autoSeconds: 2 * hour, correctedSeconds: 2 * hour, unattributedSeconds: 2 * hour, inferredSeconds: 2 * hour, people: [graceRow] });
  expect(JSON.stringify(scoped.attribution)).not.toContain("Tomás Herrera");
  expect((await getReports(owner(), { weekStart, teamId: team("Advisory") }, env.db)).attribution.people).toEqual([tomasRow]);

  const atelier = await getReports(owner(), { weekStart, clientId: direct }, env.db);
  expect(atelier.attribution).toMatchObject({ autoSeconds: 4 * hour, correctedSeconds: 2 * hour, unattributedSeconds: 0, inferredSeconds: 2 * hour });
  const unattributed = await getReports(admin(), { weekStart, clientId: "unattributed" }, env.db);
  expect(unattributed.attribution).toEqual({
    autoSeconds: 0, correctedSeconds: 0, unattributedSeconds: 2 * hour, inferredSeconds: 0,
    people: [{ ...graceRow, autoSeconds: 0, correctedSeconds: 0, inferredSeconds: 0 }],
  });
});

it("gives the same billable share in Reports, Overview, People and a person's week, counting work for a billable client with no project yet", async () => {
  const range = { from: "2031-09-01", to: "2031-09-07" };
  const org = env.tables.orgs[0]!;
  const start = dayStart(range.from, org.policy.timeZone) + 9 * 3_600_000;
  const scope = { orgId: org.id, ...as("Grace Mukamana") };
  const project = env.tables.projects.find((p) => p.code === "LKB-ACC-26")!;
  const client = randomUUID();
  await env.pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Orchard','ORCH','{}','{}',true)", [client, org.id]);
  await env.pool.query("insert into client_assignments (org_id,member_id,client_id) values ($1,$2,$3)", [org.id, scope.memberId, client]);
  const block = (hour: number, clientId: string | null, projectId: string | null) => ({
    id: String(hour), revision: 1, startMs: start + hour * 3_600_000, endMs: start + (hour + 1) * 3_600_000, kind: "work",
    clientId, projectId, app: null, label: "Private sample", summary: null, deleted: false, confidence: null,
  });
  await desktopSync(scope, { deviceId: randomUUID(), platform: "windows", appVersion: "2", blocks: [
    block(0, project.clientId, project.id), block(1, client, null), block(2, null, null), block(3, null, null),
  ] });
  const shares = async () => {
    const report = (await getReports(owner(), { weekStart: range.from })).people.find((p) => p.id === scope.memberId)!;
    const person = (await getPerson(owner(), { ...range, memberId: scope.memberId })).totals;
    const overview = await getOverview(owner(), range);
    return {
      reports: report.billableSeconds / report.seconds, person: person.billableSeconds / person.seconds,
      overview: overview.billableSeconds / overview.totalSeconds, people: (await getPeople(owner(), range)).find((p) => p.memberId === scope.memberId)!.billableShare,
    };
  };
  const half = { reports: 0.5, person: 0.5, overview: 0.5, people: 0.5 };
  expect(await shares()).toEqual(half);
  await updatePolicy(owner(), { ...org.policy, coreStart: org.policy.coreStart + 60 });
  expect(await shares()).toEqual(half);
});

it("counts time on two computers once in Reports, Overview, People and a person's week, with the work that started last", async () => {
  const range = { from: "2031-10-06", to: "2031-10-12" };
  const org = env.tables.orgs[0]!;
  const start = dayStart(range.from, org.policy.timeZone) + 9 * 3_600_000;
  const scope = { orgId: org.id, ...as("Grace Mukamana") };
  const project = env.tables.projects.find((p) => p.code === "LKB-ACC-26")!;
  const client = randomUUID();
  await env.pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Two Desks','DESK','{}','{}',true)", [client, org.id]);
  await env.pool.query("insert into client_assignments (org_id,member_id,client_id) values ($1,$2,$3)", [org.id, scope.memberId, client]);
  const block = (from: number, to: number, clientId: string | null, projectId: string | null) => ({
    id: String(from), revision: 1, startMs: start + from * 60_000, endMs: start + to * 60_000, kind: "work",
    clientId, projectId, app: null, label: "Private sample", summary: null, deleted: false, confidence: null,
  });
  const send = (...blocks: unknown[]) => desktopSync(scope, { deviceId: randomUUID(), platform: "windows", appVersion: "2", blocks });
  // The desk: an hour with no client, then an hour on the project. The laptop: 20 minutes inside the first, and 30 that run into the second.
  await send(block(0, 60, null, null), block(60, 120, project.clientId, project.id));
  await send(block(10, 30, client, null), block(45, 75, client, null));

  const report = await getReports(owner(), { weekStart: range.from });
  const mine = report.people.find((p) => p.id === scope.memberId)!;
  const person = await getPerson(owner(), { ...range, memberId: scope.memberId });
  const seconds = 120 * 60;
  expect(mine.seconds).toBe(seconds);
  expect(person.totals.seconds).toBe(seconds);
  expect(person.entries.reduce((n, e) => n + (e.end - e.start) / 1000, 0)).toBe(seconds);
  expect((await getOverview(owner(), range)).totalSeconds).toBe(seconds);
  expect((await getPeople(owner(), range)).find((p) => p.memberId === scope.memberId)!.seconds).toBe(seconds);
  // 45 to 60 is the laptop's; from 60 the desk's newer work takes over.
  expect(report.clients.find((c) => c.id === client)!.seconds).toBe(35 * 60);
  expect(report.clients.find((c) => c.id === project.clientId)!.seconds).toBe(60 * 60);
  expect(report.current).toMatchObject({ seconds, unattributedSeconds: 25 * 60 });
  expect(report.attribution).toMatchObject({ unattributedSeconds: 25 * 60 });
});

it("gives a firm that uses clients but no projects the same hours in My Firm, People, Reports, the People export and a client's summary", async () => {
  const range = { from: "2031-11-03", to: "2031-11-09" };
  const org = env.tables.orgs[0]!;
  const start = dayStart(range.from, org.policy.timeZone);
  const [grace, tomas] = [as("Grace Mukamana").memberId, as("Tomás Herrera").memberId];
  const [bakery, office] = [randomUUID(), randomUUID()];
  for (const [id, name, code, billable] of [[bakery, "Hill Bakery", "HILL", true], [office, "Own office", "OWN", false]]) {
    await env.pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,$3,$4,'{}','{}',$5)", [id, org.id, name, code, billable]);
    for (const member of [grace, tomas]) await env.pool.query("insert into client_assignments (org_id,member_id,client_id) values ($1,$2,$3)", [org.id, member, id]);
  }
  const block = (from: number, to: number, clientId: string | null, kind = "work") => ({
    id: String(from), revision: 1, startMs: start + from * 3_600_000, endMs: start + to * 3_600_000, kind,
    clientId, projectId: null, app: null, label: "Private sample", summary: null, deleted: false, confidence: null,
  });
  const send = (memberId: string, ...blocks: unknown[]) => desktopSync({ orgId: org.id, memberId }, { deviceId: randomUUID(), platform: "windows", appVersion: "2", blocks });
  // Before core hours, past midnight, with idle time, and half an hour a second computer counts for the office instead.
  await send(grace, block(7, 10, bakery), block(10, 11, bakery, "idle"), block(11, 12, null), block(23, 26, bakery));
  await send(grace, block(9, 9.5, office));
  await send(tomas, block(13, 15, office), block(33, 34, bakery));

  const hour = 3600;
  const [firm, people, reports] = [await getOverview(owner(), range), await getPeople(owner(), range), await getReports(owner(), { weekStart: range.from })];
  const clients = [{ id: bakery, name: "Hill Bakery", billable: true, seconds: 6.5 * hour }, { id: office, name: "Own office", billable: false, seconds: 2.5 * hour }];
  expect(firm.byClient).toEqual(clients);
  expect(reports.clients.filter((c) => c.id).map(({ id, seconds }) => ({ id, seconds }))).toEqual(clients.map(({ id, seconds }) => ({ id, seconds })));
  expect(firm).toMatchObject({ totalSeconds: 10 * hour, billableSeconds: 6.5 * hour, unattributedSeconds: 10 * hour, logged: 2 });
  expect(reports.current).toMatchObject({ seconds: 10 * hour, billableSeconds: 6.5 * hour, unattributedSeconds: hour });
  const exported = peopleTable(people, "").rows;
  for (const [memberId, seconds] of [[grace, 7 * hour], [tomas, 3 * hour]] as const) {
    const person = people.find((p) => p.memberId === memberId)!;
    expect(person.seconds).toBe(seconds);
    expect(reports.people.find((p) => p.id === memberId)!.seconds).toBe(seconds);
    expect(String(exported.find((r) => r[0] === person.name)![3])).toBe((seconds / hour).toFixed(2));
  }

  const csv = await (await exportReports(new Request(`https://example.test/reports/export?date=${range.from}`))).text();
  for (const name of ["Total", "Hill Bakery", "Own office", "Grace Mukamana", "Tomás Herrera"]) expect(csv).toContain(name);
  expect(csv).toMatch(/Hill Bakery"?,[^,]*,"?6\.50/);
  expect(csv).toMatch(/Own office"?,[^,]*,"?2\.50/);

  for (const { id, seconds, billable } of clients) {
    const [one, report] = [await getOverview(owner(), { ...range, clientId: id }), await getReports(owner(), { weekStart: range.from, clientId: id })];
    expect(one).toMatchObject({ totalSeconds: seconds, billableSeconds: billable ? seconds : 0, logged: 2 });
    expect(report.current).toMatchObject({ seconds, billableSeconds: billable ? seconds : 0 });
    expect((await getPeople(owner(), { ...range, clientId: id })).map((p) => p.memberId).sort()).toEqual([grace, tomas].sort());
    expect((await getOverview(owner(), { ...range, billable })).totalSeconds).toBe(seconds);
    const summary = await getClientSummary(owner(), { ...range, clientId: id });
    expect(summary).toMatchObject({ workedSeconds: seconds, billableSeconds: billable ? seconds : 0, people: 2, projects: [{ name: "No project", seconds }] });
    expect(clientText(summary)).toContain(`tracked ${(seconds / hour).toFixed(2)} h for`);
  }
  const monday = { from: range.from, to: range.from };
  expect((await getOverview(owner(), { ...monday, clientId: bakery })).totalSeconds).toBe(3.5 * hour);
});

it("follows a client's billable setting in My Firm, People, a person's week and Client summary as Reports does, without a new sync", async () => {
  const range = { from: "2031-12-01", to: "2031-12-07" };
  const org = env.tables.orgs[0]!;
  const start = dayStart(range.from, org.policy.timeZone);
  const scope = { orgId: org.id, ...as("Grace Mukamana") };
  const project = env.tables.projects.find((p) => p.code === "LKB-ACC-26")!;
  const [off, on] = [randomUUID(), randomUUID()];
  for (const [id, name, code, billable] of [[off, "Quiet Mill", "MILL", false], [on, "Loud Forge", "FORGE", true]]) {
    await env.pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,$3,$4,'{}','{}',$5)", [id, org.id, name, code, billable]);
    await env.pool.query("insert into client_assignments (org_id,member_id,client_id) values ($1,$2,$3)", [org.id, scope.memberId, id]);
  }
  const block = (from: number, to: number, clientId: string | null, projectId: string | null = null, kind = "work") => ({
    id: String(from), revision: 1, startMs: start + from * 3_600_000, endMs: start + to * 3_600_000, kind,
    clientId, projectId, app: null, label: "Private sample", summary: null, deleted: false, confidence: null,
  });
  await desktopSync(scope, { deviceId: randomUUID(), platform: "windows", appVersion: "2", blocks: [
    block(9, 10, off), block(10, 12, on), block(12, 13, null), block(13, 17, project.clientId, project.id), block(17, 18, null, null, "idle"),
  ] });

  const hour = 3600;
  const read = async () => {
    const [firm, report] = [await getOverview(owner(), range), await getReports(owner(), { weekStart: range.from })];
    const person = (await getPeople(owner(), range)).find((p) => p.memberId === scope.memberId)!;
    const own = await getPerson(owner(), { ...range, memberId: scope.memberId });
    const byClient: Record<string, number[]> = {};
    for (const clientId of [off, on]) byClient[clientId] = [
      (await getOverview(owner(), { ...range, clientId })).billableSeconds,
      (await getReports(owner(), { weekStart: range.from, clientId })).current.billableSeconds,
      (await getClientSummary(owner(), { ...range, clientId })).billableSeconds,
    ];
    return {
      billable: [firm.billableSeconds, report.current.billableSeconds, person.billableShare! * person.seconds, own.totals.billableSeconds].map(Math.round),
      byClient,
      still: {
        seconds: [firm.totalSeconds, report.current.seconds, person.seconds, own.totals.seconds],
        idle: [person.idleSeconds, own.totals.idleSeconds], project: [firm.withProjectSeconds, own.totals.withProjectSeconds], clients: firm.byClient.map((c) => [c.id, c.seconds]),
      },
    };
  };
  const all = (n: number, x: number) => Array<number>(n).fill(x);
  const before = await read();
  expect(before.billable).toEqual(all(4, 6 * hour));
  expect(before.byClient).toEqual({ [off]: all(3, 0), [on]: all(3, 2 * hour) });
  expect(before.still).toMatchObject({ seconds: all(4, 8 * hour), idle: all(2, hour), project: all(2, 4 * hour) });

  await updateClient(owner(), off, { billable: true });
  const turnedOn = await read();
  expect(turnedOn.billable).toEqual(all(4, 7 * hour));
  expect(turnedOn.byClient).toEqual({ [off]: all(3, hour), [on]: all(3, 2 * hour) });
  expect(turnedOn.still).toEqual(before.still);

  await updateClient(owner(), on, { billable: false });
  const turnedOff = await read();
  expect(turnedOff.billable).toEqual(all(4, 5 * hour));
  expect(turnedOff.byClient).toEqual({ [off]: all(3, hour), [on]: all(3, 0) });
  expect(turnedOff.still).toEqual(before.still);
});
