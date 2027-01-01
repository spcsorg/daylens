import { sql } from "drizzle-orm";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import OverviewPage from "@/app/(admin)/overview/page";
import { AccessStep, whoCanSee } from "@/app/setup/access/AccessStep";
import { ClientsStep } from "@/app/setup/clients/ClientsStep";
import { FirmStep } from "@/app/setup/firm/FirmStep";
import SetupPage from "@/app/setup/page";
import { Ready } from "@/app/setup/ready/Ready";
import { defaultApprover } from "@/app/setup/people/PeopleList";
import { PeopleStep } from "@/app/setup/people/PeopleStep";
import { addClients, addPerson, addProject, createClient, finishStep, getMe, getSetup, putOnClient, saveFirm, setAccess, setClientBillable, setPersonRole, setPersonTeam, setWhoSees, setClientArchived, updateClient, updateMember, ValidationError } from "@/lib/data";
import { getMyWeek } from "@/lib/data/my-week";
import { markSetUp } from "@/lib/data/setup";
import { AccessError } from "@/lib/data/access";
import { appDb, asAdmin } from "@/lib/db/client";
import { me } from "@/lib/data/queries";
import { loadOrg } from "@/lib/db/store";
import { desktopSync } from "@/lib/desktop-sync";
import { clientsFrom } from "@/lib/domain/lists";
import { seededDatabase } from "./db";

const signedIn = vi.hoisted(() => ({ memberId: "" }));
vi.mock("@/lib/auth", () => ({ currentSession: async () => signedIn }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`to ${to}`); },
  usePathname: () => "/setup/clients", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push() {}, refresh() {} }),
}));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const as = (name: string) => ({ memberId: id(name) });
const team = (name: string) => env.tables.teams.find((t) => t.name === name)!.id;
const [owner, approver, staff] = ["Paul Mwangi", "Patrick Mugisha", "Hana Tesfaye"];
const read = () => getSetup(as(owner), env.db);
const person = async (name: string) => (await read()).people.find((p) => p.name === name)!;
const text = <P,>(component: FunctionComponent<P>, props: P) => renderToStaticMarkup(createElement(component as FunctionComponent<object>, props as object)).replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const newClient = { billable: true, aliases: [], domains: [], emailDomains: [] };

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
  signedIn.memberId = id(owner);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("sends an owner to setup until they've opened it, and nobody else", async () => {
  expect((await getMe(as(owner), env.db)).settingUp).toBe(false);
  await env.pool.query("update orgs set setup = default");
  expect((await getMe(as(owner), env.db)).settingUp).toBe(true);
  const t = await asAdmin(env.db, id(owner), (tx) => loadOrg(tx, id(owner)));
  t.support = [{ ...t.members.find((m) => m.id === id(owner))!, id: "support", support: true }];
  expect(me(t, { memberId: "support" }).settingUp).toBe(false);
  const overview = () => OverviewPage({ searchParams: Promise.resolve({}) });
  await expect(overview()).rejects.toThrow("to /setup");
  await expect(SetupPage()).rejects.toThrow("to /how-it-works");
  await setAccess(as(owner), id("Mercy Atieno"), { firm: "everything", teams: {}, leave: true, approve: true, export: true, add: true }, env.db);
  expect((await getMe(as("Mercy Atieno"), env.db)).settingUp).toBe(false);
  await finishStep(as(owner), "welcome", env.db);
  await finishStep(as(owner), "welcome", env.db);
  expect((await read()).done).toEqual(["welcome"]);
  await expect(SetupPage()).rejects.toThrow("to /setup/firm");
  await expect(overview()).resolves.toBeTruthy();
  signedIn.memberId = id("Mercy Atieno");
  await expect(SetupPage()).rejects.toThrow("to /overview");
  signedIn.memberId = id(owner);
});

it("keeps setup to the owner", async () => {
  await expect(getSetup(as("Mercy Atieno"), env.db)).rejects.toThrow(AccessError);
  await expect(finishStep(as("Mercy Atieno"), "clients", env.db)).rejects.toThrow(AccessError);
});

it("gives a client without a project one, and the firm's own work a place, once", async () => {
  await env.pool.query("update clients set billable = true");
  const bare = await createClient(as(owner), { ...newClient, name: "Mara Coffee", code: "MCE" }, env.db);
  const before = await read();
  expect(before.hasOwnWork).toBe(false);
  expect(text(ClientsStep, { data: before })).toContain(`${before.firm}’s own work not billable`);

  await finishStep(as(owner), "clients", env.db);
  await finishStep(as(owner), "clients", env.db);

  const after = await read();
  expect(after.done).toEqual(["welcome", "clients"]);
  expect(after.clients.find((c) => c.id === bare)!.projects.map((p) => p.name)).toEqual(["Client work"]);
  const own = after.clients.filter((c) => c.own);
  expect(own).toMatchObject([{ name: `${after.firm}’s own work`, billable: false }]);
  const { rows } = await env.pool.query("select a.team_id from assignments a join projects p on p.id = a.project_id where p.client_id = $1", [own[0]!.id]);
  expect(rows.map((r) => r.team_id).sort()).toEqual(after.teams.map((t) => t.id).sort());

  // Billed to someone after all, so the firm needs a new one, and that is the one everybody goes on.
  await env.pool.query("update clients set billable = true where id = $1", [own[0]!.id]);
  await finishStep(as(owner), "clients", env.db);
  const next = (await read()).clients.filter((c) => c.own);
  expect(next).toHaveLength(1);
  const { rows: on } = await env.pool.query("select 1 from assignments a join projects p on p.id = a.project_id where p.client_id = $1", [next[0]!.id]);
  expect(on.length).toBeGreaterThanOrEqual(after.teams.length);
});

it("puts a client's teams on it, and never opens one without a team to anybody", async () => {
  const loaded = (name: string, code: string, extra = {}) => createClient(as(owner), { ...newClient, name, code, ...extra }, env.db);
  const [open, loose, taxOnly, hidden] = [await loaded("Oakmere Hotels", "OAK", { teamIds: [team("Advisory"), team("Accounting"), team("Tax")] }), await loaded("Lowfield Dairy", "LOW"), await loaded("Birchway Motors", "BIR", { teamIds: [team("Tax")] }), await loaded("Sorrel Insurance", "SOR", { private: true })];
  await finishStep(as(owner), "clients", env.db);
  const teamsOn = async (client: string) => (await env.pool.query("select a.team_id from assignments a join projects p on p.id = a.project_id where p.client_id = $1", [client])).rows.map((r) => r.team_id).sort();
  expect(await teamsOn(open)).toEqual([team("Advisory"), team("Accounting"), team("Tax")].sort());
  expect(await teamsOn(loose)).toEqual([]);
  expect(await teamsOn(taxOnly)).toEqual([team("Tax")]);
  expect(await teamsOn(hidden)).toEqual([]);

  const { rows: [adviser] } = await env.pool.query("select m.id, m.org_id from members m join team_members tm on tm.member_id = m.id where m.role = 'employee' and m.status = 'active' group by m.id having array_agg(tm.team_id) = array[$1::uuid] order by m.id limit 1", [team("Advisory")]);
  const mine = (clients: string[]) => clients.filter((c) => [open, loose, taxOnly, hidden].includes(c));
  expect(mine((await getMyWeek({ memberId: adviser.id }, undefined, env.db)).projects.map((x) => x.clientId))).toEqual([open]);
  expect(mine((await desktopSync({ orgId: adviser.org_id, memberId: adviser.id }) as { clients: { id: string }[] }).clients.map((x) => x.id))).toEqual([open]);

  const row = { name: "Birchway Motors", code: "BIR", billable: true, private: false, teamIds: [team("Accounting")], projects: [] };
  await addClients(as(owner), [row], env.db);
  expect(await teamsOn(taxOnly)).toEqual([team("Tax"), team("Accounting")].sort());
  await finishStep(as(owner), "clients", env.db);
  expect(await teamsOn(taxOnly)).toHaveLength(2);
});

it("makes codes that are free, and moves billing with the client's projects", async () => {
  const client = await createClient(as(owner), { ...newClient, name: "Tamsin Foods", code: "TAM" }, env.db);
  await addProject(as(owner), client, "Tax return 2026", env.db);
  await addProject(as(owner), client, "Tax return 2026", env.db);
  const codes = async () => (await env.pool.query("select code, billable from projects where client_id = $1 order by code", [client])).rows;
  expect(await codes()).toEqual([{ code: "TAM-TAX-RETURN-2026", billable: true }, { code: "TAM-TAX-RETURN-2026-2", billable: true }]);
  await setClientBillable(as(owner), client, false, env.db);
  expect((await codes()).map((p) => p.billable)).toEqual([false, false]);
  expect((await read()).clients.find((c) => c.id === client)!.billable).toBe(false);
});

it("adds a checked list all at once or not at all, and only what's missing the second time", async () => {
  const [tax, audit] = [team("Tax"), team("Accounting")];
  const row = { name: "Heron Holdings", code: "HER", billable: true, private: true, teamIds: [tax], projects: ["Sale advice"] };
  const heron = async () => (await read()).clients.find((c) => c.name === "Heron Holdings");
  await expect(addClients(as(staff), [row], env.db)).rejects.toThrow(AccessError);
  await expect(addClients(as(owner), [row, { ...row, name: "Pelham Dairy" }], env.db)).rejects.toThrow("Another client already uses HER.");
  expect(await heron()).toBeUndefined();

  await addClients(as(owner), [row], env.db);
  expect(await heron()).toMatchObject({ code: "HER", private: true, teamIds: [tax], projects: [{ name: "Sale advice" }] });
  await addClients(as(owner), [{ ...row, teamIds: [audit], projects: ["sale advice", "Tax return"] }], env.db);
  const now = (await heron())!;
  expect(now.teamIds.sort()).toEqual([tax, audit].sort());
  expect(now.projects.map((p) => p.name)).toEqual(["Sale advice", "Tax return"]);

  await setClientArchived(as(owner), now.id, true, env.db);
  expect((await read()).archived).toContainEqual({ name: "Heron Holdings", code: "HER", private: true, billable: true });
  await addClients(as(owner), [{ ...row, private: false }], env.db);
  expect(await heron()).toMatchObject({ id: now.id, private: true, teamIds: [tax] });
  await updateClient(as(owner), now.id, { private: false }, env.db);
  expect(await heron()).toMatchObject({ id: now.id, private: false, teamIds: [tax] });

  // Back on a list by name alone, a private client is still private, and nobody new is put on it.
  await updateClient(as(owner), now.id, { private: true }, env.db);
  await setClientArchived(as(owner), now.id, true, env.db);
  const people = async () => (await env.pool.query("select a.id from assignments a join projects p on p.id = a.project_id where p.client_id = $1", [now.id])).rows.length;
  const had = await people();
  const { rows: [again] } = clientsFrom([{ teamId: null, rows: [["Heron Holdings"]] }], await read());
  expect(again).toMatchObject({ code: "HER", private: true });
  await addClients(as(owner), [{ ...again!, projects: [] }], env.db);
  expect(await heron()).toMatchObject({ id: now.id, private: true });
  expect(await people()).toBe(had);

  await addClients(as("Diane Ingabire"), [{ ...row, name: "Quayside Clinic", code: "QUA", projects: [] }], env.db);
  expect((await read()).clients.find((c) => c.name === "Quayside Clinic")!.projects.map((p) => p.name)).toEqual(["Client work"]);
});

it("renders client summaries without sending every closed editor to the browser", async () => {
  const data = await read();
  const html = renderToStaticMarkup(createElement(ClientsStep, { data }));
  expect(html).toContain('class="sheet-name"');
  expect(html).not.toContain('class="sheet-fields"');
});

it("asks a firm with nothing listed to add its clients and people", async () => {
  const data = { ...(await read()), clients: [], people: [] };
  const clients = text(ClientsStep, { data });
  for (const words of ["Which clients does each team handle?", ...data.teams.map((t) => t.name), "Upload a document", "Excel or CSV", "Skip for now"]) expect(clients).toContain(words);
  expect(text(PeopleStep, { data })).toContain("Paste names and work emails. Nobody hears from Daylens yet.");
});

it("sets each role with the rights its line promises", async () => {
  await setPersonTeam(as(owner), id(staff), team("Tax"), env.db);
  await setPersonRole(as(owner), id(staff), "director", team("Tax"), env.db);
  expect(await person(staff)).toMatchObject({ role: "director", teamId: team("Tax"), leads: [team("Tax")] });
  expect((await getMe(as(staff), env.db)).can).toEqual({ leave: false, approve: true, export: false, add: false });
  await setPersonRole(as(owner), id(staff), "admin", team("Tax"), env.db);
  expect(await person(staff)).toMatchObject({ role: "admin", leads: [] });
  await setPersonRole(as(owner), id(staff), "staff", team("Tax"), env.db);
  expect(await person(staff)).toMatchObject({ role: "staff", teamId: team("Tax"), leads: [] });
  await expect(setPersonRole(as(owner), id(staff), "director", null, env.db)).rejects.toThrow(ValidationError);
});

it("keeps someone in every team they're in when their role changes", async () => {
  const [tax, audit] = [team("Tax"), team("Accounting")];
  await updateMember(as(owner), id(staff), { role: "employee", teamIds: [tax, audit] }, env.db);
  await setPersonRole(as(owner), id(staff), "approver", tax, env.db);
  await setPersonRole(as(owner), id(staff), "staff", tax, env.db);
  const { rows } = await env.pool.query("select team_id from team_members where member_id = $1", [id(staff)]);
  expect(rows.map((r) => r.team_id).sort()).toEqual([tax, audit].sort());
  await setPersonTeam(as(owner), id(staff), tax, env.db);
});

it("calls access it can't describe what it is, instead of naming a role", async () => {
  await setAccess(as(owner), id("Mercy Atieno"), { firm: "statistics", teams: {}, leave: false, approve: false, export: false, add: false }, env.db);
  expect((await person("Mercy Atieno")).role).toBe("custom");
  expect(text(PeopleStep, { data: await read() })).toContain("Set in Settings");
});

it("says whose hands someone's weeks go to when no approver is named", async () => {
  const { people } = await read();
  const director = { ...people[0]!, id: "d", name: "Clara Nshuti", leads: ["audit"] };
  expect(defaultApprover({ id: "p", teamId: "audit" }, [...people, director])).toBe("Clara Nshuti");
  expect(defaultApprover({ id: "d", teamId: "audit" }, [...people, director])).toBe("Nobody");
  const wholeFirm = { ...director, id: "w", name: "James Example", leads: [], approvesAll: true as const };
  expect(defaultApprover({ id: "p", teamId: "audit", managerId: "w" }, [...people, director, wholeFirm])).toBe("James Example");
  expect(defaultApprover({ id: "p", teamId: "tax", managerId: "d" }, [...people, director, wholeFirm])).toBe("James Example");
  expect(defaultApprover({ id: "p", teamId: "tax", managerId: "d" }, [...people, director])).toBe("Nobody");
  expect(people.find((p) => p.name === approver)!.role).toBe("approver");
});

it("shows the owner in their own team, counted and marked, with nothing to change or pick", async () => {
  const data = await read();
  const me = data.people.find((p) => p.name === owner)!;
  expect(me).toMatchObject({ you: true, role: "owner" });
  expect(data.people.filter((p) => p.you)).toHaveLength(1);
  const html = renderToStaticMarkup(createElement(PeopleStep, { data }));
  expect(text(PeopleStep, { data })).toContain(`Your ${data.people.length} people are here`);
  const row = html.slice(html.lastIndexOf('<div class="sheet-item"', html.indexOf(me.email)), html.indexOf("</div>", html.indexOf(me.email)));
  expect(row).toContain(">You</span>");
  expect(row).not.toMatch(/<details|<select|<button|Role/);
  expect(text(PeopleStep, { data: { ...data, people: [me] } })).toContain("Add your people");
  const folder = text(Ready, { data: { ...data, clients: [], seen: [], teams: data.teams.filter((t) => t.id === me.teamId) } });
  expect(folder).toContain("0 clients PM ");
});

it("marks one named firm as set up, and leaves a firm with hours to its owner until then", async () => {
  await env.pool.query("update orgs set setup = default");
  const { name } = env.tables.orgs[0]!;
  expect((await env.pool.query("select 1 from blocks limit 1")).rowCount).toBe(1);
  expect((await getMe(as(owner), env.db)).settingUp).toBe(true);
  await expect(markSetUp(env.db, "Someone Else", { apply: true })).rejects.toThrow(ValidationError);
  expect((await markSetUp(env.db, name)).length).toBeGreaterThan(0);
  expect((await getMe(as(owner), env.db)).settingUp).toBe(true);
  await markSetUp(env.db, name, { apply: true });
  expect((await getMe(as(owner), env.db)).settingUp).toBe(false);
  expect(await markSetUp(env.db, name)).toEqual([]);
});

it("adds someone as a director or admin only for an owner, and nobody when the role can't be given", async () => {
  vi.stubEnv("DAYLENS_DEV_SIGN_IN", "1");
  const person = { name: "Nadia Umuhire", email: `nadia@${env.tables.orgs[0]!.domains[0]}`, teamId: team("Accounting") };
  const members = async () => Number((await env.pool.query("select count(*) from members")).rows[0].count);
  const before = await members();
  await expect(addPerson(as(owner), { ...person, role: "director", teamId: null }, env.db)).rejects.toThrow(ValidationError);
  await expect(addPerson(as("Diane Ingabire"), { ...person, role: "admin" }, env.db)).rejects.toThrow(AccessError);
  expect(await members()).toBe(before);
  const added = await addPerson(as(owner), { ...person, role: "director" }, env.db);
  expect((await getSetup(as(owner), env.db)).people.find((p) => p.id === added)).toMatchObject({ role: "director", teamId: team("Accounting"), leads: [team("Accounting")] });
  vi.unstubAllEnvs();
});

it("saves the firm's names and teams together, and only what changed", async () => {
  await env.pool.query("update orgs set setup = default");
  const before = await read();
  const none = { renamed: {}, removed: [], added: [] };
  await expect(saveFirm(as("Diane Ingabire"), { name: "Calderwood & Finch", teams: none }, env.db)).rejects.toThrow(AccessError);
  await expect(saveFirm(as(owner), { name: "Calderwood & Finch", teams: { ...none, added: ["Payroll"], removed: [team("Tax")] } }, env.db)).rejects.toThrow(/^Tax still has \d+ people/);
  await expect(saveFirm(as(owner), { name: "Calderwood & Finch", teams: { ...none, added: ["accounting"] } }, env.db)).rejects.toThrow("Two teams are called accounting. Change one.");
  expect(await read()).toEqual(before);

  await saveFirm(as(owner), { name: "Calderwood & Finch", shortName: "Calderwood", teams: { ...none, renamed: { [team("Tax")]: "Tax and payroll" }, added: ["Deals"] } }, env.db);
  const after = await read();
  expect(after).toMatchObject({ name: "Calderwood & Finch", firm: "Calderwood", done: ["firm"] });
  expect(after.teams.find((x) => x.id === team("Tax"))).toMatchObject({ name: "Tax and payroll", people: before.teams.find((x) => x.name === "Tax")!.people });
  const deals = after.teams.find((x) => x.name === "Deals")!;
  expect(deals).toMatchObject({ people: 0, clients: 0 });
  const screen = text(FirmStep, { data: after });
  expect(screen).toContain("Let’s set up Calderwood");
  expect(screen).not.toMatch(/time zone|working days|hours|due/i);

  await saveFirm(as(owner), { teams: { ...none, removed: [deals.id] } }, env.db);
  expect((await read()).teams.map((x) => x.name)).not.toContain("Deals");
  const { rows } = await env.pool.query("select action from audit_log where action in ('org.renamed', 'team.created', 'team.renamed', 'team.removed') order by at");
  expect(rows.map((r) => r.action).sort()).toEqual(["org.renamed", "team.created", "team.removed", "team.renamed"]);
});

it("keeps a team with people in it, whatever asks the database to remove it", async () => {
  const remove = (who: string) => asAdmin(env.db, id(who), async (tx) => (await tx.execute(sql`delete from teams where id = ${team("Accounting")}`)).rowCount);
  expect(await remove(owner)).toBe(0);
  const { rows } = await env.pool.query<{ id: string }>("insert into teams (org_id, name) values ($1, 'Empty') returning id", [env.tables.orgs[0]!.id]);
  const drop = (who: string) => asAdmin(env.db, id(who), async (tx) => (await tx.execute(sql`delete from teams where id = ${rows[0]!.id}`)).rowCount);
  expect(await drop("Diane Ingabire")).toBe(0);
  expect(await drop(owner)).toBe(1);
});

it("keeps the only team on an open project, and lets it go once another is on it", async () => {
  const teams = (removed: string[], added: string[] = []) => saveFirm(as(owner), { teams: { renamed: {}, removed, added } }, env.db);
  await teams([], ["Valuations"]);
  const valuations = (await read()).teams.find((x) => x.name === "Valuations")!.id;
  const client = await createClient(as(owner), { ...newClient, name: "Stonecrop Mills", code: "STO" }, env.db);
  await addProject(as(owner), client, "Share valuation", env.db);
  await putOnClient(as(owner), client, { teamId: valuations }, env.db);
  expect((await read()).teams.find((x) => x.id === valuations)).toMatchObject({ people: 0, clients: 1 });
  await expect(teams([valuations])).rejects.toThrow("Valuations still has 1 client.");
  const raw = () => asAdmin(env.db, id(owner), async (tx) => (await tx.execute(sql`delete from teams where id = ${valuations}`)).rowCount);
  expect(await raw()).toBe(0);
  await putOnClient(as(owner), client, { teamId: team("Accounting") }, env.db);
  await teams([valuations]);
  expect((await read()).teams.map((x) => x.id)).not.toContain(valuations);
});

it("changes only what someone sees, and says who can see a person", async () => {
  const hana = id(staff);
  const [audit, tax] = [team("Accounting"), team("Tax")];
  await setAccess(as(owner), hana, { firm: null, teams: { [audit]: "everything" }, leave: true, approve: true, export: false, add: false }, env.db);
  await expect(setWhoSees(as("Diane Ingabire"), hana, { teams: { [tax]: "everything" } }, env.db)).rejects.toThrow(AccessError);
  await expect(setWhoSees(as(owner), hana, { teams: { [audit]: null } }, env.db)).rejects.toThrow("Pick at least one team.");
  await setWhoSees(as(owner), hana, { teams: { [tax]: "statistics" } }, env.db);
  expect((await getMe(as(staff), env.db)).can).toEqual({ leave: true, approve: true, export: false, add: false });
  const data = await read();
  const seer = data.seers.find((x) => x.id === hana)!;
  expect(seer).toMatchObject({ firm: null, teams: { [audit]: "everything", [tax]: "statistics" } });

  const someone = { id: "eric", name: "Eric Habimana", owner: false, teamIds: [audit], approverId: "grace" };
  const everyone = [someone, { id: "grace", name: "Grace Uwera", owner: false, teamIds: [], approverId: null }];
  expect(whoCanSee(someone, [seer], everyone)).toBe("You and Hana, as Eric works. Grace, once Eric sends the week.");
  expect(whoCanSee({ ...someone, teamIds: [tax] }, [seer], [])).toBe("You, as Eric works.");
  const screen = text(AccessStep, { data });
  for (const words of ["Who sees whom", staff, "Whole firm", "Who can see"]) expect(screen).toContain(words);
});

it("has nothing to check about who sees whom when only the owner sees anyone", async () => {
  await env.pool.query("update orgs set setup = default");
  await finishStep(as(owner), "people", env.db);
  expect((await read()).done).toEqual(["people"]);
  await env.pool.query("update orgs set setup = default");
  await env.pool.query("begin; delete from access_grants; update members set role = 'employee', can_leave = false, can_approve = false, can_export = false, can_add = false, approver_id = null where role in ('admin', 'approver'); commit");
  await finishStep(as(owner), "people", env.db);
  expect((await read()).done).toEqual(["people", "access"]);
});

it("thanks the owner with what the firm really has", async () => {
  await env.pool.query("update clients set archived_at = null");
  const data = await read();
  const screen = text(Ready, { data });
  const clients = data.clients.filter((c) => !c.own);
  expect(screen).toContain(`Thank you, ${data.you.split(" ")[0]}. ${data.firm} has ${clients.length} clients, ${clients.flatMap((c) => c.projects).length} projects and ${data.people.length} people.`);
  for (const t of data.teams) expect(screen).toContain(t.name);

  const first = data.teams[0]!;
  const loaded = clients.map((c, i) => ({ ...c, teamIds: i ? [] : [first.id], private: false }));
  const folders = text(Ready, { data: { ...data, clients: loaded } });
  for (const t of data.teams) expect(folders).toContain(`${t.name} ${t.id === first.id ? "1 client" : "0 clients"} `);
});
