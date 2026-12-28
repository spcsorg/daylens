import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approveTimesheets, getPeople, getPerson, setAccess, startTeam } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { asAdmin } from "@/lib/db/client";
import { seededDatabase } from "./db";

const lead = "Kwame Mensah";
const [owner, director, counter] = ["Paul Mwangi", "Ivan Petrov", "Grace Mukamana"];
const none = { firm: null, teams: {}, leave: false, approve: false, export: false, add: false };
const WEEK = { from: "2026-11-16", to: "2026-11-22" };
type Person = { id: string; name: string };

let env: Awaited<ReturnType<typeof seededDatabase>>;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const as = (name: string) => ({ memberId: id(name) });
const team = (name: string) => env.tables.teams.find((t) => t.name === name)!.id;
let same: Person, other: Person, teamless: Person;

beforeAll(async () => {
  env = await seededDatabase();
  const only = async (name: string) => (await env.pool.query<Person>(
    "select m.id, m.name from members m join team_members r on r.member_id = m.id where m.role = 'employee' and m.status = 'active' and m.name <> $2 group by m.id having array_agg(r.team_id) = array[$1::uuid] order by m.id",
    [team(name), counter])).rows;
  same = (await only("Advisory"))[0]!;
  [other, teamless] = (await only("Tax")) as [Person, Person];
  await env.pool.query("update members set approver_id = null where approver_id = $1", [id(lead)]);
  await env.pool.query("update members set approver_id = $1 where id = any($2)", [id(lead), [same.id, other.id, teamless.id]]);
  await env.pool.query("delete from team_members where member_id = $1", [teamless.id]);
  await env.pool.query("delete from timesheets where member_id = any($1) and week_start = $2", [[same.id, other.id, teamless.id], WEEK.from]);
  await env.pool.query("insert into timesheets (org_id, member_id, week_start, status, submitted_at) select org_id, id, $2, 'submitted', now() from members where id = any($1)", [[same.id, other.id, teamless.id], WEEK.from]);
  await setAccess(as(owner), id(director), { ...none, teams: { [team("Advisory")]: "everything" }, approve: true }, env.db);
  await setAccess(as(owner), id(counter), { ...none, teams: { [team("Advisory")]: "statistics" } }, env.db);
  await startTeam(as(lead), "Deals", env.db);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

/** Whether a viewer sees a person's records, and whether the person is in the totals they're given. */
async function view(viewer: string, person: Person) {
  const { rows } = await asAdmin(env.db, id(viewer), (tx) => tx.execute(sql`
    select app_can_see(${person.id}) as "seen", app_covers(${person.id}, array['statistics', 'everything']::access_level[]) as "counted"`));
  return rows[0];
}

it("takes only the person in the lead's own department into the new team", async () => {
  expect((await getPeople(as(lead), WEEK, env.db)).map((p) => p.name)).toEqual([same.name]);
  for (const person of [other, teamless]) await expect(getPerson(as(lead), { ...WEEK, memberId: person.id }, env.db), person.name).rejects.toThrow(AccessError);
});

it("shows nobody else to the lead, or to whoever looks after the department", async () => {
  for (const viewer of [lead, director]) {
    expect(await view(viewer, same), viewer).toEqual({ seen: true, counted: true });
    for (const person of [other, teamless]) expect(await view(viewer, person), viewer).toEqual({ seen: false, counted: false });
  }
  expect(await view(counter, same)).toEqual({ seen: false, counted: true });
  for (const person of [other, teamless]) expect(await view(counter, person)).toEqual({ seen: false, counted: false });
});

it("leaves no one without someone to approve them, and no waiting week stuck", async () => {
  const left = [other.id, teamless.id];
  const { rows: approvers } = await env.pool.query("select approver_id from members where id = any($1)", [left]);
  expect(approvers).toEqual([{ approver_id: null }, { approver_id: null }]);
  const { rows: logged } = await env.pool.query("select target from audit_log where action = 'member.approver_changed' and detail = 'No approver' and actor_id = $1", [id(lead)]);
  expect(logged.map((r) => r.target).sort()).toEqual(left.map((x) => "member:" + x).sort());
  const { rows: sheets } = await env.pool.query<{ id: string; version: number }>("select id, version from timesheets where member_id = any($1) and week_start = $2", [left, WEEK.from]);
  expect(await approveTimesheets(as(owner), sheets, env.db)).toBe(2);
});
