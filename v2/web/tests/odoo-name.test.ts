import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { saveProject } from "@/app/(admin)/clients/actions";
import { addClients, getCatalog, updateProject } from "@/lib/data";
import { getMyWeek } from "@/lib/data/my-week";
import { getSetup } from "@/lib/data/setup";
import { sendClients } from "@/lib/data/waiting";
import { appDb } from "@/lib/db/client";
import { desktopSync } from "@/lib/desktop-sync";
import { readFirmPage } from "@/lib/desktop-firm";
import { clientsFrom, findsClient, projectsCalled } from "@/lib/domain/lists";
import { addDays, localDate, mondayOf } from "@/lib/domain/time";
import { answer } from "@/lib/mcp";
import { NOW, seededDatabase } from "./db";

vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => owner() }));

const ODOO = "S00119 - BSS  Projects";
const CLEAR = "Accounting and Bookkeeping";
let env: Awaited<ReturnType<typeof seededDatabase>>;
const as = (name: string) => { const m = env.tables.members.find((x) => x.name === name)!; return { memberId: m.id, orgId: m.orgId }; };
const owner = () => as("Paul Mwangi");
const project = () => env.tables.projects.find((p) => p.code === "LKB-ACC-26")!;
const client = () => env.tables.clients.find((c) => c.id === project().clientId)!;
const week = mondayOf(localDate(NOW, "Africa/Kigali"));
const catalog = async () => (await getCatalog(owner(), { from: week, to: addDays(week, 6) }, env.db)).clients;

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
  await updateProject(owner(), project().id, { name: CLEAR, odooName: ODOO }, env.db);
});
afterAll(async () => { await env.pool.end(); await env.drop(); });

it("finds a project by its name, its name in Odoo or part of either, on both lists of clients", async () => {
  const lists = [await catalog(), (await getSetup(owner(), env.db)).clients];
  for (const list of lists) {
    const found = (q: string) => list.filter((c) => findsClient(q.toLowerCase(), c)).map((c) => c.name);
    for (const q of ["S00119", "s00119 - bss", "bss  proj", "BSS Projects", "bookkeeping"]) expect(found(q), q).toEqual([client().name]);
    expect(found("S00120")).toEqual([]);
  }
});

it("keeps Odoo's name as Odoo has it, however often the project is renamed", async () => {
  expect(await saveProject(project().id, { name: "Books", odooName: "Changed" } as never)).toMatchObject({ ok: true });
  const now = async () => (await catalog()).flatMap((c) => c.projects).find((p) => p.id === project().id)!;
  expect(await now()).toMatchObject({ name: "Books", odooName: ODOO });
  await updateProject(owner(), project().id, { name: CLEAR }, env.db);
  expect(await now()).toMatchObject({ name: CLEAR, odooName: ODOO });
});

it("gives it to My week to search, and never to what the app matches", async () => {
  const me = as("Grace Mukamana");
  const named = (await getMyWeek(me, undefined, env.db)).projects;
  expect(named.find((p) => p.id === project().id)).toMatchObject({ name: CLEAR, otherName: ODOO });
  expect(named.filter((p) => p.id !== project().id).some((p) => "otherName" in p)).toBe(false);
  expect(JSON.stringify(await readFirmPage(me, "my-week", new URLSearchParams()))).toContain(ODOO);
  for (const name of ["Grace Mukamana", "Paul Mwangi"]) expect(JSON.stringify(await desktopSync(as(name)))).not.toMatch(/S00119|BSS|odooName|otherName|Bookkeeping/);
});

it("tells Claude both names, at every level that sees the project", async () => {
  const ask = async (name: string, tool: string, args: object) => {
    const { body } = await answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }, new Headers({ "mcp-protocol-version": "2025-11-25" }), { ...as(name), work: true }, "https://work.example", env.db);
    return JSON.stringify((body as { result: { structuredContent: object } }).result.structuredContent);
  };
  const span = { from: addDays(week, -28), to: addDays(week, 6) };
  const both = `"project":"${CLEAR}","odoo_name":"${ODOO}"`;
  expect(await ask("Grace Mukamana", "my_time", span)).toContain(both);
  expect(await ask("Paul Mwangi", "client_time", span)).toContain(both);
  expect(await ask("Paul Mwangi", "people_time", { ...span, client: client().name })).toContain(both);
  const sheet = env.tables.timesheets.find((t) => ["submitted", "approved"].includes(t.status) && env.tables.timesheetLines.some((l) => l.timesheetId === t.id && l.projectId === project().id)
    && env.tables.members.find((m) => m.id === t.memberId)?.approverId === as("Patrick Mugisha").memberId)!;
  const person = env.tables.members.find((m) => m.id === sheet.memberId)!.name;
  expect(await ask("Patrick Mugisha", "read_week", { person, week: sheet.weekStart })).toContain(both);
});

it("knows a project by Odoo's name, so a list that still uses it adds nothing twice", async () => {
  const count = async () => (await env.pool.query("select count(*)::int as n from projects where client_id = $1", [client().id])).rows[0].n as number;
  const before = await count();
  await addClients(owner(), [{ name: client().name, code: client().code, billable: true, private: false, teamIds: [], projects: [ODOO] }], env.db);
  expect(await count()).toBe(before);
  const data = await getSetup(owner(), env.db);
  const typed = clientsFrom([{ teamId: null, rows: [[client().name, ODOO]] }] as never, { ...data, teams: data.teams });
  expect(typed.rows).toEqual([]);
  expect(await sendClients(owner(), [{ name: client().name, project: ODOO }], env.db)).toMatchObject({ waiting: 0, alreadyInDaylens: [client().name] });
});

it("means the project called that here before one Odoo calls that", () => {
  const [audit, statutory] = [{ name: "Audit" }, { name: "Statutory audit", odooName: "Audit" }];
  expect(projectsCalled([statutory, audit], "audit")).toEqual([audit]);
  expect(projectsCalled([statutory], "audit")).toEqual([statutory]);
  expect(projectsCalled([statutory, audit], "Tax")).toEqual([]);
});
