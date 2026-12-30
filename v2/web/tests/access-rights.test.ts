import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  approveTimesheets, createClient, getAttendance, getAudit, getCatalog, getDirectory, getMe, getMyTeam, getOverview, getPeople, getPerson, getSettings, getTimesheets,
  getTotals, logExport, pickPerson, recordLeave, removeLeave, setAccess, startTeam, updateMember, ValidationError,
} from "@/lib/data";
import { AccessError, dashboardAccess } from "@/lib/data/access";
import { getClientSummary } from "@/lib/data/client-summary";
import { editDirectory } from "@/lib/data/directory";
import { getReports } from "@/lib/data/reports";
import type { AccessInput } from "@/lib/data/settings";
import { FEWEST, totals } from "@/lib/data/totals-only";
import { asAdmin } from "@/lib/db/client";
import { emptyTables } from "@/lib/db/store";
import type { Tables } from "@/lib/domain/model";
import { pages } from "@/lib/pages";
import { totalsTable } from "@/lib/tables";
import { freshDatabase, NOW, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const as = (name: string) => ({ memberId: id(name) });
const team = (name: string) => env.tables.teams.find((t) => t.name === name)!.id;
const raw = (name: string, q: ReturnType<typeof sql>) => asAdmin(env.db, id(name), (tx) => tx.execute(q));
const none: AccessInput = { firm: null, teams: {}, leave: false, approve: false, export: false, add: false };
const give = (name: string, input: Partial<AccessInput>) => setAccess(as("Paul Mwangi"), id(name), { ...none, ...input }, env.db);
const WEEK = { from: "2026-11-16", to: "2026-11-22" };
const MONTH = { from: "2026-11-01", to: "2026-11-30" };

beforeAll(async () => {
  env = await seededDatabase();
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("gives everyone who was an admin exactly what they had when the database is updated", async () => {
  const fresh = await freshDatabase();
  const c = new Client({ connectionString: fresh.url });
  await c.connect();
  const run = async (from: string, to: string) => {
    for (const f of (await readdir("drizzle")).filter((x) => x.endsWith(".sql") && x >= from && x < to).sort()) {
      for (const q of (await readFile(`drizzle/${f}`, "utf8")).split("--> statement-breakpoint")) await c.query(q);
    }
  };
  try {
    await run("0000", "0027");
    const [org, a, b, firm, scoped, staff] = Array.from({ length: 6 }, () => randomUUID());
    await c.query("insert into orgs (id, name, short_name, domains, policy, retention) values ($1, 'Firm', 'Firm', '{}', '{}', '{}')", [org]);
    await c.query("insert into teams (id, org_id, name) values ($1, $3, 'A'), ($2, $3, 'B')", [a, b, org]);
    await c.query(`insert into members (id, org_id, email, name, title, role, admin_scope, status) values
      ($1, $4, 'a@x.example', 'Firm admin', '', 'admin', 'org', 'active'), ($2, $4, 'b@x.example', 'Team admin', '', 'admin', 'teams', 'active'),
      ($3, $4, 'c@x.example', 'Staff', '', 'employee', null, 'active')`, [firm, scoped, staff, org]);
    await c.query("insert into team_members (org_id, team_id, member_id, is_admin_scope) values ($1, $2, $4, true), ($1, $3, $4, false), ($1, $3, $5, false)", [org, a, b, scoped, staff]);
    await run("0027", "9");
    expect((await c.query("select member_id, team_id, level from access_grants order by team_id nulls first")).rows)
      .toEqual([{ member_id: firm, team_id: null, level: "everything" }, { member_id: scoped, team_id: a, level: "everything" }]);
    expect((await c.query("select id from members where can_leave and can_approve and can_export and can_add order by name")).rows).toEqual([{ id: firm }, { id: scoped }]);
    expect((await c.query("select id from members where can_leave or can_approve or can_export or can_add")).rowCount).toBe(2);
  } finally {
    await c.end();
    await fresh.drop();
  }
});

describe("statistics", () => {
  const hr = "Mercy Atieno";
  beforeAll(() => give(hr, { firm: "statistics", leave: true }));
  afterAll(() => give(hr, {}));

  it("opens totals and nothing about a person, in the module and in Postgres", async () => {
    const { db } = env;
    const s = as(hr);
    expect(pages(await getMe(s, db))).toEqual(["/totals", "/my-week", "/attendance", "/clients"]);
    const person = { ...WEEK, memberId: id("Grace Mukamana") };
    const reads: [string, () => Promise<unknown>][] = [
      ["overview", () => getOverview(s, WEEK, NOW, db)], ["people", () => getPeople(s, WEEK, db)], ["person", () => getPerson(s, person, db)],
      ["directory", () => getDirectory(s, db)], ["settings", () => getSettings(s, db)], ["audit", () => getAudit(s, MONTH, 10, db)],
      ["reports", () => getReports(s, { weekStart: WEEK.from }, db, NOW)], ["timesheets", () => getTimesheets(s, { weekStart: WEEK.from }, db)],
      ["client summary", () => getClientSummary(s, { clientId: env.tables.clients[0]!.id, ...WEEK }, db)],
      ["export", () => logExport(s, "Team totals", db)],
    ];
    for (const [name, read] of reads) await expect(read(), name).rejects.toThrow(AccessError);
    const list = await getCatalog(s, WEEK, db);
    expect(list).toMatchObject({ canEdit: false, showsHours: false, assignable: { teams: [], members: [] } });
    expect(list.clients.length).toBeGreaterThan(5);
    expect(list.clients.every((c) => c.seconds === 0)).toBe(true);
    for (const m of env.tables.members.filter((m) => m.name !== hr)) expect(JSON.stringify(list)).not.toContain(m.name);
    for (const table of ["blocks", "daily_rollups", "timesheets", "timesheet_lines", "devices", "client_assignments", "audit_log"]) {
      expect((await raw(hr, sql`select * from ${sql.identifier(table)}`)).rows, table).toEqual([]);
    }
  });

  it("shows the firm's totals for a finished week and no one's name", async () => {
    const data = await getTotals(as(hr), {}, NOW, env.db);
    expect(data).toMatchObject({ weekStart: WEEK.from, later: null });
    const firm = data.scopes[0]!;
    if (firm.hidden) throw new Error("The whole firm is large enough to show");
    const owner = await getReports(as("Paul Mwangi"), { weekStart: WEEK.from }, env.db, NOW);
    expect(firm.seconds).toBeCloseTo(owner.current.seconds, 0);
    expect(firm.billableSeconds).toBeCloseTo(owner.current.billableSeconds, 0);
    expect(firm.weeks?.people).toBe(40);
    const written = JSON.stringify(data);
    for (const m of env.tables.members) expect(written).not.toContain(m.name);
    expect((await getTotals(as(hr), { date: "2026-11-25" }, NOW, env.db)).weekStart).toBe(WEEK.from);
  });

  it("looks after leave, with its type, and shows no hours beside it", async () => {
    const data = await getAttendance(as(hr), MONTH, NOW, env.db);
    expect(data.people).toHaveLength(40);
    expect(data.people.every((p) => p.daysWorked === null && p.cells.every((c) => c.seconds === 0 && (c.kind === "leave" || c.kind === "before")))).toBe(true);
    expect(data).toMatchObject({ showsHours: false });
    expect(data.leave.map((l) => l.type)).toContain("Sick leave");
    const made = await recordLeave(as(hr), { memberId: id("Ken Baraka"), type: "Annual leave", startsOn: "2026-12-14", endsOn: "2026-12-15" }, env.db);
    await removeLeave(as(hr), made, env.db);
  });

  it("is refused to staff, and to someone who already sees it all", async () => {
    await expect(getTotals(as("Grace Mukamana"), {}, NOW, env.db)).rejects.toThrow(AccessError);
    await expect(getTotals(as("Paul Mwangi"), {}, NOW, env.db)).rejects.toThrow("in full");
  });
});

describe("the switches", () => {
  const lead = "Hana Tesfaye";
  beforeAll(() => give(lead, { teams: { [team("Accounting")]: "everything" } }));
  afterAll(() => give(lead, {}));

  it("each refuse their part to someone who sees the team without them", async () => {
    const { db } = env;
    const s = as(lead);
    expect((await getPeople(s, WEEK, db)).length).toBeGreaterThan(5);
    expect(pages(await getMe(s, db))).not.toContain("/timesheets");
    const sheet = env.tables.timesheets.find((x) => x.status === "submitted" && x.memberId === id("Grace Mukamana"))!;
    await expect(getTimesheets(s, { weekStart: WEEK.from }, db)).rejects.toThrow("approve weeks");
    await expect(approveTimesheets(s, [{ id: sheet.id, version: 1 }], db)).rejects.toThrow("approve weeks");
    await expect(logExport(s, "People", db)).rejects.toThrow("export");
    await expect(createClient(s, { name: "Fern", code: "FRN", billable: true } as never, db)).rejects.toThrow("add people and clients");
    await expect(recordLeave(s, { memberId: id("Grace Mukamana"), type: "Annual leave", startsOn: "2026-12-14", endsOn: "2026-12-15" }, db)).rejects.toThrow("leave");
    expect((await raw(lead, sql`update timesheets set status = 'rejected', review_note = 'Check' where id = ${sheet.id}`)).rowCount).toBe(0);
    expect((await raw(lead, sql`update clients set name = 'Changed'`)).rowCount).toBe(0);
    await expect(raw(lead, sql`insert into access_grants (org_id, member_id, level) values (${env.tables.orgs[0]!.id}, ${id(lead)}, 'everything')`)).rejects.toThrow();
  });

  it("without Leave, show the days someone is away and never the type", async () => {
    const data = await getAttendance(as(lead), MONTH, NOW, env.db);
    expect(data.leave.length).toBeGreaterThan(0);
    expect(new Set(data.leave.map((l) => l.type))).toEqual(new Set(["Away"]));
    expect(data.leave.some((l) => l.editable)).toBe(false);
    expect((await raw(lead, sql`select * from leave`)).rows).toEqual([]);
    const made = await recordLeave(as("Paul Mwangi"), { memberId: id("Grace Mukamana"), type: "Sick leave", startsOn: "2026-12-14", endsOn: "2026-12-14" }, env.db);
    const now = new Date();
    const month = { from: `${now.toISOString().slice(0, 7)}-01`, to: `${now.toISOString().slice(0, 7)}-28` };
    const seen = JSON.stringify(await getAudit(as(lead), { from: month.from, to: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) }, 500, env.db));
    expect(seen).not.toContain("Sick leave");
    expect((await raw(lead, sql`select * from audit_log where target like '%/leave:%'`)).rows).toEqual([]);
    await removeLeave(as("Paul Mwangi"), made, env.db);
  });

  it("log each download", async () => {
    await logExport(as("Diane Ingabire"), "People, xlsx", env.db);
    const { rows } = await env.pool.query("select action, target, detail from audit_log where action = 'table.exported'");
    expect(rows).toEqual([{ action: "table.exported", target: `member:${id("Diane Ingabire")}`, detail: "People, xlsx" }]);
  });
});

describe("giving access", () => {
  it("is for owners only, never changes an owner, and takes everything away when nothing is chosen", async () => {
    const { db } = env;
    await expect(setAccess(as("Diane Ingabire"), id("Eric Nkurunziza"), { ...none, firm: "everything" }, db)).rejects.toThrow(AccessError);
    await expect(give("Paul Mwangi", { firm: "statistics" })).rejects.toThrow("already sees");
    await give("Eric Nkurunziza", { firm: "statistics", teams: { [team("Tax")]: "everything", [team("Accounting")]: "statistics" }, export: true });
    const eric = (await getSettings(as("Paul Mwangi"), db)).members.find((m) => m.id === id("Eric Nkurunziza"))!;
    expect(eric).toMatchObject({ role: "admin", access: { firm: "statistics", teams: { [team("Tax")]: "everything" }, export: true } });
    await give("Eric Nkurunziza", { export: true });
    expect((await env.pool.query("select role, can_export from members where id = $1", [id("Eric Nkurunziza")])).rows).toEqual([{ role: "employee", can_export: false }]);
    expect((await env.pool.query("select detail from audit_log where action = 'member.access_changed' and target = $1 order by at", [`member:${id("Eric Nkurunziza")}`])).rows.map((r) => r.detail))
      .toEqual(["own time only to Everything for Tax; Statistics for the whole firm; export", "Everything for Tax; Statistics for the whole firm; export to own time only"]);
  });

  it("tells a team from the whole firm even when the team is named like it", async () => {
    const { db, pool } = env;
    await editDirectory(as("Paul Mwangi"), { kind: "createTeam", name: "the whole firm" }, db);
    const teamId = (await pool.query("select id from teams where name = 'the whole firm'")).rows[0].id;
    await give("Eric Nkurunziza", { firm: "everything" });
    await give("Eric Nkurunziza", { teams: { [teamId]: "everything" } });
    expect((await pool.query("select team_id, level from access_grants where member_id = $1", [id("Eric Nkurunziza")])).rows).toEqual([{ team_id: teamId, level: "everything" }]);
    await give("Eric Nkurunziza", {});
    await pool.query("delete from teams where id = $1", [teamId]);
  });

  it("doesn't leave an approver's people without one", async () => {
    await expect(give("Patrick Mugisha", { teams: { [team("Tax")]: "statistics" } })).rejects.toThrow(/as their approver/);
    expect((await env.pool.query("select role from members where id = $1", [id("Patrick Mugisha")])).rows).toEqual([{ role: "approver" }]);
  });
});

describe("a function lead's own team", () => {
  const lead = "Kwame Mensah";
  const reload = async () => (await getMyTeam(as(lead), env.db));

  it("starts with the people who already name them, inside their department", async () => {
    const { db, pool } = env;
    const before = await reload();
    expect(before).toMatchObject({ id: null, department: "Advisory" });
    expect(before.people.every((p) => env.tables.teamMembers.some((r) => r.memberId === p.id && r.teamId === team("Advisory")))).toBe(true);
    await expect(getMyTeam(as("Grace Mukamana"), db)).rejects.toThrow(AccessError);
    await expect(startTeam(as("Grace Mukamana"), "Mine", db)).rejects.toThrow(AccessError);
    await expect(startTeam(as(lead), "accounting", db)).rejects.toThrow(ValidationError);
    await pool.query("update members set approver_id = null where approver_id = $1 and id <> $2", [id(lead), id("Aoife Byrne")]);
    await startTeam(as(lead), "Deals", db);
    const mine = await reload();
    expect(mine).toMatchObject({ name: "Deals", department: "Advisory" });
    expect(mine.people.filter((p) => p.joined).map((p) => p.name)).toEqual(["Aoife Byrne"]);
    expect((await getPeople(as(lead), WEEK, db)).map((p) => p.name)).toEqual(["Aoife Byrne"]);
    expect(pages(await getMe(as(lead), db))).toEqual(["/overview", "/my-week", "/attendance", "/people", "/directory", "/team", "/timesheets", "/reports", "/intelligence", "/clients", "/settings"]);
    expect((await getTimesheets(as(lead), { weekStart: WEEK.from }, db)).people.map((p) => p.name)).toEqual(["Aoife Byrne"]);
  });

  it("takes only employees of the department who aren't on another lead's team, and logs each pick", async () => {
    const { db, pool } = env;
    await pickPerson(as(lead), id("Wen Liu"), true, db);
    for (const name of ["Grace Mukamana", "Paul Mwangi", "Diane Ingabire", lead]) await expect(pickPerson(as(lead), id(name), true, db), name).rejects.toThrow(AccessError);
    await expect(pickPerson(as("Aoife Byrne"), id("Wen Liu"), true, db)).rejects.toThrow(AccessError);
    await expect(pickPerson(as("Diane Ingabire"), id("Wen Liu"), true, db)).rejects.toThrow(AccessError);
    await pool.query("update members set role = 'approver', approver_id = null where id = $1", [id("Theo Rukundo")]);
    await pool.query("delete from team_members where member_id = $1", [id("Theo Rukundo")]);
    await expect(startTeam(as("Theo Rukundo"), "Second", db)).rejects.toThrow("department");
    await pool.query("insert into team_members (org_id, team_id, member_id) values ($1, $2, $3)", [env.tables.orgs[0]!.id, team("Advisory"), id("Theo Rukundo")]);
    await startTeam(as("Theo Rukundo"), "Second", db);
    await expect(pickPerson(as("Theo Rukundo"), id("Wen Liu"), true, db)).rejects.toThrow("another lead");
    expect((await getMyTeam(as("Theo Rukundo"), db)).people.find((p) => p.name === "Wen Liu")).toMatchObject({ joined: false, otherTeam: "Deals" });
    const { rows } = await pool.query("select detail from audit_log where action = 'member.teams_changed' and target = $1", [`member:${id("Wen Liu")}`]);
    expect(rows).toHaveLength(1);
    expect(rows[0].detail).toMatch(/^Added to /);
  });

  it("stays in sight of the department's director and the owner, and leaves the lead's own week to them", async () => {
    const { db } = env;
    await give("Ivan Petrov", { teams: { [team("Advisory")]: "everything" }, approve: true });
    const director = await getMe(as("Ivan Petrov"), db);
    expect(director.teams.map((t) => t.name).sort()).toEqual(["Advisory", "Deals", "Second"]);
    const seen = (await getPeople(as("Ivan Petrov"), WEEK, db)).map((p) => p.name);
    expect(seen).toEqual(expect.arrayContaining(["Wen Liu", "Aoife Byrne", lead]));
    expect((await getTimesheets(as(lead), { weekStart: WEEK.from }, db)).people.map((p) => p.name)).not.toContain(lead);
    await expect(getPerson(as(lead), { ...WEEK, memberId: id("Tomás Herrera") }, db)).rejects.toThrow(AccessError);
    await pickPerson(as(lead), id("Wen Liu"), false, db);
    await expect(getPerson(as(lead), { ...WEEK, memberId: id("Wen Liu") }, db)).rejects.toThrow(AccessError);
    await give("Ivan Petrov", {});
  });

  it("goes with the person when an owner moves them to another department or changes the lead's role", async () => {
    const { db } = env;
    await editDirectory(as("Paul Mwangi"), { kind: "team", memberId: id("Aoife Byrne"), teamId: team("Tax") }, db);
    expect((await getPeople(as(lead), WEEK, db))).toEqual([]);
    await updateMember(as("Paul Mwangi"), id(lead), { role: "employee", teamIds: [team("Advisory")] }, db);
    await expect(getPeople(as(lead), WEEK, db)).rejects.toThrow(AccessError);
    await expect(pickPerson(as(lead), id("Wen Liu"), true, db)).rejects.toThrow(AccessError);
  });

  it("is theirs to take up again, under the same name, when they become an approver again", async () => {
    const { db } = env;
    await updateMember(as("Paul Mwangi"), id(lead), { role: "approver", teamIds: [team("Advisory")] }, db);
    expect(await reload()).toMatchObject({ id: null, name: "Deals", department: "Advisory" });
    await startTeam(as(lead), "Deals", db);
    expect(await reload()).toMatchObject({ id: expect.any(String), name: "Deals" });
    await pickPerson(as(lead), id("Wen Liu"), true, db);
    await give(lead, { firm: "everything", approve: true });
    await pickPerson(as(lead), id("Wen Liu"), false, db);
    await give(lead, { teams: { [team("Accounting")]: "everything" } });
    expect((await getMe(as(lead), db)).leads).toBe(false);
    await expect(reload()).rejects.toThrow(AccessError);
    await expect(pickPerson(as(lead), id("Wen Liu"), true, db)).rejects.toThrow(AccessError);
  });

  it("never gets someone another lead is picking at that moment", async () => {
    const { db, pool } = env;
    const orgId = env.tables.orgs[0]!.id;
    const inTeam = env.tables.teamMembers.filter((r) => r.teamId === team("Operations")).map((r) => r.memberId);
    const [first, second, person] = env.tables.members.filter((m) => m.role === "employee" && inTeam.includes(m.id)).map((m) => m.id) as [string, string, string];
    await pool.query("update members set role = 'approver', approver_id = null where id = any($1)", [[first, second]]);
    await pool.query("update members set approver_id = $1 where id = $2", [second, person]);
    await startTeam({ memberId: first }, "Front desk", db);
    const picking = await pool.connect();
    try {
      await picking.query("begin");
      await picking.query("select set_config('app.admin_id', $1, true)", [first]);
      expect((await picking.query("select app_pick_person($1, true) as result", [person])).rows).toEqual([{ result: "ok" }]);
      const starting = startTeam({ memberId: second }, "Back office", db);
      await expect.poll(async () => (await pool.query("select count(*)::int n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rows[0].n, { timeout: 10_000 }).toBe(1);
      await picking.query("commit");
      await starting;
    } finally {
      await picking.query("rollback");
      picking.release();
    }
    const { rows } = await pool.query("select t.name from team_members r join teams t on t.id = r.team_id where r.org_id = $1 and r.member_id = $2 and t.lead_id is not null", [orgId, person]);
    expect(rows).toEqual([{ name: "Front desk" }]);
  });
});

describe("team totals never come down to fewer than four people", () => {
  const WEEKDAY = "2026-11-18";
  /** A firm from teams of people, each with the clients they worked on; the viewer is its HR. */
  function firm(teams: Record<string, number[]>, work: Record<number, Record<string, number>>, everything: string[] = [], whole = true, share: (n: number, client: string) => number = () => 1): Tables {
    const t = emptyTables();
    const orgId = "org";
    t.orgs = [{ id: orgId, name: "Firm", shortName: "Firm", domains: [], policy: { timeZone: "UTC", coreStart: 480, coreEnd: 1020, workingDays: [1, 2, 3, 4, 5], leaveTypes: [], deadlineDay: 5, deadlineTime: 1080 }, retention: { activityMonths: 13, timesheetYears: 7 } }];
    const person = (n: number | "hr") => ({ id: `p${n}`, orgId, email: "", name: `Person ${n}`, title: "", role: n === "hr" ? "admin" as const : "employee" as const, status: "active" as const, canLeave: false, canApprove: false, canExport: false, canAdd: false });
    t.members = [person("hr"), ...Object.keys(work).map((n) => person(Number(n)))];
    t.teams = Object.keys(teams).map((name) => ({ id: name, orgId, name }));
    t.teamMembers = Object.entries(teams).flatMap(([teamId, ns]) => ns.map((n) => ({ orgId, teamId, memberId: `p${n}` })));
    t.clients = [...new Set(Object.values(work).flatMap((w) => Object.keys(w)))].map((c) => ({ id: c, orgId, name: `Client ${c}`, code: c, aliases: [], domains: [], emailDomains: [], billable: true }));
    t.dailyRollups = Object.entries(work).flatMap(([n, w]) => Object.entries(w).map(([clientId, seconds]) => ({ orgId, memberId: `p${n}`, date: WEEKDAY, clientId, seconds, billableSeconds: seconds * share(Number(n), clientId), coreSeconds: 0, idleSeconds: 0 })));
    t.accessGrants = [
      ...(whole ? [{ orgId, memberId: "phr", teamId: null, level: "statistics" as const }] : Object.keys(teams).map((teamId) => ({ orgId, memberId: "phr", teamId, level: "statistics" as const })).filter((g) => !everything.includes(g.teamId))),
      ...everything.map((teamId) => ({ orgId, memberId: "phr", teamId, level: "everything" as const })),
    ];
    return t;
  }
  const run = (t: Tables) => totals(t, dashboardAccess(t, { memberId: "phr" }), "2026-11-16");
  const same = (n: number, from = 0, client = "a") => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + from, { [client]: 3600 * (i + 1) }]));
  const hidden = (t: Tables) => run(t).filter((x) => x.hidden).map((x) => x.name);
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => i + from);

  it("hides small teams, and the next one when they could be worked out from the rest", () => {
    const work = same(28);
    expect(hidden(firm({ A: range(0, 19), B: range(19, 23), C: range(23, 26), D: range(26, 28) }, work))).toEqual(["C", "D"]);
    // Only D is small, so the firm less A, B and C would be D. C goes too, being the smallest of them.
    expect(hidden(firm({ A: range(0, 14), B: range(14, 21), C: range(21, 26), D: range(26, 28) }, work))).toEqual(["C", "D"]);
    // Without the firm's total there is nothing to subtract from.
    expect(hidden(firm({ A: range(0, 14), B: range(14, 26), D: range(26, 28) }, work, [], false))).toEqual(["D"]);
  });

  it("counts people who recorded time that week, not names on the team, and not people the viewer already sees", () => {
    const t = firm({ A: range(0, 5) }, same(5));
    t.dailyRollups = t.dailyRollups.filter((r) => Number(r.memberId.slice(1)) < 3);
    expect(hidden(t)).toEqual(["Whole firm", "A"]);
    expect(hidden(firm({ A: range(0, 10), B: range(10, 13) }, same(13), ["A"]))).toEqual(["Whole firm", "B"]);
  });

  it("puts clients few people worked on together, with enough people behind them", () => {
    const [scope] = run(firm({}, { ...same(6), 6: { a: 60, b: 7200 }, 7: { c: 1800 } }));
    expect(scope).toMatchObject({ hidden: false, clients: [{ name: "Other clients" }] });
    const [wide] = run(firm({}, { ...same(6), ...same(5, 10, "b"), 20: { c: 60 }, 21: { d: 60 }, 22: { e: 60 }, 23: { f: 60 } }));
    expect(wide).toMatchObject({ clients: [{ name: "Client a" }, { name: "Client b" }, { name: "Other clients", seconds: 240 }] });
  });

  it("never names a private client, even when only the viewer or people they see in full worked on it", () => {
    const t = firm({ A: range(5, 7) }, { ...same(5), 5: { z: 600 }, 6: { z: 600 } }, ["A"]);
    t.dailyRollups.push({ ...t.dailyRollups[0]!, memberId: "phr", clientId: "z", seconds: 600, billableSeconds: 600 });
    expect(run(t)[0]).toMatchObject({ clients: [{ name: "Client a" }, { name: "Client z", seconds: 1800 }] });
    t.clients.find((c) => c.id === "z")!.private = true;
    expect(run(t)[0]).toMatchObject({ clients: [{ name: "Client a" }, { name: "Other clients", seconds: 1800 }] });
  });

  it("leaves out the billable hours when too few people's billable or non-billable time is behind them", () => {
    const only = (n: number, bills: boolean) => run(firm({}, same(8), [], true, (p) => Number(p < n === bills)))[0];
    for (const bills of [true, false]) {
      expect(only(1, bills)).toMatchObject({ hidden: false, billableSeconds: null });
      expect(only(3, bills)).toMatchObject({ hidden: false, billableSeconds: null });
      expect(only(4, bills)).toMatchObject({ billableSeconds: expect.any(Number) });
    }
    // Everyone bills client a and no one bills b, except person 0: total less client a would be that one person's hours.
    const work = Object.fromEntries(range(0, 8).map((n) => [n, { a: 3600, b: 600 }]));
    expect(run(firm({}, work, [], true, (n, c) => Number(c === "a" || n === 0)))[0]).toMatchObject({ billableSeconds: null });
    expect(run(firm({}, work, [], true, (_, c) => Number(c === "a")))[0]).toMatchObject({ billableSeconds: 8 * 3600 });
    // The firm less A would be B's one billing person, so the firm keeps its share and A gives up its own.
    const two = run(firm({ A: range(0, 10), B: range(10, 15) }, same(15), [], true, (n) => Number(n < 5 || n === 10)));
    expect(two.map((x) => (x.hidden ? "hidden" : x.billableSeconds === null ? "left out" : "shown"))).toEqual(["shown", "left out", "left out"]);
  });

  it("counts the weeks in only among enough people who are still active", () => {
    const t = firm({ A: range(0, 5), B: range(5, 12) }, same(12));
    t.members.filter((m) => ["p0", "p1", "p2", "p3"].includes(m.id)).forEach((m) => { m.status = "deactivated"; });
    t.timesheets = [{ id: "s", orgId: "org", memberId: "p4", weekStart: "2026-11-16", status: "submitted", version: 1 } as Tables["timesheets"][number]];
    const [whole, a, b] = run(t);
    expect(a).toMatchObject({ hidden: false, weeks: null });
    // The firm less B would be A's one active person.
    expect([whole, b].map((x) => !x!.hidden && x!.weeks)).toEqual([{ sent: 1, people: 9 }, null]);
    expect(totalsTable({ orgName: "Firm", weekStart: "2026-11-16", earlier: "", later: null, scopes: [a!] }, "week").rows[0]).toEqual(["A", "Total", expect.anything(), expect.anything(), null, null]);
  });

  it("leaves out the weeks in of a team where everyone the viewer doesn't know has left", () => {
    const t = firm({ A: range(0, 5), B: range(5, 12) }, same(12));
    t.members.filter((m) => ["p0", "p1", "p2", "p3", "p4"].includes(m.id)).forEach((m) => { m.status = "deactivated"; });
    const [whole, a, b] = run(t);
    expect(a).toMatchObject({ hidden: false, weeks: null });
    expect([whole, b].map((x) => !x!.hidden && x!.weeks)).toEqual([{ sent: 0, people: 8 }, { sent: 0, people: 7 }]);
  });

  it("holds for any mix of teams, overlaps and clients", () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let shownTeams = 0;
    let namedClients = 0;
    let billableShown = 0;
    let billableLeftOut = 0;
    for (let round = 0; round < 400; round++) {
      const people = 4 + rand(30);
      const work = Object.fromEntries(range(0, people).map((n) => [n, Object.fromEntries(range(0, 1 + rand(3)).map(() => ["abcdef"[rand(6)]!, 600 * (1 + rand(50))]))]));
      const teams = Object.fromEntries(range(0, 1 + rand(5)).map((k) => [`T${k}`, range(0, people).filter(() => rand(3) === 0)]));
      const everything = rand(3) === 0 ? ["T0"] : [];
      const odd = rand(3) ? rand(people) : -1;
      const bills = (n: number, c: string) => (n === odd ? 0.5 : Number("abcd".includes(c)));
      const t = firm(teams, work, everything, rand(4) > 0, bills);
      for (const m of t.members) if (m.id !== "phr" && rand(6) === 0) m.status = "deactivated";
      if (dashboardAccess(t, { memberId: "phr" }).totalTeamIds?.length === everything.length) continue;
      const known = new Set(everything.flatMap((x) => teams[x]!));
      const inScope = (scope: { id: string | null }, n: number) => scope.id === null || teams[scope.id]!.includes(n);
      const shown = run(t).filter((x) => !x.hidden);
      const strangers = range(0, people).filter((n) => !known.has(n));
      const groups = new Map<string, number[]>();
      for (const n of strangers) {
        const key = shown.map((x) => Number(inScope(x, n))).join("");
        if (key.includes("1")) groups.set(key, [...(groups.get(key) ?? []), n]);
      }
      for (const [key, ns] of groups) {
        expect(ns.length, `round ${round}`).toBeGreaterThanOrEqual(FEWEST);
        for (const [i, x] of shown.entries()) {
          if (key[i] !== "1" || x.hidden) continue;
          for (const c of x.clients.filter((c) => c.name !== "Other clients")) {
            const on = ns.filter((n) => work[n]![c.name.slice(7)]).length;
            expect(on === 0 || on >= FEWEST, `round ${round}, ${c.name}`).toBe(true);
            namedClients++;
          }
        }
      }
      // Every way of taking the clients someone can tell apart from the billable hours leaves no one or enough people.
      const cells = (scopes: typeof shown, who: number[]) => Object.values(Object.groupBy(who, (n) => scopes.map((x) => Number(inScope(x, n))).join(""))).filter((ns) => scopes.some((x) => inScope(x, ns![0]!))) as number[][];
      const withShare = shown.filter((x) => !x.hidden && x.billableSeconds !== null);
      billableShown += withShare.length;
      billableLeftOut += shown.length - withShare.length;
      const line = (n: number, c: string) => (shown.some((x) => !x.hidden && inScope(x, n) && x.clients.some((y) => y.name === `Client ${c}`)) ? c : "other");
      const worked = strangers.filter((n) => Object.keys(work[n]!).length);
      for (const ns of cells(withShare, worked)) {
        const where = (n: number, c: string) => `${shown.map((x) => Number(inScope(x, n))).join("")} ${line(n, c)}`;
        const lines = [...new Set(ns.flatMap((n) => Object.keys(work[n]!).map((c) => where(n, c))))];
        const mixes = lines.filter((l) => new Set(ns.flatMap((n) => Object.keys(work[n]!).filter((c) => where(n, c) === l).map((c) => bills(n, c)))).size > 1 || ns.some((n) => n === odd && Object.keys(work[n]!).some((c) => where(n, c) === l)));
        for (let mask = 0; mask < 2 ** Math.min(mixes.length, 10); mask++) {
          const left = ns.filter((n) => Object.keys(work[n]!).some((c) => {
            const i = mixes.indexOf(where(n, c));
            return i >= 0 && (mask & (2 ** i) ? bills(n, c) < 1 : bills(n, c) > 0);
          })).length;
          expect(left === 0 || left >= FEWEST, `round ${round}, ${left} people behind the billable hours`).toBe(true);
        }
      }
      const active = strangers.filter((n) => t.members.find((m) => m.id === `p${n}`)!.status === "active");
      for (const ns of cells(shown.filter((x) => !x.hidden && x.weeks), active)) expect(ns.length, `round ${round}, weeks in`).toBeGreaterThanOrEqual(FEWEST);
      for (const x of shown) {
        if (x.hidden) continue;
        shownTeams++;
        expect(x.clients.reduce((a, c) => a + c.seconds, 0)).toBe(x.seconds);
      }
    }
    expect(shownTeams).toBeGreaterThan(200);
    expect(namedClients).toBeGreaterThan(200);
    expect(billableShown).toBeGreaterThan(100);
    expect(billableLeftOut).toBeGreaterThan(100);
  });
});

describe("HR sees the roster and weekly totals only", () => {
  const hr = "Esther Mutoni", staff = "Grace Mukamana";
  it("keeps staff administration separate from work access and an ordinary statistics grant", async () => {
    const { getRoster, setStaffActive } = await import("@/lib/data/roster");
    await give(hr, { firm: "statistics" });
    await expect(getRoster(as(hr), WEEK.from, env.db)).rejects.toThrow(AccessError);
    await give(hr, { hr: true, firm: "everything", approve: true, add: true });
    const me = await getMe(as(hr), env.db);
    expect(pages(me)).toEqual(["/roster", "/my-week"]);
    expect(me.clients).toEqual([]);
    const list = await getRoster(as(hr), WEEK.from, env.db);
    const person = list.people.find((p) => p.id === id(staff))!;
    expect(Object.keys(person).sort()).toEqual(["active", "editable", "email", "hours", "id", "joined", "name", "sent"]);
    expect(person.active).toBe(true);
    await expect(getCatalog(as(hr), WEEK, env.db)).rejects.toThrow(AccessError);
    await expect(getPeople(as(hr), WEEK, env.db)).rejects.toThrow(AccessError);
    await expect(getTimesheets(as(hr), { weekStart: WEEK.from }, env.db)).rejects.toThrow(AccessError);
    await expect(getTotals(as(hr), { date: WEEK.from }, NOW, env.db)).rejects.toThrow(AccessError);
    await expect(setStaffActive(as(hr), id("Paul Mwangi"), false, env.db)).rejects.toThrow(AccessError);
    await expect(setStaffActive(as(hr), id(hr), false, env.db)).rejects.toThrow(AccessError);
    await expect(setStaffActive(as(staff), id(staff), false, env.db)).rejects.toThrow(AccessError);
    expect((await raw(hr, sql`select * from blocks where member_id <> app_admin_id()`)).rowCount).toBe(0);
    const { getMyWeek } = await import("@/lib/data/my-week");
    expect((await getMyWeek(as(hr), WEEK.from, env.db)).projects.length).toBeGreaterThan(0);
    const { inviteMember } = await import("@/lib/data/invite");
    const newStaff = { name: "New starter", email: "new-starter@kestrelvale.example", role: "employee" as const, teamId: null };
    await expect(inviteMember(as(hr), { ...newStaff, role: "approver" }, env.db)).rejects.toThrow(AccessError);
    vi.stubEnv("DAYLENS_DEV_SIGN_IN", "1");
    try {
      const added = await inviteMember(as(hr), newStaff, env.db);
      expect((await getRoster(as(hr), WEEK.from, env.db)).people.find((p) => p.id === added)).toMatchObject({ active: true, joined: false, sent: false });
    } finally {
      vi.unstubAllEnvs();
    }
    for (const table of ["clients", "projects", "project_tasks"]) {
      expect((await raw(hr, sql`select * from ${sql.identifier(table)}`)).rowCount, table).toBe(0);
    }
    await setStaffActive(as(hr), id(staff), false, env.db);
    expect((await getRoster(as(hr), WEEK.from, env.db)).people.find((p) => p.id === id(staff))!.active).toBe(false);
    await setStaffActive(as(hr), id(staff), true, env.db);
    await give(hr, {});
    await expect(getRoster(as(hr), WEEK.from, env.db)).rejects.toThrow(AccessError);
  });
});
