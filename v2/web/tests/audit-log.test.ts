import { sql } from "drizzle-orm";
import { readSheet } from "read-excel-file/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAudit } from "@/lib/data";
import { auditView, type AuditRecord } from "@/lib/data/audit";
import { asAdmin } from "@/lib/db/client";
import { toCsv, toXlsx } from "@/lib/export";
import { auditTable } from "@/lib/tables";
import { seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const as = (name: string) => ({ memberId: id(name) });
const team = (name: string) => env.tables.teams.find((x) => x.name === name)!.id;
const sheet = (name: string, weekStart: string) => env.tables.timesheets.find((x) => x.memberId === id(name) && x.weekStart === weekStart)!.id;
const MONTH = { from: "2026-11-01", to: "2026-11-30" };
const LEAVE = "6f1f3b1e-2a4c-4b8e-9a51-0c7d2e9b4f10";

type Row = { action: string; actor: string | null; target: string; detail?: string; at: string };
let rows: Row[];

beforeAll(async () => {
  env = await seededDatabase();
  const org = env.tables.orgs[0]!.id;
  const project = env.tables.projects[0]!;
  const client = env.tables.clients[0]!;
  rows = [
    { action: "member.role_changed", actor: id("Paul Mwangi"), target: `member:${id("Grace Mukamana")}`, detail: "Employee to Approver", at: "2026-11-20T08:00:00Z" },
    { action: "member.deactivated", actor: id("Paul Mwangi"), target: `member:${id("Tomás Herrera")}`, at: "2026-11-20T08:01:00Z" },
    { action: "timesheet.rejected", actor: id("Kwame Mensah"), target: `timesheet:${sheet("Grace Mukamana", "2026-11-16")}`, detail: "Split the audit hours by client", at: "2026-11-20T08:02:00Z" },
    { action: "timesheet.approved", actor: id("Kwame Mensah"), target: `timesheet:${sheet("Tomás Herrera", "2026-11-16")}`, at: "2026-11-20T08:03:00Z" },
    { action: "assignment.created", actor: id("Paul Mwangi"), target: `project:${project.id}/team:${team("Advisory")}`, at: "2026-11-20T08:04:00Z" },
    { action: "assignment.created", actor: id("Diane Ingabire"), target: `project:${project.id}/team:${team("Accounting")}`, at: "2026-11-20T08:05:00Z" },
    { action: "org.policy_changed", actor: id("Paul Mwangi"), target: `org:${org}`, detail: "deadline Friday 18:00", at: "2026-11-20T08:06:00Z" },
    { action: "leave.recorded", actor: id("Diane Ingabire"), target: `member:${id("Grace Mukamana")}/leave:${LEAVE}`, detail: "Annual leave 2026-12-01 to 2026-12-03", at: "2026-11-20T08:07:00Z" },
    { action: "client.assigned", actor: id("Diane Ingabire"), target: `member:${id("Grace Mukamana")}`, detail: client.id, at: "2026-11-20T08:08:00Z" },
    { action: "member.approver_changed", actor: id("Paul Mwangi"), target: `member:${id("Grace Mukamana")}`, detail: id("Kwame Mensah"), at: "2026-11-20T08:09:00Z" },
    { action: "member.added", actor: id("Paul Mwangi"), target: `member:${id("Grace Mukamana")}`, detail: "employee", at: "2026-10-31T22:01:00Z" },
    { action: "member.added", actor: id("Paul Mwangi"), target: `member:${id("Grace Mukamana")}`, detail: "employee", at: "2026-10-31T21:59:00Z" },
    { action: "assignment.created", actor: id("Paul Mwangi"), target: `project:${project.id}/member:${id("Tomás Herrera")}`, at: "2026-10-15T08:00:00Z" },
    { action: "client.updated", actor: id("Paul Mwangi"), target: "member:not-a-uuid", at: "2026-10-15T08:01:00Z" },
    { action: "org.pruned", actor: null, target: `org:${org}`, detail: "12 blocks", at: "2026-11-30T21:59:00Z" },
  ];
  for (const r of rows) {
    await env.pool.query("insert into audit_log (org_id, actor_id, action, target, detail, at) values ($1, $2, $3, $4, $5, $6)", [org, r.actor, r.action, r.target, r.detail ?? null, r.at]);
  }
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

describe("the audit log screen", () => {
  it("lists the owner every row in the month, newest first, in the firm's time zone, in words", async () => {
    const view = await getAudit(as("Paul Mwangi"), MONTH, undefined, env.db);
    expect(view.rows.map((r) => r.what)).toEqual([
      "Old data deleted",
      "Sample data loaded",
      "Approver changed",
      "Client assigned",
      "Leave recorded",
      "Policy changed",
      "Added to a project",
      "Added to a project",
      "Timesheet approved",
      "Timesheet sent back",
      "Person deactivated",
      "Role changed",
      "Person added",
    ]);
    const [pruned, , approver, client, leave, policy, audit, advisory, , rejected] = view.rows;
    expect(pruned).toMatchObject({ who: "Daylens", date: "2026-11-30", target: "Kestrel & Vale Advisory", detail: "12 blocks" });
    expect(view.rows.at(-1)).toMatchObject({ date: "2026-11-01", who: "Paul Mwangi", target: "Grace Mukamana" });
    expect(approver).toMatchObject({ target: "Grace Mukamana", detail: "Kwame Mensah" });
    expect(client!.detail).toBe(env.tables.clients[0]!.name);
    expect(leave).toMatchObject({ who: "Diane Ingabire", target: "Grace Mukamana’s leave" });
    expect(policy).toMatchObject({ target: "Kestrel & Vale Advisory", detail: "deadline Friday 18:00" });
    expect(audit!.target).toMatch(/^Accounting team on /);
    expect(advisory!.target).toMatch(/^Advisory team on /);
    expect(rejected).toMatchObject({ who: "Kwame Mensah", target: "Grace Mukamana’s timesheet, week of 16 Nov", detail: "Split the audit hours by client" });
  });

  it("shows a team-scoped admin only rows about their teams' people and the firm", async () => {
    const view = await getAudit(as("Diane Ingabire"), MONTH, undefined, env.db);
    expect(view.rows.map((r) => r.what)).toEqual([
      "Old data deleted",
      "Sample data loaded",
      "Approver changed",
      "Client assigned",
      "Leave recorded",
      "Policy changed",
      "Added to a project",
      "Timesheet sent back",
      "Role changed",
      "Person added",
    ]);
    const text = JSON.stringify(view.rows);
    expect(text).not.toContain("Tomás");
    expect(text).not.toContain("Advisory team");
    expect(text).not.toContain("Kwame");
    expect(view.rows.find((r) => r.what === "Timesheet sent back")!.who).toBe("Someone outside your teams");
    expect(view.rows.find((r) => r.what === "Approver changed")!.detail).toBe("someone outside your teams");
    expect(view.people.map((p) => p.name)).not.toContain("Tomás Herrera");
  });

  it("checks the scope again in the database, whatever the query asks for", async () => {
    const targets = async (name: string) =>
      asAdmin(env.db, id(name), async (tx) => (await tx.execute(sql`select target from audit_log where action <> 'org.seeded'`)).rows.map((r) => r.target as string));
    const all = await targets("Paul Mwangi");
    const diane = await targets("Diane Ingabire");
    expect(all).toHaveLength(rows.length);
    expect(diane.sort()).toEqual(rows.filter((_, i) => ![1, 3, 4, 12].includes(i)).map((r) => r.target).sort());
    expect(await targets("Grace Mukamana")).toEqual([]);
  });

  it("checks the scope in the module too, so rows the database let through still stay hidden", () => {
    const t = env.tables;
    const record = (target: string, i: number): AuditRecord => ({ id: `00000000-0000-4000-8000-00000000000${i}`, actorId: id("Paul Mwangi"), action: "member.deactivated", target, detail: null, at: Date.parse("2026-11-20T08:00:00Z") + i });
    const records = [
      record(`member:${id("Tomás Herrera")}`, 1),
      record(`member:${id("Tomás Herrera")}/leave:${LEAVE}`, 2),
      record(`timesheet:${sheet("Tomás Herrera", "2026-11-16")}`, 3),
      record(`project:${t.projects[0]!.id}/member:${id("Tomás Herrera")}`, 4),
      record(`project:${t.projects[0]!.id}/team:${team("Advisory")}`, 5),
      record(`member:${id("Grace Mukamana")}`, 6),
    ];
    const sheets = [{ id: sheet("Tomás Herrera", "2026-11-16"), memberId: id("Tomás Herrera"), weekStart: "2026-11-16" }];
    expect(auditView(t, as("Diane Ingabire"), MONTH, records, sheets).rows.map((r) => r.target)).toEqual(["Grace Mukamana"]);
    expect(auditView(t, as("Paul Mwangi"), MONTH, records, sheets).rows).toHaveLength(6);
  });

  it("filters by person, done by them or about them, and by action", async () => {
    const grace = await getAudit(as("Diane Ingabire"), { ...MONTH, person: id("Grace Mukamana") }, undefined, env.db);
    expect(grace.rows.map((r) => r.what)).toEqual(["Approver changed", "Client assigned", "Leave recorded", "Timesheet sent back", "Role changed", "Person added"]);
    const done = await getAudit(as("Paul Mwangi"), { ...MONTH, person: id("Diane Ingabire") }, undefined, env.db);
    expect(done.rows.map((r) => r.what)).toEqual(["Client assigned", "Leave recorded", "Added to a project"]);
    const added = await getAudit(as("Paul Mwangi"), { ...MONTH, action: "assignment.created" }, undefined, env.db);
    expect(added.rows).toHaveLength(2);
    const outside = await getAudit(as("Diane Ingabire"), { ...MONTH, person: id("Tomás Herrera") }, undefined, env.db);
    expect(outside.rows).toEqual([]);
    expect((await getAudit(as("Paul Mwangi"), { ...MONTH, person: "not-a-person" }, undefined, env.db)).rows).toEqual([]);
  });

  it("ends the month at the next midnight when the last day is longer, after the clocks go back", async () => {
    const org = env.tables.orgs[0]!.id;
    await env.pool.query("update orgs set policy = jsonb_set(policy, '{timeZone}', '\"Europe/London\"') where id = $1", [org]);
    await env.pool.query("insert into audit_log (org_id, action, target, at) values ($1, 'org.created', $2, '2027-10-31T23:30:00Z')", [org, `org:${org}`]);
    try {
      const october = await getAudit(as("Paul Mwangi"), { from: "2027-10-01", to: "2027-10-31" }, undefined, env.db);
      const november = await getAudit(as("Paul Mwangi"), { from: "2027-11-01", to: "2027-11-30" }, undefined, env.db);
      expect(october.rows.map((r) => r.when)).toEqual(["31 Oct, 11:30 PM"]);
      expect(november.rows).toEqual([]);
    } finally {
      await env.pool.query("delete from audit_log where at = '2027-10-31T23:30:00Z'");
      await env.pool.query("update orgs set policy = jsonb_set(policy, '{timeZone}', '\"Africa/Kigali\"') where id = $1", [org]);
    }
  });

  it("keeps employees out", async () => {
    await expect(getAudit(as("Grace Mukamana"), MONTH, undefined, env.db)).rejects.toThrow("Only admins can open the dashboard");
  });

  it("lists up to the limit and counts the rest", async () => {
    const view = await getAudit(as("Paul Mwangi"), MONTH, 3, env.db);
    expect(view.rows).toHaveLength(3);
    expect(view.total).toBe(13);
  });

  it("exports the rows the screen shows to Excel and CSV", async () => {
    const view = await getAudit(as("Diane Ingabire"), MONTH, Infinity, env.db);
    const table = auditTable(view, "November");
    expect(table.columns).toEqual(["When", "Who", "What", "About", "Detail"]);
    expect(table.rows).toHaveLength(10);
    const csv = toCsv(table);
    expect(csv).toContain("Grace Mukamana’s leave");
    expect(csv).not.toContain("Tomás");
    const sheetRows = await readSheet(await toXlsx([table]));
    expect(sheetRows[0]).toEqual(table.columns);
    expect(sheetRows).toHaveLength(11);
  });
});
