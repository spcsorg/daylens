import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { addClients, assign, createClient, createProject, finishStep, getCatalog, putOnClient, setAccess, setClientArchived, takeOffClient, updateClient, updateProject, ValidationError } from "@/lib/data";
import { getMyWeek, saveMyWeek } from "@/lib/data/my-week";
import { approveWaiting, getWaiting, sendClients } from "@/lib/data/waiting";
import { appDb } from "@/lib/db/client";
import { getFirm, readFirmPage } from "@/lib/desktop-firm";
import { desktopSync } from "@/lib/desktop-sync";
import { seededDatabase } from "./db";

vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const as = (name: string) => ({ memberId: env.tables.members.find((m) => m.name === name)!.id });
const team = (name: string) => env.tables.teams.find((t) => t.name === name)!.id;
const [owner, director] = ["Paul Mwangi", "Hana Tesfaye"];
const none = { firm: null, teams: {}, leave: false, approve: false, export: false, add: false };
const blank = { billable: true, aliases: [], domains: [], emailDomains: [] };
const row = { billable: true, private: false, teamIds: [] as string[], projects: [] as string[] };
/** Staff whose only team is Advisory. */
let adviser: { memberId: string; orgId: string };

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
  await setAccess(as(owner), as(director).memberId, { ...none, teams: { [team("Advisory")]: "everything" } }, env.db);
  const { rows: [m] } = await env.pool.query("select m.id, m.org_id from members m join team_members tm on tm.member_id = m.id where m.role = 'employee' and m.status = 'active' group by m.id having array_agg(tm.team_id) = array[$1::uuid] order by m.id limit 1", [team("Advisory")]);
  adviser = { memberId: m.id, orgId: m.org_id };
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

const idOf = async (name: string): Promise<string> => (await env.pool.query("select id from clients where name = $1", [name])).rows[0].id;
const projectOf = async (client: string): Promise<string> => (await env.pool.query("select id from projects where client_id = $1 order by id limit 1", [client])).rows[0].id;

/** Everywhere the server hands someone a client: their computer, My week, the app's My week page, what the app and its Chat may use, and a director's Clients page. */
async function whereSeen(name: string) {
  const client = await idOf(name);
  const me = { memberId: adviser.memberId };
  const given = {
    computer: await desktopSync(adviser),
    "My week": await getMyWeek(me, undefined, env.db),
    "the app's My week": await readFirmPage(me, "my-week", new URLSearchParams()),
    "the employee's app and Chat": await getFirm(me),
    "the director's app and Chat": await getFirm(as(director)),
    "a director": await getCatalog(as(director), { from: "2026-11-16", to: "2026-11-22" }, env.db),
  };
  return Object.entries(given).flatMap(([where, data]) => (JSON.stringify(data).includes(client) ? [where] : []));
}
const EVERYWHERE = ["computer", "My week", "the app's My week", "the director's app and Chat", "a director"];
const makePrivate = (client: string) => updateClient(as(owner), client, { private: true }, env.db);

async function fromClaude(clients: object[]) {
  await sendClients(as(owner), clients, env.db);
  await approveWaiting(as(owner), await getWaiting(as(owner), env.db), env.db);
}

const WAYS: [string, string, (name: string, code: string) => Promise<unknown>][] = [
  ["the Clients page", "PA", async (name, code) => {
    const clientId = await createClient(as(owner), { ...blank, name, code }, env.db);
    await createProject(as(owner), { clientId, name: "Advice", code: `${code}-1`, billable: true, keywords: [] }, env.db);
    await putOnClient(as(owner), clientId, { teamId: team("Advisory") }, env.db);
  }],
  ["a checked list, for one team", "PB", (name, code) => addClients(as(owner), [{ ...row, name, code, teamIds: [team("Advisory")] }], env.db)],
  ["a checked list, for two teams", "PC", (name, code) => addClients(as(owner), [{ ...row, name, code, teamIds: [team("Advisory"), team("Tax")] }], env.db)],
  ["setup's Continue", "PD", async (name, code) => {
    await createClient(as(owner), { ...blank, name, code, teamIds: [team("Advisory")] }, env.db);
    await finishStep(as(owner), "clients", env.db);
  }],
  ["Claude's list, for one team", "PE", (name) => fromClaude([{ name, team: "Advisory" }])],
];

it.each(WAYS)("takes teams off a client added through %s once it's private, and only a choice puts someone back", async (_, code, add) => {
  const name = `Sorrel ${code}`;
  await add(name, code);
  expect(await whereSeen(name)).toEqual(EVERYWHERE);

  const client = await idOf(name);
  await makePrivate(client);
  expect(await whereSeen(name)).toEqual([]);
  const { weekStart, version } = await getMyWeek({ memberId: adviser.memberId }, undefined, env.db);
  const line = { date: weekStart, projectId: await projectOf(client), hours: 1, description: "Called about the sale" };
  await expect(saveMyWeek({ memberId: adviser.memberId }, { weekStart, version, submit: false, lines: [line] }, env.db)).rejects.toThrow(ValidationError);

  await updateClient(as(owner), client, { name, private: true, teamIds: [team("Advisory")] }, env.db);
  await finishStep(as(owner), "clients", env.db);
  await addClients(as(owner), [{ ...row, name, code, teamIds: [team("Advisory"), team("Tax")], projects: ["Second list"] }], env.db);
  await fromClaude([{ name, project: "Third list", team: "Advisory" }, { name, project: "Fourth list" }]);
  expect(await whereSeen(name)).toEqual([]);

  await putOnClient(as(owner), client, { teamId: team("Advisory") }, env.db);
  await finishStep(as(owner), "clients", env.db);
  await updateClient(as(owner), client, { name, private: true }, env.db);
  expect(await whereSeen(name)).toEqual(EVERYWHERE);
  await takeOffClient(as(owner), client, { teamId: team("Advisory") }, env.db);
  expect(await whereSeen(name)).toEqual([]);
  await putOnClient(as(owner), client, { memberId: adviser.memberId }, env.db);
  expect(await whereSeen(name)).toEqual(EVERYWHERE);
});

it.each<[string, string, (name: string, code: string) => Promise<unknown>]>([
  ["a checked list", "NA", (name, code) => addClients(as(owner), [{ ...row, name, code }], env.db)],
  ["setup's Continue", "NB", async (name, code) => {
    await createClient(as(owner), { ...blank, name, code }, env.db);
    await finishStep(as(owner), "clients", env.db);
  }],
  ["Claude's list", "NC", (name) => fromClaude([{ name }])],
])("opens a client added through %s without a team to nobody", async (_, code, add) => {
  const name = `Tansy ${code}`;
  await add(name, code);
  // A director sees every client's name that isn't private, on a team or not.
  expect((await whereSeen(name)).filter((where) => !where.includes("director"))).toEqual([]);
  await finishStep(as(owner), "clients", env.db);
  expect((await env.pool.query("select 1 from assignments a join projects p on p.id = a.project_id where p.client_id = $1", [await idOf(name)])).rowCount).toBe(0);
});

it("opens a client that comes back billed without a team to nobody", async () => {
  const entry = { ...row, name: "Lowfield Dairy", code: "LFD", billable: false, teamIds: [team("Tax")] };
  await addClients(as(owner), [entry], env.db);
  const client = await idOf(entry.name);
  await updateClient(as(owner), client, { teamIds: [] }, env.db);
  await setClientArchived(as(owner), client, true, env.db);
  await addClients(as(owner), [{ ...entry, billable: true, teamIds: [], projects: ["2027 audit"] }], env.db);
  const on = await env.pool.query("select 1 from assignments a join projects p on p.id = a.project_id where p.client_id = $1 and p.name = '2027 audit'", [client]);
  expect(on.rowCount).toBe(0);
});

it("takes only the firm's own work for everyone's, not another client that isn't billed", async () => {
  await finishStep(as(owner), "clients", env.db);
  await addClients(as(owner), [{ ...row, name: "Juniper Trust", code: "JUN", billable: false }], env.db);
  await finishStep(as(owner), "clients", env.db);
  const on = async (client: string) => (await env.pool.query("select 1 from assignments a join projects p on p.id = a.project_id where p.client_id = $1 and a.team_id is not null", [client])).rowCount;
  expect(await on(await idOf("Juniper Trust"))).toBe(0);
  const { rows: [org] } = await env.pool.query("select setup->>'ownWork' as own from orgs where id = $1", [adviser.orgId]);
  expect(await on(org.own)).toBeGreaterThan(1);
});

it("keeps a client private when a stale checked list restores it and adds a project", async () => {
  const entry = { ...row, name: "Willow Grove", code: "WLG", teamIds: [team("Advisory")] };
  await addClients(as(owner), [entry], env.db);
  const client = await idOf(entry.name);
  expect(await whereSeen(entry.name)).toEqual(EVERYWHERE);
  const draft = { ...entry, projects: ["New lease"] };
  await makePrivate(client);
  await setClientArchived(as(owner), client, true, env.db);
  await addClients(as(owner), [draft], env.db);
  const restored = await env.pool.query("select c.private from clients c join projects p on p.client_id = c.id where c.id = $1 and c.archived_at is null and p.name = $2", [client, draft.projects[0]]);
  expect(restored.rows).toEqual([{ private: true }]);
  expect(await whereSeen(entry.name)).toEqual([]);
  await finishStep(as(owner), "clients", env.db);
  expect(await whereSeen(entry.name)).toEqual([]);
});

it("puts nobody on a client that was private before its teams", async () => {
  const listed = { ...row, private: true, teamIds: [team("Advisory")] };
  await addClients(as(owner), [{ ...listed, name: "Tern Freight", code: "TER" }], env.db);
  await createClient(as(owner), { ...blank, name: "Umber Clinic", code: "UMB", private: true, teamIds: [team("Advisory")] }, env.db);
  await finishStep(as(owner), "clients", env.db);
  expect(await whereSeen("Tern Freight")).toEqual([]);
  expect(await whereSeen("Umber Clinic")).toEqual([]);
});

it("makes a client private in the same save as its teams, and from a list that says so", async () => {
  await addClients(as(owner), [{ ...row, name: "Vale Optics", code: "VAL" }, { ...row, name: "Wick Dairy", code: "WIC" }], env.db);
  await updateClient(as(owner), await idOf("Vale Optics"), { private: true, teamIds: [team("Advisory")] }, env.db);
  await addClients(as(owner), [{ ...row, name: "Wick Dairy", code: "WIC", private: true, teamIds: [team("Advisory")] }], env.db);
  expect(await whereSeen("Vale Optics")).toEqual([]);
  expect(await whereSeen("Wick Dairy")).toEqual([]);
  expect((await env.pool.query("select private from clients where name = 'Wick Dairy'")).rows).toEqual([{ private: true }]);
});

it("leaves a project's teams behind when it moves to a private client", async () => {
  await addClients(as(owner), [{ ...row, name: "Xylo Print", code: "XYL" }, { ...row, name: "Quill Trust", code: "QUI", private: true }], env.db);
  const clientId = await idOf("Quill Trust");
  await updateProject(as(owner), await projectOf(await idOf("Xylo Print")), { clientId }, env.db);
  expect(await whereSeen("Quill Trust")).toEqual([]);
});

it("keeps someone who was added by name, and logs each team it takes off", async () => {
  await addClients(as(owner), [{ ...row, name: "Yarrow Farm", code: "YAR", teamIds: [team("Tax")] }], env.db);
  const client = await idOf("Yarrow Farm");
  const projectId = await projectOf(client);
  await assign(as(owner), { projectId, memberId: adviser.memberId }, env.db);
  await makePrivate(client);
  expect(await whereSeen("Yarrow Farm")).toEqual(EVERYWHERE);
  const { rows } = await env.pool.query("select target from audit_log where action = 'assignment.removed' and target like $1", [`project:${projectId}/%`]);
  expect(rows).toEqual([{ target: `project:${projectId}/team:${team("Tax")}` }]);
});

it("doesn't let an admin of some teams make a client private while another team stays on it", async () => {
  const lead = "Mercy Atieno";
  await setAccess(as(owner), as(lead).memberId, { ...none, teams: { [team("Accounting")]: "everything" }, add: true }, env.db);
  await addClients(as(owner), [{ ...row, name: "Zinnia Tiles", code: "ZIN", teamIds: [team("Accounting"), team("Tax")] }], env.db);
  const client = await idOf("Zinnia Tiles");
  await expect(updateClient(as(lead), client, { private: true }, env.db)).rejects.toThrow("Ask an owner");
  const { rows } = await env.pool.query("select c.private, count(a.id)::int as teams from clients c join projects p on p.client_id = c.id join assignments a on a.project_id = p.id where c.id = $1 group by c.private", [client]);
  expect(rows).toEqual([{ private: false, teams: 2 }]);
});

it("saves one change to who's on a client at a time, so two at once can't leave a team on a private one", async () => {
  await addClients(as(owner), [{ ...row, name: "Alder Wharf", code: "ALD" }], env.db);
  const client = await idOf("Alder Wharf");
  const projectId = await projectOf(client);
  const hold = await env.pool.connect();
  try {
    await hold.query("begin");
    await hold.query("select pg_advisory_xact_lock(hashtextextended($1::text || ':clients', 0))", [adviser.orgId]);
    const writes = Promise.all([
      finishStep(as(owner), "clients", env.db),
      updateProject(as(owner), projectId, { name: "Lease advice" }, env.db),
      assign(as(owner), { projectId, memberId: adviser.memberId }, env.db),
      makePrivate(client),
    ]);
    await vi.waitFor(async () => {
      const { rows } = await hold.query("select count(*)::int as waiting from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())");
      expect(rows).toEqual([{ waiting: 4 }]);
    }, 5_000);
    await hold.query("commit");
    await writes;
  } finally {
    hold.release();
  }
  const { rows } = await env.pool.query("select count(*)::int as teams from assignments where project_id = $1 and team_id is not null", [projectId]);
  expect(rows).toEqual([{ teams: 0 }]);
});
