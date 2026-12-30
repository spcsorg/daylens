import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { getPerson } from "@/lib/data";
import { askReports } from "@/lib/data/askReports";
import { getReports, logReportAsk } from "@/lib/data/reports";
import { hrs } from "@/lib/format";
import { asAdmin } from "@/lib/db/client";
import { seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const owner = () => ({ memberId: env.tables.members.find((m) => m.role === "owner")!.id });
const director = () => ({ memberId: env.tables.members.find((m) => m.role === "admin" && env.tables.accessGrants.some((g) => g.memberId === m.id && g.teamId))!.id });
const weekStart = "2026-11-23";

beforeAll(async () => { env = await seededDatabase(); });
afterAll(async () => { await env.pool.end(); await env.drop(); });

it("preserves per-person access for raw SQL reads of blocks, totals and submitted sheets", async () => {
  const memberIds = env.tables.members.map((m) => m.id);
  for (const viewer of [owner(), director(), ...["employee", "approver"].map(role => ({ memberId: env.tables.members.find(m => m.role === role)!.id }))]) {
    await asAdmin(env.db, viewer.memberId, async (tx) => {
      const expected = (await tx.execute<{ id: string }>(sql`
        select id from unnest(array[${sql.join(memberIds.map(id => sql`${id}::uuid`), sql`,`)}]) viewer(id)
        where app_org_id() is not null and app_can_see(id) order by id`)).rows;
      const visible = await tx.execute(sql`select app_visible_members() as id order by id`);
      expect(visible.rows).toEqual(expected);
      const extra = await tx.execute(sql`
        select member_id from blocks where member_id not in (select app_visible_members())
        union all select member_id from daily_rollups where member_id not in (select app_visible_members())
        union all select member_id from timesheets where member_id not in (select app_visible_members())
          and not (status in ('submitted','approved','rejected') and app_can_review(org_id, member_id)) limit 1`);
      expect(extra.rows).toEqual([]);
    });
  }
});

it("adds monthly client, project and app totals that reconcile to the weekly data without returning a month of entries", async () => {
  const memberId = (await getReports(owner(), { weekStart }, env.db)).people[0]!.id;
  const read = (from: string, to: string) => getPerson(owner(), { memberId, from, to }, env.db);
  const month = await read("2026-11-01", "2026-11-30");
  expect(month.entries).toEqual([]);
  expect(month.apps.length).toBeGreaterThan(0);
  for (const rows of [month.byClient, month.byProject]) {
    expect(rows.reduce((n, r) => n + r.seconds, 0)).toBeCloseTo(month.totals.seconds);
  }
  const apps = new Map<string, number>();
  for (const [from, to] of [[1,7],[8,14],[15,21],[22,28],[29,30]] as const) {
    const day = (n: number) => "2026-11-" + String(n).padStart(2, "0");
    for (const { name, seconds } of (await read(day(from), day(to))).apps) apps.set(name, (apps.get(name) ?? 0) + seconds);
  }
  expect(new Map(month.apps.map(a => [a.name, a.seconds]))).toEqual(apps);
});

it("answers plain questions only for the people, clients and apps in this team's filtered report", async () => {
  const actor = director();
  const teamId = env.tables.accessGrants.find(g => g.memberId === actor.memberId && g.teamId)!.teamId!;
  const team = await getReports(actor, { weekStart, teamId }, env.db);
  const client = team.clients.find(c => c.id && c.seconds)!;
  const data = await getReports(actor, { weekStart, teamId, clientId: client.id! }, env.db);
  const who = client.contributors[0]!;
  expect(askReports(team, `How many hours did ${who.name} work on ${client.name}?`).metric?.seconds).toBe(who.seconds);
  expect(askReports(data, `How much time did we spend on ${client.name} this week?`).metric?.seconds).toBe(client.seconds);
  expect(askReports(data, `How many hours did ${who.name} work?`).metric?.seconds).toBe(who.seconds);
  expect(askReports({ ...data, people: [...data.people, { ...data.people[0]!, name: who.name }] }, `How many hours did ${who.name} work?`).metric).toBeUndefined();
  const app = data.apps[0]!;
  expect(app.seconds).toBeGreaterThan(0);
  expect(askReports(data, "Which app did we use most?").rows).toEqual(data.apps);
  expect(askReports(data, `How much time did we spend in ${app.name}?`).metric).toEqual(app);
  expect(data.apps.reduce((sum, row) => sum + row.seconds, 0)).toBeLessThanOrEqual(data.current.seconds);
  const all = await getReports(owner(), { weekStart }, env.db);
  const other = all.people.find(p => !team.people.some(x => x.id === p.id))!;
  const question = `How many hours did ${other.name} work?`;
  const answer = askReports(all, question);
  expect(answer.personId).toBe(other.id);
  expect(askReports(team, question).text).toContain("I can’t answer");
  expect(askReports(team, "What about last week?", answer).metric).toBeUndefined();
});

it("links a team's email hours and a client's previous month to scoped people and logs the returned totals", async () => {
  const actor = director();
  const teamId = env.tables.accessGrants.find(g => g.memberId === actor.memberId && g.teamId)!.teamId!;
  const data = await getReports(actor, { weekStart, teamId }, env.db);
  const team = data.teams.find(t => t.id === teamId)!;
  const ask = (question: string, date = weekStart) => logReportAsk(actor, { date, teamId }, [question], env.db, Date.parse("2026-12-10T10:00:00Z"));
  const email = await ask(`How much time did the ${team.name} team spend in email this week?`);
  const members = new Set(data.people.map(p => p.id));
  expect(email.evidence?.people.every(p => members.has(p.id))).toBe(true);
  const outlook = data.apps.find(app => app.name === "Outlook")!;
  expect(email.evidence?.people.reduce((n, p) => n + p.seconds, 0)).toBeCloseTo(outlook.seconds);
  const client = data.clients.find(c => c.id && c.seconds)!;
  const month = await ask(`Who worked on ${client.name} last month?`, "2026-12-07");
  expect(month.evidence).toMatchObject({ range: "month", from: "2026-11-01" });
  expect(month.evidence!.people.length).toBeGreaterThan(0);
  expect(month.evidence!.people.every(p => members.has(p.id))).toBe(true);
  const record = (await env.pool.query("select detail from audit_log where action='report.asked' order by at desc limit 1")).rows[0].detail;
  const [summary, range, ...contributors] = record.split("\n");
  expect(summary).toContain(month.text);
  expect(range).toBe("month from 2026-11-01");
  expect(contributors).toEqual(month.evidence!.people.map(p => `${p.id} (${hrs(p.seconds)})`));
  const outsiders = env.tables.members.filter(m => !members.has(m.id));
  for (const m of outsiders) expect(record).not.toContain(m.id);
  const other = env.tables.teams.find(t => t.id !== teamId)!;
  const denied = await ask(`How much time did the ${other.name} team spend in Outlook?`);
  expect(denied.evidence).toBeUndefined();
  expect(denied.text).toContain("I can’t answer");
});
