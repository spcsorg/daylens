import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getAttendance, getLeaveSync, recordLeave, removeLeave, saveOdoo, setAccess, setLeaveSync, syncLeaveNow, updateLeave } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { getAudit } from "@/lib/data/audit";
import { syncAllLeave, syncLeave } from "@/lib/data/odoo-leave";
import { asAdmin } from "@/lib/db/client";
import { NOW, seededDatabase } from "./db";
import { mockOdoo, type MockLeave } from "./odoo-mock";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const login = { database: "sample-firm", login: "api@example.com", apiKey: "sample-key-1" };
const mock = mockOdoo(login);
const { odoo } = mock;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const as = (name: string) => ({ memberId: id(name) });
const owner = () => as("Paul Mwangi");
const connection = () => ({ url: odoo.url, database: login.database, login: login.login, apiKey: login.apiKey });
const employee = (name: string) => odoo.employees.find((e) => e.work_email.trim().toLowerCase() === env.tables.members.find((m) => m.name === name)!.email.toLowerCase())!.id;
const ANNUAL = 1;
const SICK = 2;
let next = 1000;
const leave = (name: string, from: string, to: string, more: Partial<MockLeave> = {}): MockLeave =>
  ({ id: next++, employee_id: employee(name), holiday_status_id: ANNUAL, request_date_from: from, request_date_to: to, state: "validate", name: "A private reason", ...more });
const stored = async () => (await env.pool.query("select m.name, l.type, l.starts_on::text as \"from\", l.ends_on::text as \"to\", l.odoo_id as odoo from leave l join members m on m.id = l.member_id order by m.name, l.starts_on")).rows;
const run = () => syncLeaveNow(owner(), env.db, NOW);
const log = async (action: string) => (await env.pool.query("select actor_id, detail from audit_log where action = $1 order by at", [action])).rows as { actor_id: string | null; detail: string }[];

beforeAll(async () => {
  process.env.ODOO_KEY_SECRET = randomBytes(32).toString("base64");
  env = await seededDatabase();
  await mock.start();
  env.tables.members.forEach((m, i) => odoo.employees.push({ id: 300 + i, work_email: ` ${m.email.toUpperCase()}` }));
  odoo.leaveTypes.push({ id: ANNUAL, name: "Annual Leave" }, { id: SICK, name: "Sick Leave" });
}, 600_000);

afterAll(async () => {
  delete process.env.ODOO_KEY_SECRET;
  await mock.stop();
  await env.pool.end();
  await env.drop();
});

beforeEach(async () => {
  Object.assign(odoo, { leave: [], officer: true, older: false, refuse: null, during: null });
  await env.pool.query("delete from leave");
  await env.pool.query("delete from audit_log");
  await env.pool.query("delete from odoo_connections");
  await saveOdoo(owner(), connection(), env.db);
  await env.pool.query("update odoo_connections set leave_sync = true");
  await env.pool.query("delete from audit_log");
});

describe("what comes in", () => {
  it("is approved whole days, by work email, without the reason", async () => {
    odoo.employees.push({ id: 900, work_email: "someone@elsewhere.example" });
    odoo.leave = [
      leave("Grace Mukamana", "2026-12-14", "2026-12-18"),
      leave("Ken Baraka", "2026-11-23", "2026-11-23", { holiday_status_id: SICK }),
      leave("Ken Baraka", "2026-12-01", "2026-12-02", { state: "confirm" }),
      leave("Wen Liu", "2026-12-03", "2026-12-03", { request_unit_half: true }),
      leave("Wen Liu", "2026-12-04", "2026-12-04", { request_unit_hours: true }),
      leave("Aoife Byrne", "2026-08-03", "2026-08-07"),
      { ...leave("Grace Mukamana", "2026-12-21", "2026-12-22"), employee_id: 900 },
    ];
    const result = await run();
    expect(await stored()).toEqual([
      { name: "Grace Mukamana", type: "Annual Leave", from: "2026-12-14", to: "2026-12-18", odoo: odoo.leave[0]!.id },
      { name: "Ken Baraka", type: "Sick Leave", from: "2026-11-23", to: "2026-11-23", odoo: odoo.leave[1]!.id },
    ]);
    expect(result).toEqual({ added: 2, changed: 0, removed: 0, skipped: [
      { name: "Wen Liu", reason: "Part of 3 Dec. Daylens keeps whole days of leave." },
      { name: "Wen Liu", reason: "Part of 4 Dec. Daylens keeps whole days of leave." },
      { name: "1 person in Odoo", reason: "No one in Daylens has their work email." },
    ] });
    expect(odoo.leaveFields).toEqual(["state", "employee_id", "holiday_status_id", "request_date_from", "request_date_to", "request_unit_half", "request_unit_hours"]);
    expect(JSON.stringify((await env.pool.query("select * from audit_log")).rows)).not.toContain("private reason");
    odoo.employees.pop();
  });

  it("follows Odoo when leave is changed, refused or given to someone else, and changes nothing the second time", async () => {
    odoo.leave = [leave("Grace Mukamana", "2026-12-14", "2026-12-18"), leave("Ken Baraka", "2026-12-14", "2026-12-15"), leave("Wen Liu", "2026-12-14", "2026-12-15")];
    await run();
    expect(await run()).toMatchObject({ added: 0, changed: 0, removed: 0 });
    Object.assign(odoo.leave[0]!, { request_date_to: "2026-12-16", holiday_status_id: SICK });
    odoo.leave[1]!.state = "refuse";
    odoo.leave[2]!.employee_id = employee("Aoife Byrne");
    expect(await run()).toMatchObject({ added: 0, changed: 2, removed: 1 });
    expect((await stored()).map((l) => [l.name, l.type, l.to])).toEqual([["Aoife Byrne", "Annual Leave", "2026-12-15"], ["Grace Mukamana", "Sick Leave", "2026-12-16"]]);
    odoo.leave[0]!.state = "cancel";
    odoo.leave[2]!.request_unit_half = true;
    expect(await run()).toMatchObject({ removed: 2 });
    expect(await stored()).toEqual([]);
    expect((await log("org.leave_synced")).map((r) => r.detail)).toEqual(["3 added, 0 changed, 0 removed", "0 added, 2 changed, 1 removed", "0 added, 0 changed, 2 removed"]);
  });

  it("leaves older leave alone, and keeps leave Odoo moved into the past", async () => {
    odoo.leave = [leave("Grace Mukamana", "2026-10-01", "2026-10-02"), leave("Ken Baraka", "2026-12-14", "2026-12-15")];
    await run();
    Object.assign(odoo.leave[1]!, { request_date_from: "2026-08-03", request_date_to: "2026-08-04" });
    expect(await syncLeave(env.db, env.tables.orgs[0]!.id, null, Date.parse("2027-01-15T08:00:00Z"))).toMatchObject({ added: 0, changed: 1, removed: 0 });
    expect((await stored()).map((l) => [l.name, l.from])).toEqual([["Grace Mukamana", "2026-10-01"], ["Ken Baraka", "2026-08-03"]]);
  });

  it("takes the days it shares with leave typed into Daylens, keeps the others, and says so", async () => {
    const same = await recordLeave(owner(), { memberId: id("Grace Mukamana"), type: "Annual leave", startsOn: "2026-12-14", endsOn: "2026-12-15" }, env.db);
    await recordLeave(owner(), { memberId: id("Ken Baraka"), type: "Sick leave", startsOn: "2026-12-14", endsOn: "2026-12-17" }, env.db);
    await recordLeave(owner(), { memberId: id("Ken Baraka"), type: "Study leave", startsOn: "2026-12-21", endsOn: "2026-12-21" }, env.db);
    await recordLeave(owner(), { memberId: id("Wen Liu"), type: "Study leave", startsOn: "2026-12-14", endsOn: "2026-12-18" }, env.db);
    await recordLeave(owner(), { memberId: id("Aoife Byrne"), type: "Sick leave", startsOn: "2026-12-15", endsOn: "2026-12-15" }, env.db);
    odoo.leave = [
      leave("Grace Mukamana", "2026-12-14", "2026-12-15"), leave("Ken Baraka", "2026-12-16", "2026-12-18"),
      leave("Wen Liu", "2026-12-15", "2026-12-15"), leave("Wen Liu", "2026-12-17", "2026-12-17"), leave("Aoife Byrne", "2026-12-14", "2026-12-16"),
    ];
    expect(await run()).toMatchObject({ added: 4, changed: 1, removed: 0 });
    expect((await stored()).map((l) => [l.name, l.type, l.from, l.to, !!l.odoo])).toEqual([
      ["Aoife Byrne", "Annual Leave", "2026-12-14", "2026-12-16", true],
      ["Grace Mukamana", "Annual Leave", "2026-12-14", "2026-12-15", true],
      ["Ken Baraka", "Sick leave", "2026-12-14", "2026-12-15", false],
      ["Ken Baraka", "Annual Leave", "2026-12-16", "2026-12-18", true],
      ["Ken Baraka", "Study leave", "2026-12-21", "2026-12-21", false],
      ["Wen Liu", "Study leave", "2026-12-14", "2026-12-14", false],
      ["Wen Liu", "Annual Leave", "2026-12-15", "2026-12-15", true],
      ["Wen Liu", "Study leave", "2026-12-16", "2026-12-16", false],
      ["Wen Liu", "Annual Leave", "2026-12-17", "2026-12-17", true],
      ["Wen Liu", "Study leave", "2026-12-18", "2026-12-18", false],
    ]);
    expect((await env.pool.query("select id from leave where member_id = $1", [id("Grace Mukamana")])).rows).toEqual([{ id: same }]);
    expect((await log("leave.removed")).map((r) => r.detail)).toEqual(["Sick leave, 2026-12-15 to 2026-12-15. Odoo has Annual Leave, 2026-12-14 to 2026-12-16"]);
    expect((await log("leave.updated")).map((r) => r.detail)).toContain("Sick leave, 2026-12-14 to 2026-12-17. Odoo has Annual Leave, 2026-12-16 to 2026-12-18. 2026-12-14 to 2026-12-15 stayed");
    expect(await run()).toMatchObject({ added: 0, changed: 0, removed: 0 });
  });

  it("stays when the firm moves to another Odoo, and is taken up again by its dates", async () => {
    odoo.leave = [leave("Grace Mukamana", "2026-12-14", "2026-12-15")];
    await run();
    await env.pool.query("update odoo_connections set database = 'before'");
    await saveOdoo(owner(), connection(), env.db);
    expect((await stored()).map((l) => l.odoo)).toEqual([null]);
    odoo.leave = [{ ...odoo.leave[0]!, id: next++ }];
    expect(await run()).toMatchObject({ added: 0, changed: 1 });
    expect((await stored()).map((l) => l.odoo)).toEqual([odoo.leave[0]!.id]);
  });
});

describe("when Odoo leaves something out", () => {
  const two = async () => {
    odoo.leave = [leave("Grace Mukamana", "2026-12-14", "2026-12-15"), leave("Ken Baraka", "2026-12-16", "2026-12-18")];
    await run();
    return [...odoo.leave] as [MockLeave, MockLeave];
  };
  const kept = (dates: string) => `Daylens can’t match ${dates} to leave in Odoo any more, so it stays. If it’s wrong, remove it in Attendance.`;

  it("keeps leave that is missing from a short or empty list, tells the owner, and takes it up again when it's back", async () => {
    const [grace, ken] = await two();
    for (const [answer, names] of [[[grace], ["Ken Baraka"]], [[], ["Grace Mukamana", "Ken Baraka"]]] as const) {
      odoo.leave = [...answer];
      const result = await run();
      expect(result).toMatchObject({ added: 0, removed: 0 });
      expect(result.skipped.map((x) => x.name)).toEqual(names);
      expect(await stored()).toHaveLength(2);
    }
    expect((await getLeaveSync(owner(), env.db))!.skipped).toEqual([{ name: "Grace Mukamana", reason: kept("14 Dec to 15 Dec") }, { name: "Ken Baraka", reason: kept("16 Dec to 18 Dec") }]);
    odoo.leave = [grace, { ...ken, request_date_to: "2026-12-17" }];
    expect((await run()).skipped).toEqual([]);
    expect((await stored()).map((l) => [l.name, l.to, l.odoo])).toEqual([["Grace Mukamana", "2026-12-15", grace.id], ["Ken Baraka", "2026-12-17", ken.id]]);
    odoo.leave = [grace, { ...ken, state: "something new" }];
    expect(await run()).toMatchObject({ removed: 0, skipped: [{ name: "Ken Baraka" }] });
  });

  it("keeps leave when the employee or their work email is missing", async () => {
    await two();
    const everyone = odoo.employees;
    try {
      odoo.employees = everyone.filter((e) => e.id !== employee("Grace Mukamana")).map((e) => (e.id === odoo.leave[1]!.employee_id ? { ...e, work_email: "" } : e));
      const result = await run();
      expect(result).toMatchObject({ added: 0, changed: 0, removed: 0 });
      expect(result.skipped.map((x) => x.name).sort()).toEqual(["2 people in Odoo", "Grace Mukamana", "Ken Baraka"]);
      expect((await stored()).map((l) => [l.name, l.to])).toEqual([["Grace Mukamana", "2026-12-15"], ["Ken Baraka", "2026-12-18"]]);
    } finally {
      odoo.employees = everyone;
    }
  });

  it("lets someone who looks after leave change or remove what can't be matched, and nothing else from Odoo", async () => {
    const { db } = env;
    const [grace] = await two();
    odoo.leave = [];
    await run();
    const { rows } = await env.pool.query("select l.id, m.name from leave l join members m on m.id = l.member_id order by m.name");
    const month = await getAttendance(owner(), { from: "2026-12-01", to: "2026-12-31" }, NOW, db);
    expect(month.leave.map((l) => [l.editable, l.fromOdoo])).toEqual([[true, false], [true, false]]);
    await updateLeave(owner(), rows[0].id, { type: "Annual Leave", startsOn: "2026-12-14", endsOn: "2026-12-14" }, db);
    await removeLeave(owner(), rows[1].id, db);
    expect((await stored()).map((l) => [l.name, l.to, l.odoo])).toEqual([["Grace Mukamana", "2026-12-14", null]]);
    odoo.leave = [grace];
    expect(await run()).toMatchObject({ added: 1, skipped: [] });
    expect((await stored()).map((l) => [l.name, l.to, l.odoo])).toEqual([["Grace Mukamana", "2026-12-15", grace.id]]);
    await expect(removeLeave(owner(), (await env.pool.query("select id from leave")).rows[0].id, db)).rejects.toThrow("comes from Odoo");
  });

  it("doesn't count leave twice that was deleted in Odoo and put in again", async () => {
    const [grace, ken] = await two();
    odoo.leave = [{ ...grace, id: next++ }, { ...ken, id: next++, request_date_from: "2026-12-17" }];
    expect((await run()).skipped).toEqual([]);
    expect((await stored()).map((l) => [l.name, l.from, l.to, l.odoo])).toEqual([
      ["Grace Mukamana", "2026-12-14", "2026-12-15", odoo.leave[0]!.id], ["Ken Baraka", "2026-12-16", "2026-12-16", null], ["Ken Baraka", "2026-12-17", "2026-12-18", odoo.leave[1]!.id],
    ]);
  });
});

describe("when someone changes leave while it is coming in", () => {
  /** Starts a run with this change made but not saved yet, and saves it once the run is waiting for it. */
  async function during(change: string, values: unknown[]) {
    const person = await env.pool.connect();
    try {
      await person.query("begin");
      expect((await person.query(change, values)).rowCount).toBe(1);
      const result = run();
      await Promise.race([result, expect.poll(async () => (await env.pool.query("select count(*)::int n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rows[0].n, { timeout: 5000 }).toBe(1)]);
      await person.query("commit");
      return await result;
    } finally {
      await person.query("rollback");
      person.release();
    }
  }

  it("keeps a correction to leave Odoo then refuses", async () => {
    odoo.leave = [leave("Grace Mukamana", "2026-12-14", "2026-12-15")];
    const [refused] = odoo.leave;
    await run();
    odoo.leave = [];
    await run();
    odoo.leave = [{ ...refused!, state: "refuse" }];
    expect(await during("update leave set odoo_id = null, odoo_unsure = false, ends_on = '2026-12-17' where odoo_id = $1", [refused!.id])).toMatchObject({ removed: 0 });
    expect((await stored()).map((l) => [l.name, l.to, l.odoo])).toEqual([["Grace Mukamana", "2026-12-17", null]]);
  });

  it("doesn't bring back part of leave that was just removed", async () => {
    const typed = await recordLeave(owner(), { memberId: id("Grace Mukamana"), type: "Annual leave", startsOn: "2026-12-14", endsOn: "2026-12-18" }, env.db);
    odoo.leave = [leave("Grace Mukamana", "2026-12-16", "2026-12-16")];
    expect(await during("delete from leave where id = $1", [typed])).toMatchObject({ added: 1 });
    expect((await stored()).map((l) => [l.from, l.to])).toEqual([["2026-12-16", "2026-12-16"]]);
  });
});

describe("when the settings change while leave is coming in", () => {
  beforeEach(async () => {
    odoo.leave = [leave("Grace Mukamana", "2026-12-14", "2026-12-15")];
    await run();
    odoo.leave = [{ ...odoo.leave[0]!, request_date_to: "2026-12-18" }, leave("Ken Baraka", "2026-12-16", "2026-12-18")];
  });

  it("writes nothing from the Odoo the firm has left, and doesn't blame the new one", async () => {
    odoo.during = () => saveOdoo(owner(), { ...connection(), url: odoo.url.replace("127.0.0.1", "localhost") }, env.db);
    await expect(run()).rejects.toThrow("settings changed");
    expect((await stored()).map((l) => [l.name, l.to, l.odoo])).toEqual([["Grace Mukamana", "2026-12-15", null]]);
    expect(await getLeaveSync(owner(), env.db)).toMatchObject({ on: true, problem: null });
    expect(await run()).toMatchObject({ removed: 0 });
    expect((await stored()).map((l) => [l.name, l.to])).toEqual([["Grace Mukamana", "2026-12-18"], ["Ken Baraka", "2026-12-18"]]);
  });

  it("writes nothing once an owner has switched it off", async () => {
    odoo.during = () => setLeaveSync(owner(), false, env.db);
    await expect(run()).rejects.toThrow("settings changed");
    expect((await stored()).map((l) => [l.name, l.to])).toEqual([["Grace Mukamana", "2026-12-15"]]);
  });
});

describe("when Odoo can't be read", () => {
  it("keeps every day of leave when the user sees only their own, and tells the owner", async () => {
    odoo.leave = [leave("Grace Mukamana", "2026-12-14", "2026-12-15")];
    odoo.older = true;
    await run();
    odoo.officer = false;
    await expect(run()).rejects.toThrow("can’t see everyone’s time off in Odoo");
    expect(await stored()).toHaveLength(1);
    expect(await getLeaveSync(owner(), env.db)).toMatchObject({ on: true, syncedAt: NOW, problem: expect.stringContaining("Time Off officer") });
    expect(await getLeaveSync(as("Diane Ingabire"), env.db)).toEqual({ on: true, syncedAt: NOW, problem: null, skipped: [] });
    odoo.officer = true;
    await run();
    expect(await getLeaveSync(owner(), env.db)).toMatchObject({ problem: null });
  });

  it("goes on to the next firm, and says which one failed", async () => {
    const other = (await env.pool.query("insert into orgs (id, name, short_name, domains, policy, retention) select gen_random_uuid(), 'A second firm', 'Second', '{}', policy, retention from orgs limit 1 returning id")).rows[0].id;
    await env.pool.query("insert into odoo_connections (org_id, url, database, login, api_key, leave_sync) select $1, url, database, login, api_key, true from odoo_connections limit 1", [other]);
    odoo.leave = [leave("Grace Mukamana", "2026-12-14", "2026-12-15")];
    const firms = await syncAllLeave(env.db, { now: NOW });
    expect(firms).toEqual([
      { org: "A second firm", problem: expect.stringContaining("can’t read the saved Odoo API key") },
      { org: env.tables.orgs[0]!.name, result: { added: 1, changed: 0, removed: 0, skipped: [] } },
    ]);
    expect((await log("org.leave_synced")).map((r) => r.actor_id)).toEqual([null]);
    expect((await env.pool.query("select count(*)::int n from leave where org_id = $1", [other])).rows).toEqual([{ n: 0 }]);
    await env.pool.query("delete from orgs where id = $1", [other]);
  });
});

describe("who sees and changes it", () => {
  it("shows days away to an admin and the type only with the leave switch, and changes only in Odoo", async () => {
    const { db } = env;
    odoo.leave = [leave("Grace Mukamana", "2026-11-23", "2026-11-24", { holiday_status_id: SICK })];
    await run();
    const month = { from: "2026-11-01", to: "2026-11-30" };
    const seen = async (name: string) => (await getAttendance(as(name), month, NOW, db)).leave.map(({ type, editable, fromOdoo }) => ({ type, editable, fromOdoo }));
    expect(await seen("Paul Mwangi")).toEqual([{ type: "Sick Leave", editable: false, fromOdoo: true }]);
    const audit = env.tables.teams.find((t) => t.name === "Accounting")!.id;
    await setAccess(owner(), id("Diane Ingabire"), { firm: null, teams: { [audit]: "everything" }, leave: false, approve: true, export: true, add: true }, db);
    expect(await seen("Diane Ingabire")).toEqual([{ type: "Away", editable: false, fromOdoo: true }]);
    const log = await getAudit(as("Diane Ingabire"), { from: "2026-01-01", to: "2030-01-01" }, 500, db);
    expect(JSON.stringify(log)).not.toContain("Sick Leave");

    const { rows: [row] } = await env.pool.query("select id from leave");
    const change = { type: "Sick leave", startsOn: "2026-11-23", endsOn: "2026-11-23" };
    await expect(updateLeave(owner(), row.id, change, db)).rejects.toThrow("comes from Odoo");
    await expect(removeLeave(owner(), row.id, db)).rejects.toThrow("comes from Odoo");
    await expect(recordLeave(owner(), { memberId: id("Grace Mukamana"), ...change }, db)).rejects.toThrow("Change that in Odoo instead");
    expect((await asAdmin(db, owner().memberId, (tx) => tx.execute(sql`delete from leave`))).rowCount).toBe(0);
    await expect(asAdmin(db, owner().memberId, (tx) => tx.execute(sql`update leave set ends_on = '2026-11-23'`))).rejects.toThrow();
  });

  it("is the owner's to switch on, which brings leave in at once, and off, which keeps it", async () => {
    const { db } = env;
    await env.pool.query("update odoo_connections set leave_sync = false");
    await expect(run()).rejects.toThrow("Turn on leave from Odoo");
    await expect(setLeaveSync(as("Diane Ingabire"), true, db)).rejects.toThrow(AccessError);
    await expect(syncLeaveNow(as("Diane Ingabire"), db, NOW)).rejects.toThrow(AccessError);
    odoo.leave = [leave("Grace Mukamana", "2099-06-15", "2099-06-16")];
    await setLeaveSync(owner(), true, db);
    expect(await stored()).toHaveLength(1);
    await setLeaveSync(owner(), false, db);
    expect(await stored()).toHaveLength(1);
    expect(await syncAllLeave(db, { now: NOW })).toEqual([]);
    expect((await log("org.odoo_changed")).map((r) => r.detail)).toEqual(["leave from Odoo on", "leave from Odoo off"]);
  });
});
