import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { assign, createClient, createProject, getCatalog, getMe, getTotals, setAccess, updateClient, ValidationError } from "@/lib/data";
import { asAdmin } from "@/lib/db/client";
import { NOW, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const as = (name: string) => ({ memberId: id(name) });
const team = (name: string) => env.tables.teams.find((t) => t.name === name)!.id;
const raw = (name: string, q: ReturnType<typeof sql>) => asAdmin(env.db, id(name), (tx) => tx.execute(q));
const refused = (q: Promise<unknown>) => q.then(() => "no error", (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
const WEEK = { from: "2026-11-16", to: "2026-11-22" };
const NAME = "Lakeside Breweries";
const none = { firm: null, teams: {}, leave: false, approve: false, export: false, add: false };
// Mercy works on Lakeside herself; Esther has never touched it.
const [owner, hr, auditor, director] = ["Paul Mwangi", "Esther Mutoni", "Mercy Atieno", "Hana Tesfaye"];
const lakeside = () => env.tables.clients.find((c) => c.name === NAME)!.id;
const seen = async (name: string) => (await getCatalog(as(name), WEEK, env.db)).clients.find((c) => c.name === NAME);

beforeAll(async () => {
  env = await seededDatabase();
  await setAccess(as(owner), id(hr), { ...none, firm: "statistics" }, env.db);
  await setAccess(as(owner), id(auditor), { ...none, firm: "statistics" }, env.db);
  await setAccess(as(owner), id(director), { ...none, teams: { [team("Accounting")]: "everything" } }, env.db);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("lists a client under several teams, and moves it", async () => {
  const input = { name: "Mara Coffee", code: "MCE", billable: true, aliases: [], domains: [], emailDomains: [] };
  const client = await createClient(as(owner), { ...input, teamIds: [team("Accounting"), team("Tax")] }, env.db);
  const teams = async () => (await getCatalog(as(owner), WEEK, env.db)).clients.find((c) => c.id === client)!.teamIds.sort();
  expect(await teams()).toEqual([team("Accounting"), team("Tax")].sort());
  await updateClient(as(owner), client, { name: "Mara Coffee Exporters" }, env.db);
  expect(await teams()).toHaveLength(2);
  await updateClient(as(owner), client, { teamIds: [team("Advisory")] }, env.db);
  expect(await teams()).toEqual([team("Advisory")]);
});

it("refuses a team that isn't the firm's, or is a lead's own", async () => {
  const org = env.tables.orgs[0]!.id;
  const [other] = (await env.pool.query("insert into orgs (name, short_name, domains, policy, retention) values ('Other', 'Other', '{}', '{}', '{}') returning id")).rows;
  const [theirs] = (await env.pool.query("insert into teams (org_id, name) values ($1, 'Theirs') returning id", [other.id])).rows;
  const [leads] = (await env.pool.query("insert into teams (org_id, name, lead_id, department_id) values ($1, 'A lead''s', $2, $3) returning id", [org, id("Grace Mukamana"), team("Accounting")])).rows;
  for (const teamId of [theirs.id, leads.id]) {
    await expect(updateClient(as(owner), lakeside(), { teamIds: [teamId] }, env.db)).rejects.toThrow(ValidationError);
    expect(await refused(raw(owner, sql`insert into client_teams (org_id, client_id, team_id) values (${org}, ${lakeside()}, ${teamId})`))).toMatch(/row-level security/);
  }
  expect((await getCatalog(as(owner), WEEK, env.db)).teams.map((t) => t.name)).not.toContain("A lead's");
});

it("hides a private client, its projects and its teams from someone who sees only totals", async () => {
  expect((await seen(hr))?.projects.length).toBeGreaterThan(0);
  const before = (await getTotals(as(hr), {}, NOW, env.db)).scopes[0]!;
  expect(JSON.stringify(before)).toContain(NAME);

  await updateClient(as(owner), lakeside(), { private: true }, env.db);

  expect(await seen(hr)).toBeUndefined();
  expect(JSON.stringify(await getMe(as(hr), env.db))).not.toContain(NAME);
  for (const [table, column] of [["clients", "id"], ["projects", "client_id"], ["client_teams", "client_id"]] as const) {
    const rows = (name: string) => raw(name, sql`select 1 from ${sql.identifier(table)} where ${sql.identifier(column)} = ${lakeside()}`);
    expect((await rows(hr)).rows, table).toEqual([]);
    expect((await rows(owner)).rows.length, table).toBeGreaterThan(0);
  }
  const after = (await getTotals(as(hr), {}, NOW, env.db)).scopes[0]!;
  if (before.hidden || after.hidden) throw new Error("The whole firm is large enough to show");
  expect(JSON.stringify(after)).not.toContain(NAME);
  expect(after.seconds).toBeCloseTo(before.seconds, 0);
  expect(after.clients.map((c) => c.name)).toContain("Other clients");
});

it("still shows it to a director, who sees the people working on it, to an admin who works on it, and to nobody on the staff", async () => {
  expect(await seen(director)).toMatchObject({ private: true });
  expect(await seen(auditor)).toMatchObject({ private: true });
  expect((await raw("Grace Mukamana", sql`select 1 from clients where id = ${lakeside()}`)).rows).toEqual([]);
});

it("shows someone who sees one team in full only the private clients that team is on", async () => {
  const client = await createClient(as(owner), { name: "Heron Holdings", code: "HER", billable: true, aliases: [], domains: [], emailDomains: [], private: true, teamIds: [team("Accounting")] }, env.db);
  const project = await createProject(as(owner), { clientId: client, name: "Sale advice", code: "HER-SALE", billable: true, keywords: [] }, env.db);
  const names = async (name: string) => (await getCatalog(as(name), WEEK, env.db)).clients.map((c) => c.name);
  expect(await names(director)).not.toContain("Heron Holdings");
  expect((await raw(director, sql`select 1 from projects where id = ${project}`)).rows).toEqual([]);
  const member = env.tables.teamMembers.find((r) => r.teamId === team("Accounting") && r.memberId !== id(director))!.memberId;
  await assign(as(owner), { projectId: project, memberId: member }, env.db);
  expect(await names(director)).toContain("Heron Holdings");
  expect(await names(hr)).not.toContain("Heron Holdings");
});

it("logs who made a client private or opened it up", async () => {
  await updateClient(as(owner), lakeside(), { private: false }, env.db);
  await updateClient(as(owner), lakeside(), { name: NAME }, env.db);
  const { rows } = await env.pool.query("select detail from audit_log where action = 'client.updated' and target = $1 order by at", [`client:${lakeside()}`]);
  expect(rows.map((r) => r.detail)).toEqual(["private on", "private off", null]);
});

it("keeps an admin of one team to that team's list", async () => {
  await setAccess(as(owner), id(director), { ...none, teams: { [team("Accounting")]: "everything" }, add: true }, env.db);
  const input = { name: "Quarry Lane Dental", code: "QLD", billable: true, aliases: [], domains: [], emailDomains: [] };
  const client = await createClient(as(owner), { ...input, teamIds: [team("Accounting"), team("Tax")] }, env.db);
  const move = (...names: string[]) => updateClient(as(director), client, { teamIds: names.map(team) }, env.db);
  const teams = async () => (await getCatalog(as(owner), WEEK, env.db)).clients.find((c) => c.id === client)!.teamIds.sort();

  expect((await getCatalog(as(director), WEEK, env.db)).teams.map((t) => t.name)).toEqual(["Accounting"]);
  await move();
  expect(await teams()).toEqual([team("Tax")]);
  await move("Accounting", "Tax");
  expect(await teams()).toEqual([team("Accounting"), team("Tax")].sort());
  await expect(move("Accounting", "Tax", "Advisory")).rejects.toThrow("Pick from the teams you run.");
  await expect(createClient(as(director), { ...input, name: "Ridgeway Farms", code: "RID", teamIds: [team("Tax")] }, env.db)).rejects.toThrow("Pick from the teams you run.");

  const org = env.tables.orgs[0]!.id;
  expect(await refused(raw(director, sql`insert into client_teams (org_id, client_id, team_id) values (${org}, ${client}, ${team("Advisory")})`))).toMatch(/row-level security/);
  await raw(director, sql`delete from client_teams where client_id = ${client}`);
  expect(await teams()).toEqual([team("Tax")]);
});
