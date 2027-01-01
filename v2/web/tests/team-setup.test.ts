import { sql } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { TeamClients } from "@/app/setup/clients/TeamClients";
import SetupPage from "@/app/setup/page";
import { TeamPeople } from "@/app/setup/people/TeamPeople";
import Start from "@/app/start/page";
import { addToTeam, createClient, createProject, findClients, finishTeamStep, getSetup, getStarted, getTeamSetup, setAccess, setClientArchived, takeBack } from "@/lib/data";
import { getMyWeek } from "@/lib/data/my-week";
import { loadOdooClients, odooRows, type OdooExport } from "@/lib/data/odoo-clients";
import { appDb } from "@/lib/db/client";
import { desktopSync } from "@/lib/desktop-sync";
import { seededDatabase } from "./db";

const signedIn = vi.hoisted(() => ({ memberId: "" }));
vi.mock("@/lib/auth", () => ({ currentSession: async () => signedIn, webIdentity: async () => null }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "Macintosh" }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`to ${to}`); },
  usePathname: () => "/setup/clients", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push() {}, refresh() {} }),
}));

const odoo = (odooClientId: number, name: string, more: Partial<OdooExport["clients"][number]> = {}) => ({ odooClientId, name, clientInOdoo: true, mayBeAPerson: false, looksLikeSameAs: [], ...more });
const project = (projectId: number, name: string, stage = "Scheduled", createdOn = "2026-05-01") => ({ projectId, project: name, stage, archived: false, createdOn });
const ODOO: OdooExport = {
  clients: [
    odoo(1, "Balaton Estates Ltd"), odoo(2, "BALATON ESTATES LIMITED", { looksLikeSameAs: [1] }), odoo(3, "Balton Traders Rwanda Ltd"), odoo(4, "Umuravumba Coffee", { clientInOdoo: false }),
    odoo(5, "Jean Damas Karera", { mayBeAPerson: true }), odoo(6, "Sorrel Insurance Ltd"), odoo(7, "Sorel Insurance"), odoo(8, "Oakmere Hotels Ltd"), odoo(9, "Umuravumba Coffee Roasters"), odoo(10, "Umuravumba Coffee Roasters Ltd"), odoo(11, "Tarnwick Rwanda Ltd"), odoo(12, "Sorrel Insurance Brokers Ltd"),
  ],
  projects: [project(10, "S00119 - TAX Projects"), project(11, "S00120 - TAX Projects", "In Progress", "2026-01-01"), project(12, "S00121 - Old", "Completed", "2026-09-01")],
  owners: [{ client: "Balaton Estates Limited", odooClientIds: [2], projectIds: [10, 11, 12] }],
  names: [{ projectId: 11, shortName: "Tax returns" }],
};

let env: Awaited<ReturnType<typeof seededDatabase>>;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const as = (name: string) => ({ memberId: id(name) });
const team = (name: string) => env.tables.teams.find((t) => t.name === name)!.id;
const [owner, director] = ["Paul Mwangi", "Mercy Atieno"];
const q = async (text: string, args: unknown[] = []) => (await env.pool.query(text, args)).rows;
const search = (text: string) => findClients(as(director), text, env.db);
const names = async (text: string) => (await search(text)).found.map((c) => c.name);
const input = { billable: true, aliases: [], domains: [], emailDomains: [] };
const mine = async () => (await getTeamSetup(as(director), env.db))!;
const added = (r: Awaited<ReturnType<typeof addToTeam>>) => ("id" in r ? r.id : expect.fail(`asked about ${r.near.name}`));
const finished = (steps: string[]) => q("update orgs set setup = jsonb_set(setup, '{done}', $1::jsonb)", [JSON.stringify(steps)]);

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
  await q("delete from team_members where member_id = $1", [id(director)]);
  await q("insert into team_members (org_id, team_id, member_id) select org_id, $1, id from members where id = $2", [team("Tax"), id(director)]);
  await setAccess(as(owner), id(director), { firm: null, teams: { [team("Tax")]: "everything" }, leave: true, approve: true, export: true, add: true }, env.db);
  await createClient(as(owner), { ...input, name: "Sorrel Insurance", code: "SOI", private: true }, env.db);
  await createClient(as(owner), { ...input, name: "Oakmere Hotels", code: "OAK", teamIds: [team("Advisory")] }, env.db);
  await createClient(as(owner), { ...input, name: "Lowfield Dairy", code: "LOW" }, env.db);
  await createClient(as(owner), { ...input, name: "Hollin Bakery", code: "HOB", teamIds: [team("Tax")] }, env.db);
  const [org] = await q("select name from orgs");
  await loadOdooClients(env.db, org!.name, odooRows(ODOO), { apply: true });
});

beforeEach(() => { signedIn.memberId = id(director); });

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("finds a client in Odoo however it's spelled, one result for one company, and adds nothing by looking", async () => {
  const before = await q("select count(*) from clients");
  expect((await search("Bolton Estates")).found[0]).toEqual({ key: "odoo:2", name: "BALATON ESTATES LIMITED", project: "Tax returns · S00120", odoo: true, teams: [] });
  expect(await names("bolton")).toEqual(expect.arrayContaining(["BALATON ESTATES LIMITED", "Balton Traders Rwanda Ltd"]));
  expect(await names("umuravumba")).toEqual(["Umuravumba Coffee Roasters", "Umuravumba Coffee"]);
  expect(await q("select count(*) from clients")).toEqual(before);
});

it("shows a person only once most of their name is typed", async () => {
  expect(await names("Jean")).toEqual([]);
  expect(await names("Jean Karera")).toEqual(["Jean Damas Karera"]);
  expect((await search("Jean Damas Karera")).create).toBe(false);
});

it("never says anything about a private client, in the firm or in Odoo", async () => {
  for (const text of ["Sorrel Insurance", "sorrel", "Sorel Insurance", "Sorrel Insurance Brokers", "SOI"]) expect(await search(text), text).toEqual({ found: [], create: true });
  await expect(addToTeam(as(director), { key: "odoo:6" }, env.db)).rejects.toThrow("That client isn’t there any more");
  const [hidden] = await q("select id from clients where code = 'SOI'");
  await expect(addToTeam(as(director), { key: hidden!.id }, env.db)).rejects.toThrow("That client isn’t there any more");
});

it("says whose a client is when it's another team's, and doesn't add it", async () => {
  const [found] = (await search("Okmere Hotels")).found;
  expect(found).toMatchObject({ name: "Oakmere Hotels", teams: ["Advisory"] });
  await expect(addToTeam(as(director), { key: found!.key }, env.db)).rejects.toThrow("Oakmere Hotels is in Advisory.");
  expect(await addToTeam(as(director), { name: "Oakmere Hotels Ltd", sure: true }, env.db)).toMatchObject({ near: { name: "Oakmere Hotels" } });
});

it("adds a client from Odoo with its project, so the team can put hours on it at once, and takes it back", async () => {
  const client = added(await addToTeam(as(director), { key: "odoo:2" }, env.db));
  expect(await q("select name, odoo_name from projects where client_id = $1", [client])).toEqual([{ name: "Tax returns · S00120", odoo_name: "S00120 - TAX Projects" }]);
  const [staff] = await q("select m.id, m.org_id from members m join team_members r on r.member_id = m.id where r.team_id = $1 and m.role = 'employee' and m.status = 'active' order by m.id limit 1", [team("Tax")]);
  const seen = async () => (await getMyWeek({ memberId: staff!.id }, undefined, env.db)).projects.some((p) => p.clientId === client);
  expect(await seen()).toBe(true);
  const sent = JSON.stringify(await desktopSync({ orgId: staff!.org_id, memberId: staff!.id }));
  expect(sent).toContain(client);
  expect(sent).not.toMatch(/Balton Traders|S00120 - TAX/);
  expect((await mine()).clients[0]).toMatchObject({ id: client, added: true });
  expect((await search("Bolton Estates")).found[0]).toMatchObject({ key: client, teams: ["Tax"] });

  await takeBack(as(director), client, env.db);
  expect(await q("select 1 from clients where id = $1", [client])).toEqual([]);
  expect((await mine()).clients.map((c) => c.id)).not.toContain(client);
  expect((await search("Bolton Estates")).found[0]).toMatchObject({ key: "odoo:2", teams: [] });
  added(await addToTeam(as(director), { key: "odoo:2" }, env.db));
});

it("takes a client that has no team, and gives it back with none", async () => {
  const [found] = (await search("lowfeild dairy")).found;
  const client = added(await addToTeam(as(director), { key: found!.key }, env.db));
  expect((await mine()).clients.find((c) => c.id === client)?.projects).toEqual(["Client work"]);
  await takeBack(as(director), client, env.db);
  expect(await q("select 1 from client_teams where client_id = $1", [client])).toEqual([]);
  expect(await q("select archived_at from clients where id = $1", [client])).toEqual([{ archived_at: null }]);
  expect((await search("Lowfield Dairy")).found[0]).toMatchObject({ teams: [] });
});

it("creates a client, and asks first when it may be one that's there", async () => {
  expect(await addToTeam(as(director), { name: "Bolton Traders" }, env.db)).toMatchObject({ near: { name: "Balton Traders Rwanda Ltd" } });
  expect(await addToTeam(as(director), { name: "balton traders rwanda", sure: true }, env.db)).toMatchObject({ near: { name: "Balton Traders Rwanda Ltd" } });
  const close = added(await addToTeam(as(director), { name: "Bolton Traders", sure: true }, env.db));
  const fresh = added(await addToTeam(as(director), { name: "  Quillfeather   Press " }, env.db));
  expect((await mine()).clients.filter((c) => [close, fresh].includes(c.id)).map((c) => [c.name, c.projects])).toEqual([["Bolton Traders", ["Client work"]], ["Quillfeather Press", ["Client work"]]]);
  await expect(addToTeam(as(director), { name: " . " }, env.db)).rejects.toThrow("Enter the client’s name.");
});

it("asks before adding a company from Odoo that may be one the firm has", async () => {
  await createClient(as(owner), { ...input, name: "Tarnwick", code: "TAR", teamIds: [team("Advisory")] }, env.db);
  expect((await search("tarnwick")).found.map((c) => [c.key.startsWith("odoo:"), c.teams])).toEqual([[false, ["Advisory"]], [true, []]]);
  expect(await addToTeam(as(director), { key: "odoo:11" }, env.db)).toMatchObject({ near: { name: "Tarnwick", teams: ["Advisory"] } });
  const client = added(await addToTeam(as(director), { key: "odoo:11", sure: true }, env.db));
  await takeBack(as(director), client, env.db);
  for (const name of ["Tarnwick Group", "Tarnwik Services Ltd"]) expect(await addToTeam(as(director), { name }, env.db), name).toMatchObject({ near: {} });
});

it("keeps a client it made once anyone uses it, and never brings back one the owner removed", async () => {
  const fresh = async (name: string) => added(await addToTeam(as(director), { name }, env.db));
  const removable = async (client: string) => (await mine()).clients.find((c) => c.id === client)?.removable;
  const [staff] = await q("select m.id, m.org_id from members m join team_members r on r.member_id = m.id where r.team_id = $1 and m.role = 'employee' and m.status = 'active' order by m.id limit 1", [team("Advisory")]);

  const worked = await fresh("Pennant Glass");
  expect(await removable(worked)).toBe(true);
  await q("insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds) select $1, $2, '2026-12-30', id, 600, 600, 600, 0 from projects where client_id = $3", [staff!.org_id, staff!.id, worked]);
  expect(await removable(worked)).toBe(false);
  await expect(takeBack(as(director), worked, env.db)).rejects.toThrow("Pennant Glass is in use");

  for (const [name, change] of [
    ["Larkspur Inns", "update clients set billable = false where id = $1"],
    ["Merrow Boats", "update projects set name = 'Audit 2027' where client_id = $1"],
    ["Fennel Kitchens", "insert into projects (org_id, client_id, name, code, billable, keywords) select org_id, id, 'Second', 'FENX', true, '{}' from clients where id = $1"],
    ["Osier Baskets", "insert into client_assignments (org_id, client_id, member_id) select c.org_id, c.id, m.id from clients c join members m on m.org_id = c.org_id and m.role = 'employee' where c.id = $1 limit 1"],
  ] as const) {
    const changed = await fresh(name);
    await q(change, [changed]);
    expect(await removable(changed), name).toBe(false);
    await expect(takeBack(as(director), changed, env.db), name).rejects.toThrow("is in use");
  }

  const shared = await fresh("Cobbler Lane");
  await q("insert into assignments (org_id, project_id, team_id) select org_id, id, $1 from projects where client_id = $2", [team("Advisory"), shared]);
  await expect(takeBack(as(director), shared, env.db)).rejects.toThrow("Cobbler Lane is in use");
  await setClientArchived(as(owner), shared, true, env.db);
  expect((await search("Cobbler Lane")).found[0]).toMatchObject({ key: shared, removed: true });
  await expect(addToTeam(as(director), { key: shared }, env.db)).rejects.toThrow("Cobbler Lane was removed.");

  const twice = await fresh("Thistle Bindery");
  await takeBack(as(director), twice, env.db);
  await expect(takeBack(as(director), twice, env.db)).rejects.toThrow("You can only remove clients you added.");
  await setClientArchived(as(owner), await fresh("Thistle Bindery"), true, env.db);
  expect((await search("Thistle Bindery")).found[0]).toMatchObject({ removed: true });
});

it("counts a team on a client's project as the client's team, and leaves the owner's assignment alone", async () => {
  const on = async (name: string, code: string, of: string) => {
    const client = await createClient(as(owner), { ...input, name, code }, env.db);
    await createProject(as(owner), { clientId: client, name: "Audit", code: `${code}1`, billable: true, keywords: [] }, env.db);
    await q("insert into assignments (org_id, project_id, team_id) select org_id, id, $1 from projects where client_id = $2", [team(of), client]);
    return client;
  };
  const theirs = await on("Marigold Freight", "MGF", "Advisory");
  expect((await search("Marigold Freight")).found[0]).toMatchObject({ teams: ["Advisory"] });
  await expect(addToTeam(as(director), { key: theirs }, env.db)).rejects.toThrow("Marigold Freight is in Advisory.");
  const ours = await on("Juniper Press", "JUN", "Tax");
  expect((await mine()).clients.find((c) => c.id === ours)).toMatchObject({ added: false, removable: false });
  await expect(takeBack(as(director), ours, env.db)).rejects.toThrow("You can only remove clients you added.");
});

it("says the firm's own work is everyone's, and lets a name match another client's code", async () => {
  const [own] = await q("select name from clients c where not billable and not private and archived_at is null and not exists (select 1 from client_teams x where x.client_id = c.id) limit 1");
  expect((await search(own!.name)).found[0]).toMatchObject({ name: own!.name, everyone: true });
  expect((await search(own!.name)).create).toBe(false);
  expect((await mine()).clients.map((c) => c.name)).not.toContain(own!.name);
  added(await addToTeam(as(director), { name: "Oak", sure: true }, env.db));
});

it("keeps the list from Odoo from Daylens support", async () => {
  const [org] = await q("select id from orgs");
  const read = (member: string) => env.db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${org!.id}, true), set_config('app.admin_id', ${member}, true)`);
    await tx.execute(sql`set local role daylens_app`);
    return (await tx.execute(sql`select 1 from odoo_clients`)).rows.length;
  });
  expect(await read(id(director))).toBeGreaterThan(0);
  const [visitor] = await q("insert into members (org_id, name, title, email, role, support, status) values ($1, 'Daylens support', '', 'support@daylens.example', 'owner', true, 'active') returning id", [org!.id]);
  expect(await read(visitor!.id)).toBe(0);
  await q("delete from members where id = $1", [visitor!.id]);
});

it("leaves what the owner chose: nothing of theirs can be removed or brought back", async () => {
  const theirs = (await mine()).clients.find((c) => c.name === "Hollin Bakery")!;
  await expect(takeBack(as(director), theirs.id, env.db)).rejects.toThrow("You can only remove clients you added.");
  await setClientArchived(as(owner), theirs.id, true, env.db);
  expect((await search("Hollin Bakery")).found[0]).toMatchObject({ key: theirs.id, removed: true });
  await expect(addToTeam(as(director), { key: theirs.id }, env.db)).rejects.toThrow("Hollin Bakery was removed.");
  await setClientArchived(as(owner), theirs.id, false, env.db);
});

it("takes a director from the link through their own team to the download, and back to where they stopped", async () => {
  await q("delete from team_setups");
  const [firm] = await q("select setup from orgs");
  await expect(Start()).rejects.toThrow("to /setup");
  await expect(SetupPage()).rejects.toThrow("to /setup/clients");
  expect((await getStarted(as(director), env.db)).own).toEqual(["clients", "people"]);
  await finishTeamStep(as(director), "clients", env.db);
  await expect(SetupPage()).rejects.toThrow("to /setup/people");
  await expect(Start()).rejects.toThrow("to /setup");
  await finishTeamStep(as(director), "people", env.db);
  await expect(SetupPage()).rejects.toThrow("to /start");
  await expect(Start()).resolves.toBeTruthy();
  expect((await getStarted(as(director), env.db)).own).toEqual([]);
  expect((await q("select setup from orgs"))[0]).toEqual(firm);
  await expect(getSetup(as(director), env.db)).rejects.toThrow();
});

it("is only for a director whose firm is set up and who may add clients", async () => {
  for (const name of [owner, "Hana Tesfaye", "Patrick Mugisha"]) expect(await getTeamSetup(as(name), env.db), name).toBeNull();
  await expect(findClients(as("Hana Tesfaye"), "Balaton", env.db)).rejects.toThrow();
  await q("update members set can_add = false where id = $1", [id(director)]);
  expect(await getTeamSetup(as(director), env.db)).toBeNull();
  await expect(findClients(as(director), "Balaton", env.db)).rejects.toThrow("You don’t have a team to set up");
  await q("update members set can_add = true where id = $1", [id(director)]);
  await finished(["firm", "clients"]);
  expect(await getTeamSetup(as(director), env.db)).toBeNull();
  await finished(["firm", "clients", "people"]);
});

it("shows their team and nobody else's", async () => {
  const data = await mine();
  const text = [TeamClients, TeamPeople].map((x) => renderToStaticMarkup(createElement(x, { data }))).join(" ");
  expect(data.team).toBe("Tax");
  expect(text).toContain(`Your ${data.clients.length} clients are here`);
  expect(text).toContain(`Your ${data.people.length - 1} people are here`);
  expect(text).not.toMatch(/Oakmere|Sorrel/);
  const inTax = (await q("select m.name from members m join team_members r on r.member_id = m.id where r.team_id = $1 and m.status = 'active'", [team("Tax")])).map((m) => m.name);
  expect(data.people.map((p) => p.name).sort()).toEqual(inTax.sort());
});
