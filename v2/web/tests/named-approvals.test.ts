import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approveTimesheets, getApprovals, getDirectory, getMe, getReviewer, getTimesheetReview, getTimesheets, rejectTimesheet, reopenTimesheet, ValidationError } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { asAdmin } from "@/lib/db/client";
import { seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const weekStart = "2026-11-23";
const member = (name: string) => env.tables.members.find((m) => m.name === name)!;
const reviewer = () => ({ memberId: member("Patrick Mugisha").id });
const sheet = (name: string) => env.tables.timesheets.find((s) => s.memberId === member(name).id && s.weekStart === weekStart)!;
const raw = (q: ReturnType<typeof sql>) => asAdmin(env.db, reviewer().memberId, (tx) => tx.execute(q));
const foreign = randomUUID();

beforeAll(async () => {
  env = await seededDatabase();
  const org = randomUUID();
  const person = randomUUID();
  await env.pool.query("insert into orgs (id, name, short_name, domains, policy, retention) values ($1, 'Other firm', 'Other', '{}', '{}', '{}')", [org]);
  await env.pool.query(`insert into members (id, org_id, name, email, title, role, status)
    values ($1, $2, 'Another person', 'other@example.com', '', 'employee', 'active')`, [person, org]);
  await env.pool.query("insert into timesheets (id, org_id, member_id, week_start, status) values ($1, $2, $3, $4, 'submitted')", [foreign, org, person, weekStart]);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("limits the reviewer layout and queue to active named assignments, including a report in another team", async () => {
  const { db, pool, tables } = env;
  const actor = reviewer();
  const firm = tables.orgs[0]!;
  const owner = { memberId: tables.members.find((m) => m.role === "owner")!.id };
  expect(await getReviewer(actor, db)).toEqual({ name: "Patrick Mugisha", orgName: firm.name, timeZone: firm.policy.timeZone });
  expect(await getReviewer(owner, db)).toBeNull();
  expect(await getReviewer({ memberId: member("Grace Mukamana").id }, db)).toBeNull();
  await expect(getMe(actor, db)).rejects.toThrow(AccessError);
  await expect(getDirectory(actor, db)).rejects.toThrow(AccessError);
  await expect(getTimesheets(actor, { weekStart, teamId: tables.teams[0]!.id }, db)).rejects.toThrow(AccessError);
  const report = member("Aoife Byrne");
  await pool.query("update members set approver_id = $1 where id = $2", [actor.memberId, report.id]);
  const queue = await getTimesheets(actor, { weekStart }, db);
  const admin = await getTimesheets(owner, { weekStart }, db);
  const allowed = new Set([...tables.members.filter((m) => m.approverId === actor.memberId).map((m) => m.id), report.id]);
  expect(queue.people).toEqual(admin.people.filter((p) => allowed.has(p.memberId) && p.sheet && p.status !== "draft"));
  const id = sheet(report.name).id;
  expect(await getTimesheetReview(actor, id, db)).toEqual(await getTimesheetReview(owner, id, db));
  const page = await getApprovals(actor, { weekStart }, () => id, db);
  expect(page.queue).toEqual(queue);
  expect(page.review).toEqual(await getTimesheetReview(actor, id, db));
  expect((await getApprovals(actor, { weekStart }, () => foreign, db)).review).toBeNull();
  await pool.query("update members set approver_id = $1 where id = $2", [report.approverId, report.id]);
  await expect(getTimesheetReview(actor, id, db)).rejects.toThrow(AccessError);
});

it("keeps self, draft, unassigned and foreign sheets out of reads and decisions even through direct SQL", async () => {
  const actor = reviewer();
  const draft = randomUUID();
  const unassigned = randomUUID();
  const assignedPerson = member("Olivier Habimana");
  const other = member("Wen Liu");
  await env.pool.query("update members set approver_id = $1 where id = $2", [actor.memberId, assignedPerson.id]);
  await env.pool.query("update members set approver_id = null where id = $1", [other.id]);
  await env.pool.query(`insert into timesheets (id, org_id, member_id, week_start, status)
    values ($1, $2, $3, '2026-09-07', 'draft'), ($4, $2, $5, '2026-09-07', 'submitted')`,
    [draft, assignedPerson.orgId, assignedPerson.id, unassigned, other.id]);
  const ids = [sheet("Patrick Mugisha").id, draft, unassigned, foreign];
  for (const id of ids) {
    await expect(getTimesheetReview(actor, id, env.db)).rejects.toThrow(AccessError);
    await expect(approveTimesheets(actor, [{ id, version: 1 }], env.db)).rejects.toThrow(AccessError);
    expect((await raw(sql`select * from app_review_details(array[${id}::uuid])`)).rows).toEqual([]);
    expect((await raw(sql`select * from timesheet_lines where timesheet_id = ${id}`)).rows).toEqual([]);
    expect((await raw(sql`update timesheets set status = 'rejected', review_note = 'Check' where id = ${id}`)).rowCount).toBe(0);
  }
  expect((await raw(sql`select app_org_id() as org, app_can_see(${member("Grace Mukamana").id}) as admin`)).rows[0]).toEqual({ org: null, admin: false });
  expect((await raw(sql`select id from members where id <> app_admin_id() union all select id from clients union all select id from teams`)).rows).toEqual([]);
  expect((await raw(sql`select member_id from blocks union all select member_id from daily_rollups`)).rows).toEqual([]);
  await env.pool.query("update members set approver_id = $1 where id = $2", [other.approverId, other.id]);
});

it("rejects stale bulk decisions atomically and makes both decisions read-only history with an audit trail", async () => {
  const { db, pool } = env;
  const actor = reviewer();
  const queue = await getTimesheets(actor, { weekStart }, db);
  const pending = queue.people.filter((r) => r.status === "submitted").map((r) => r.sheet!);
  const first = pending[0]!;
  const second = pending[1]!;
  await expect(approveTimesheets(actor, [first, { ...second, version: second.version - 1 }], db)).rejects.toThrow(ValidationError);
  expect((await getTimesheetReview(actor, first.id, db)).status).toBe("submitted");
  expect((await pool.query("select action from audit_log where actor_id = $1", [actor.memberId])).rows).toEqual([]);
  await expect(rejectTimesheet(actor, second, " ", db)).rejects.toThrow(ValidationError);
  await rejectTimesheet(actor, second, "Check Thursday", db);
  expect(await approveTimesheets(actor, [first], db)).toBe(1);
  expect(await getTimesheetReview(actor, first.id, db)).toMatchObject({ status: "approved", approved: { by: "you" } });
  expect(await getTimesheetReview(actor, second.id, db)).toMatchObject({ status: "rejected", note: "Check Thursday", lastReview: { by: "you" } });
  await expect(reopenTimesheet(actor, first, "Change", db)).rejects.toThrow(AccessError);
  expect((await raw(sql`update timesheets set status = 'submitted', review_note = 'Change' where id = ${first.id}`)).rowCount).toBe(0);
  expect((await pool.query("select action from audit_log where actor_id = $1 order by action", [actor.memberId])).rows)
    .toEqual([{ action: "timesheet.approved" }, { action: "timesheet.rejected" }]);
});

it("revokes reads and writes when the named approver becomes inactive", async () => {
  const actor = reviewer();
  await env.pool.query("update members set status = 'deactivated' where id = $1", [actor.memberId]);
  expect(await getReviewer(actor, env.db)).toBeNull();
  await expect(getTimesheets(actor, { weekStart }, env.db)).rejects.toThrow(AccessError);
  expect((await raw(sql`select * from timesheets`)).rows).toEqual([]);
  expect((await raw(sql`update timesheets set status = 'rejected', review_note = 'Change'`)).rowCount).toBe(0);
});
