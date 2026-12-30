import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { getDirectory, getMyTeam, getPeople, getPerson, getTimesheetExport, getTimesheetReview, getTimesheets, logExport, pickPerson, setAccess, startTeam } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { requestWeekChange } from "@/lib/data/week-changes";
import { readFirmPage, writeFirm } from "@/lib/desktop-firm";
import { appDb, asAdmin } from "@/lib/db/client";
import { seededDatabase } from "./db";

vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));
let env: Awaited<ReturnType<typeof seededDatabase>>;
const director = { memberId: randomUUID() };
const lead = { memberId: randomUUID() };
const reviewer = { memberId: randomUUID() };
const local = randomUUID(), delegated = randomUUID(), sibling = randomUUID();
const department = randomUUID(), other = randomUUID();
const owner = () => ({ memberId: env.tables.members.find((m) => m.role === "owner")!.id });
const rights = { firm: null, leave: false, approve: true, add: false, export: true };
const home = { ...rights, teams: { [department]: "everything" as const } };
const week = { from: "2031-03-03", to: "2031-03-09" };
const weekStart = week.from;
const sheets = new Map<string, { id: string; version: number }>();
const reason = "Correct a meeting duration";
const people = async (memberId: string) => (await getDirectory({ memberId })).people.map((m) => m.id).sort();
const visible = (memberId: string) => asAdmin(env.db, memberId, async (tx) =>
  (await tx.execute<{ id: string }>(sql`select member_id as id from week_changes order by member_id`)).rows.map((r) => r.id));

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
  const orgId = env.tables.orgs[0]!.id;
  const pool = env.pool;
  await pool.query("insert into teams (id, org_id, name) values ($1, $2, 'North'), ($3, $2, 'West')", [department, orgId, other]);
  for (const [id, name, team, role] of [
    [director.memberId, "Director", department, "admin"], [lead.memberId, "Lead", other, "approver"],
    [reviewer.memberId, "Reviewer", other, "approver"], [local, "Local", department, "employee"],
    [delegated, "Selected", other, "employee"], [sibling, "Sibling", other, "employee"],
  ] as const) {
    await pool.query("insert into members (id, org_id, name, email, title, role, status) values ($1,$2,$3,$4,'',$5,'active')",
      [id, orgId, name, name.toLowerCase() + "@scope.example", role]);
    await pool.query("insert into team_members (org_id,member_id,team_id) values ($1,$2,$3)", [orgId, id, team]);
  }
  await setAccess(owner(), director.memberId, home);
  await startTeam(lead, "West design");
  await pickPerson(lead, delegated, true);
  await pool.query("update members set approver_id = $1 where id = $2", [reviewer.memberId, sibling]);
  for (const id of [local, delegated, sibling]) {
    const { rows } = await pool.query("insert into timesheets (org_id,member_id,week_start,status,submitted_at) values ($1,$2,$3,'submitted',now()) returning id, version", [orgId, id, weekStart]);
    sheets.set(id, rows[0]);
    await requestWeekChange({ memberId: id }, { weekStart, reason });
  }
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("adds one lead's team to a director’s function and removes it on the next request without widening to siblings", async () => {
  const teamId = (await getMyTeam(lead)).id!;
  const get = (id: string) => readFirmPage(director, "person", new URLSearchParams({ id, date: weekStart }));
  const review = (id: string) => readFirmPage(director, "approval", new URLSearchParams({ id: sheets.get(id)!.id }));
  const respond = (id: string) => writeFirm(director, "send-back", { sheet: sheets.get(id), comment: "Please update" });
  const outside = async (id: string) => {
    await expect(get(id)).rejects.toThrow(AccessError);
    await expect(review(id)).rejects.toThrow(AccessError);
    await expect(respond(id)).rejects.toThrow(AccessError);
  };
  expect(await people(director.memberId)).toEqual([director.memberId, local].sort());
  await outside(delegated);
  await setAccess(owner(), director.memberId, { ...home, teams: { ...home.teams, [teamId]: "everything" } });
  expect(await people(director.memberId)).toEqual([director.memberId, local, delegated].sort());
  expect(await visible(director.memberId)).toEqual([local, delegated].sort());
  expect(await get(delegated)).toMatchObject({ data: { member: { id: delegated } } });
  expect(await review(delegated)).toMatchObject({ data: { changeRequest: reason } });
  expect((await getTimesheetExport(director, { weekStart, teamId })).queue.people.map((m) => m.memberId)).toEqual([delegated]);
  await expect(getTimesheets(director, { weekStart, teamId: other })).rejects.toThrow(AccessError);
  await outside(sibling);
  await setAccess(owner(), director.memberId, { ...home, teams: { ...home.teams, [teamId]: "statistics" } });
  await outside(delegated);
  expect(await visible(director.memberId)).toEqual([local]);
  await setAccess(owner(), director.memberId, home);
  await expect(getPeople(director, { ...week, teamId })).rejects.toThrow(AccessError);
  await expect(getTimesheetExport(director, { weekStart, teamId })).rejects.toThrow(AccessError);
  expect(await review(local)).toMatchObject({ data: { changeRequest: reason } });
});

it("lets a lead review only the picked team without gaining export access", async () => {
  const sheet = sheets.get(delegated)!;
  expect(await people(lead.memberId)).toEqual([delegated]);
  expect(await visible(lead.memberId)).toEqual([delegated]);
  expect(await getTimesheetReview(lead, sheet.id)).toMatchObject({ changeRequest: reason });
  await expect(getTimesheetExport(lead, { weekStart })).rejects.toThrow(AccessError);
  await expect(getPerson(lead, { ...week, memberId: sibling })).rejects.toThrow(AccessError);
  await expect(pickPerson(lead, local, true)).rejects.toThrow(AccessError);
  await expect(setAccess(lead, lead.memberId, home)).rejects.toThrow(AccessError);
  await pickPerson(lead, delegated, false);
  expect(await visible(lead.memberId)).toEqual([]);
  await expect(getTimesheetReview(lead, sheet.id)).rejects.toThrow(AccessError);
  await expect(writeFirm(lead, "send-back", { sheet, comment: "Please update" })).rejects.toThrow(AccessError);
  await pickPerson(lead, delegated, true);
});

it("keeps named approvals separate from activity, downloads and former assignments", async () => {
  const sheet = sheets.get(sibling)!;
  expect(await visible(reviewer.memberId)).toEqual([sibling]);
  expect(await getTimesheetReview(reviewer, sheet.id)).toMatchObject({ changeRequest: reason });
  await expect(getPerson(reviewer, { ...week, memberId: sibling })).rejects.toThrow(AccessError);
  await expect(getTimesheetExport(reviewer, { weekStart })).rejects.toThrow(AccessError);
  await env.pool.query("update members set approver_id = null where id = $1", [sibling]);
  expect(await visible(reviewer.memberId)).toEqual([]);
  await expect(getTimesheetReview(reviewer, sheet.id)).rejects.toThrow(AccessError);
  await expect(writeFirm(reviewer, "send-back", { sheet, comment: "Please update" })).rejects.toThrow(AccessError);
  await env.pool.query("update members set approver_id = $1 where id = $2", [reviewer.memberId, sibling]);
});

it("exports only visible pages and requires both switches to download the approvals queue", async () => {
  const sheet = sheets.get(local)!;
  await setAccess(owner(), director.memberId, { ...home, approve: false });
  await expect(getTimesheetReview(director, sheet.id)).rejects.toThrow(AccessError);
  await expect(getTimesheetExport(director, { weekStart })).rejects.toThrow(AccessError);
  expect((await getPeople(director, week)).length).toBe(2);
  await logExport(director, "People");
  await setAccess(owner(), director.memberId, { ...home, export: false });
  expect(await getTimesheetReview(director, sheet.id)).toMatchObject({ changeRequest: reason });
  await expect(getTimesheetExport(director, { weekStart })).rejects.toThrow(AccessError);
  await setAccess(owner(), director.memberId, home);
  const { queue } = await getTimesheetExport(director, { weekStart });
  expect(queue.people.map((person) => person.memberId).sort()).toEqual([director.memberId, local].sort());
});
