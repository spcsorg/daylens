import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { appDb } from "@/lib/db/client";
import { setAccess, setMemberActive } from "@/lib/data";
import { claudeSession } from "@/lib/data/claude";
import { runWork, workTools } from "@/lib/data/claude-work";
import { getMyWeek, saveMyWeek } from "@/lib/data/my-week";
import { answer } from "@/lib/mcp";
import { addDays, mondayOf, localDate } from "@/lib/domain/time";
import { NOW, seededDatabase } from "./db";

vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const member = (name: string) => env.tables.members.find((m) => m.name === name)!;
const as = (name: string) => ({ memberId: member(name).id, orgId: member(name).orgId, work: true });
const send = async (name: string, method: string, params: object = {}) => {
  const { body } = await answer({ jsonrpc: "2.0", id: 1, method, params }, new Headers({ "mcp-protocol-version": "2025-11-25" }), as(name), "https://work.example", env.db);
  return (body as { result: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[]; structuredContent?: Record<string, never> } }).result;
};
const tools = async (name: string) => (await send(name, "tools/list")).tools!.map((x) => x.name);
const ask = (name: string, tool: string, args: object = {}) => send(name, "tools/call", { name: tool, arguments: args });
const week = mondayOf(localDate(NOW, "Africa/Kigali"));
const span = { from: addDays(week, -28), to: addDays(week, 6) };
const q = async <T extends object>(text: string, values: unknown[] = []) => (await env.pool.query<T>(text, values)).rows;

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
  await setAccess({ memberId: member("Paul Mwangi").id }, member("Zainab Bello").id, { hr: true, firm: null, teams: {}, leave: false, approve: false, export: false, add: false }, env.db);
});
afterAll(async () => { await env.pool.end(); await env.drop(); });

it("gives each level the tools its pages open, and nothing past them", async () => {
  const mine = ["my_week", "my_time"], change = "request_week_change", lists = ["list_teams", "list_clients", "send_clients"];
  expect(await tools("Grace Mukamana")).toEqual([...mine, change]);
  expect(await tools("Patrick Mugisha")).toEqual([...mine, "weeks_to_review", "read_week", change]);
  expect(await tools("Diane Ingabire")).toEqual([...mine, "weeks_to_review", "read_week", "people_time", "client_time", change, ...lists]);
  expect(await tools("Zainab Bello")).toEqual([...mine, "staff_list", change]);
  expect(await tools("Paul Mwangi")).toEqual([...mine, "weeks_to_review", "read_week", "people_time", "client_time", "staff_list", change, ...lists]);
});

it("refuses a tool the level doesn't have, even when it is asked for by name", async () => {
  for (const [who, tool, args] of [
    ["Grace Mukamana", "people_time", span], ["Grace Mukamana", "weeks_to_review", {}], ["Grace Mukamana", "staff_list", {}],
    ["Patrick Mugisha", "client_time", span], ["Patrick Mugisha", "staff_list", {}], ["Zainab Bello", "people_time", span],
    ["Zainab Bello", "read_week", { person: "Grace Mukamana" }], ["Diane Ingabire", "staff_list", {}],
  ] as const) {
    const { body } = await answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }, new Headers(), as(who), "https://work.example", env.db);
    expect(body, `${who} ${tool}`).toMatchObject({ error: { message: "Unknown tool" } });
  }
  // The functions behind them refuse too, should a list of tools ever be wrong.
  const all = await workTools(as("Paul Mwangi"), env.db);
  for (const tool of all.filter((x) => x.others)) {
    const args = tool.name === "read_week" ? { person: "Paul Mwangi" } : tool.name.endsWith("_time") ? span : {};
    await expect(runWork(tool, args, as("Grace Mukamana"), env.db), tool.name).rejects.toThrow();
  }
});

it("answers what someone did for a client, and whether their week is ready, from all of their own time and nobody else's", async () => {
  type Mine = { recorded_hours: number; entered_hours: number; work: { client: string; project: string; recorded_hours: number; hours_they_cant_enter?: number }[] };
  const grace = member("Grace Mukamana");
  // An hour for a client with no project, which the dashboard counts for the client and a timesheet can't.
  const zone = "Africa/Kigali", client = env.tables.clients.find((c) => c.name === "Hillcrest Schools Trust")!;
  const recorded = async () => (await q<{ client: string; project: string; hours: number }>(`select coalesce(c.name, 'No client') as client, coalesce(p.name, 'No project') as project, sum(r.seconds)::float / 3600 as hours
    from daily_rollups r left join projects p on p.id = r.project_id left join clients c on c.id = p.client_id where r.member_id = $1 and r.date between $2 and $3 group by 1, 2`, [grace.id, span.from, span.to]));
  const time = async (args = {}) => (await ask("Grace Mukamana", "my_time", { ...span, ...args })).structuredContent as unknown as Mine;
  const truth = await recorded(), mine = await time();
  expect(truth.length).toBeGreaterThan(3);
  expect(mine.recorded_hours).toBeCloseTo(truth.reduce((n, r) => n + r.hours, 0), 1);
  for (const r of truth.filter((x) => x.client !== "No client")) expect(mine.work.find((w) => w.client === r.client && w.project === r.project)?.recorded_hours, r.project).toBeCloseTo(r.hours, 1);
  for (const name of new Set(truth.map((r) => r.client).filter((x) => x !== "No client"))) {
    const one = await time({ client: name.toUpperCase() });
    expect(new Set(one.work.map((w) => w.client))).toEqual(new Set([name]));
    expect(one.recorded_hours, name).toBeGreaterThanOrEqual(truth.filter((r) => r.client === name).reduce((n, r) => n + r.hours, 0) - 0.02);
  }
  const [loose] = await q<{ id: string }>(`select id from blocks where member_id = $1 and project_id is null and client_id is null and kind = 'work' and not deleted and ("start" at time zone $2)::date between $3 and $4 order by "end" - "start" desc limit 1`, [grace.id, zone, span.from, span.to]);
  const before = (await time({ client: client.name })).recorded_hours;
  await q("update blocks set client_id = $1 where id = $2", [client.id, loose!.id]);
  const after = await time({ client: client.name });
  expect(after.recorded_hours).toBeGreaterThan(before);
  expect(after.work.map((w) => w.project)).toContain("No project");
  expect((await time()).recorded_hours).toBeCloseTo(mine.recorded_hours, 1);
  // With nothing saved, the week is filled in from projects she's on, and what she isn't on is said and still counted.
  await q("delete from timesheets where member_id = $1", [grace.id]);
  const open = await time();
  expect(open.recorded_hours).toBeCloseTo(mine.recorded_hours, 1);
  expect(open.work.filter((w) => w.hours_they_cant_enter).map((w) => w.client)).toContain("Kestrel & Vale (internal)");
  // An hour entered, and then off the project: only the rest of the day is stuck.
  const [day] = await q<{ date: string; project: string; hours: number }>("select r.date::text, r.project_id as project, r.seconds::float / 3600 as hours from daily_rollups r where r.member_id = $1 and r.date between $2 and $3 and r.project_id is not null order by r.seconds desc limit 1", [grace.id, span.from, span.to]) as [{ date: string; project: string; hours: number }];
  const monday = mondayOf(day.date), { version } = await getMyWeek(as("Grace Mukamana"), monday, env.db);
  const { projects } = await saveMyWeek(as("Grace Mukamana"), { weekStart: monday, version, submit: false, lines: [{ date: day.date, projectId: day.project, hours: 1, description: "Books" }] }, env.db);
  await q("delete from assignments where project_id = $1", [day.project]);
  const off = (await ask("Grace Mukamana", "my_time", { from: day.date, to: day.date })).structuredContent as unknown as Mine;
  expect(off.work.find((w) => w.project === projects.find((p) => p.id === day.project)!.name)!.hours_they_cant_enter).toBeCloseTo(day.hours - 1, 1);
  const ready = (await ask("Grace Mukamana", "my_week", { week })).structuredContent;
  expect(ready).toMatchObject({ week_start: week, status: expect.any(String), entered_hours: expect.any(Number), working_days_with_nothing_entered: expect.any(Array) });
  expect(JSON.stringify([mine, ready])).not.toMatch(/Patrick|Diane|Tomás/);
});

it("shows a lead and a director only the people they answer for, and says nothing about the others", async () => {
  const outside = await ask("Diane Ingabire", "read_week", { person: "Tomás Herrera", week });
  expect(outside).toMatchObject({ isError: true });
  expect(outside.content![0]!.text).toBe("There’s no person by that name that you can see.");
  expect((await ask("Diane Ingabire", "read_week", { person: "Nobody Atall", week })).content![0]!.text).toBe(outside.content![0]!.text);
  const people = (await ask("Diane Ingabire", "people_time", span)).structuredContent as unknown as { people: { name: string }[] };
  expect(people.people.length).toBeGreaterThan(3);
  expect(people.people.map((p) => p.name)).not.toContain("Tomás Herrera");
  const firm = (await ask("Paul Mwangi", "people_time", span)).structuredContent as unknown as typeof people;
  expect(firm.people.length).toBeGreaterThan(people.people.length);
  const sent = (await ask("Patrick Mugisha", "weeks_to_review", { week: addDays(week, -7) })).structuredContent as unknown as { people: { name: string }[] };
  const own = new Set((await q<{ name: string }>("select name from members where approver_id = $1", [member("Patrick Mugisha").id])).map((x) => x.name));
  expect(sent.people.length).toBeGreaterThan(0);
  for (const p of sent.people) expect(own.has(p.name), p.name).toBe(true);
  const staff = JSON.stringify((await ask("Zainab Bello", "staff_list")).structuredContent);
  expect(staff).toContain("Grace Mukamana");
  for (const c of env.tables.clients) expect(staff).not.toContain(c.name);
});

it("gives the same hours by client as by person, with time that had no project and people who have left", async () => {
  type Clients = { clients: { client: string; recorded_hours: number; projects: { project: string }[] }[] };
  type People = { people: { name: string; recorded_hours: number; has_left?: true }[] };
  const clients = async (args = {}) => ((await ask("Paul Mwangi", "client_time", { ...span, ...args })).structuredContent as unknown as Clients).clients;
  const people = async (args = {}) => ((await ask("Paul Mwangi", "people_time", { ...span, ...args })).structuredContent as unknown as People).people;
  const sum = (rows: { recorded_hours: number }[]) => rows.reduce((n, r) => n + r.recorded_hours, 0);
  const [{ all }] = await q<{ all: number }>("select sum(seconds)::float / 3600 as all from daily_rollups where org_id = $1 and date between $2 and $3", [member("Paul Mwangi").orgId, span.from, span.to]) as [{ all: number }];
  expect(sum(await clients())).toBeCloseTo(all, 0);
  expect(sum(await people())).toBeCloseTo(all, 0);
  const loose = (await clients()).find((c) => c.client === "Hillcrest Schools Trust")!;
  expect(loose.projects.map((p) => p.project), "given a block with no project above").toContain("No project");
  for (const c of (await clients()).filter((x) => x.client !== "No client")) {
    expect(Math.abs(sum(await people({ client: c.client })) - c.recorded_hours), c.client).toBeLessThan(0.2);
    expect((await clients({ client: c.client }))[0]!.recorded_hours).toBe(c.recorded_hours);
  }
  await q("update members set status = 'deactivated' where id = $1", [member("Brian Otieno").id]);
  expect((await people()).find((p) => p.name === "Brian Otieno")).toMatchObject({ has_left: true });
  expect(sum(await people())).toBeCloseTo(all, 0);
  await q("update members set status = 'active' where id = $1", [member("Brian Otieno").id]);
});

it("means the client the firm still has when an archived one has the same name", async () => {
  const [{ id }] = await q<{ id: string }>("insert into clients (id, org_id, name, code, aliases, domains, billable, archived_at) values (gen_random_uuid(), $1, 'Lakeside Breweries', 'LAKEOLD', '{}', '{}', true, now()) returning id", [member("Paul Mwangi").orgId]) as [{ id: string }];
  const got = (await ask("Paul Mwangi", "client_time", { ...span, client: "lakeside breweries" })).structuredContent as unknown as { clients: { recorded_hours: number }[] };
  expect(got.clients[0]!.recorded_hours).toBeGreaterThan(10);
  await q("delete from clients where id = $1", [id]);
});

it("reads the staff list for the week a day is in, and says when a reviewer can't see who is missing", async () => {
  const today = localDate(Date.now(), "Africa/Kigali");
  expect((await ask("Zainab Bello", "staff_list", { week: today })).structuredContent).toMatchObject({ week_start: mondayOf(today) });
  expect((await ask("Patrick Mugisha", "weeks_to_review", { week })).structuredContent).toMatchObject({ missing_not_shown: true });
  expect((await ask("Paul Mwangi", "weeks_to_review", { week })).structuredContent).not.toHaveProperty("missing_not_shown");
});

it("logs that other people were read, and never the person's own week", async () => {
  await q("delete from audit_log where action = 'claude.read'");
  await ask("Grace Mukamana", "my_week");
  await ask("Paul Mwangi", "weeks_to_review", { week });
  expect(await q("select actor_id, detail from audit_log where action = 'claude.read'")).toEqual([{ actor_id: member("Paul Mwangi").id, detail: "See weeks to review" }]);
});

it("turns away bad dates, long spans and anything it doesn't take", async () => {
  for (const args of [{ from: "yesterday", to: span.to }, { from: span.to, to: span.from }, { from: "2026-01-01", to: "2026-12-01" }, { ...span, memberId: member("Paul Mwangi").id }])
    expect(await ask("Grace Mukamana", "my_time", args)).toMatchObject({ isError: true });
});

it("ends for someone who has left, and follows a change of level at once", async () => {
  const { createHash } = await import("node:crypto");
  const token = "t".repeat(43), hash = (v: string) => createHash("sha256").update(v).digest("base64url");
  const who = member("Patrick Mugisha");
  await q("insert into claude_connections (org_id, member_id, work, access_hash, access_expires, refresh_hash, refresh_expires, connected_at) values ($1, $2, true, $3, now() + interval '1 hour', 'r', now() + interval '1 day', now())", [who.orgId, who.id, hash(token)]);
  expect(await claudeSession(`Bearer ${token}`, env.db)).toEqual({ memberId: who.id, orgId: who.orgId, changesOnly: false, work: true });
  await q("update members set role = 'employee' where id = $1", [who.id]);
  expect(await tools("Patrick Mugisha")).toEqual(["my_week", "my_time", "request_week_change"]);
  await setMemberActive({ memberId: member("Paul Mwangi").id }, who.id, false, env.db);
  expect(await claudeSession(`Bearer ${token}`, env.db)).toBeNull();
  await expect(workTools(as("Patrick Mugisha"), env.db)).rejects.toThrow();
});
