import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { daySnapshot } from "../../app/main/attributeWork.ts";
import { publicSpans, SyncQueue } from "../../app/main/syncQueue.ts";
import { approveTimesheets, reopenTimesheet, getTimesheetReview, setClientArchived, updateClient, ValidationError } from "@/lib/data";
import { editDirectory } from "@/lib/data/directory";
import { getSetup, setPersonTeam } from "@/lib/data/setup";
import { getMyWeek, saveMyWeek } from "@/lib/data/my-week";
import { importSales } from "@/lib/data/odoo-sales";
import { connect as connectOdoo, saveOdoo, sendToOdoo } from "@/lib/data/odoo";
import * as schema from "@/lib/db/schema";
import { migrateDb } from "@/lib/db/ops";
import { appDb, connect } from "@/lib/db/client";
import { desktopSync } from "@/lib/desktop-sync";
import { countOnce } from "@/lib/domain/rollup";
import { freshDatabase, NOW, seededDatabase } from "./db";
import Database from "./sqlite";

// The app's matcher and queue against the dashboard's own sync and database, with an invented firm.
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = "2026-11-26";
const nine = Date.parse("2026-11-26T07:00:00Z");
const folder = mkdtempSync(path.join(tmpdir(), "daylens-held-"));
let env: Awaited<ReturnType<typeof seededDatabase>>;
let n = 0;

beforeAll(async () => {
  if (!realOdoo && !desktopWeek) env = await seededDatabase();
});
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  if (!realOdoo && !desktopWeek) vi.mocked(appDb).mockReturnValue(env.db);
});
afterAll(async () => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
  if (realOdoo || desktopWeek) return;
  await env.pool.end();
  await env.drop();
});

const q = (sql: string, values: unknown[]) => env.pool.query(sql, values);
const orgId = () => env.tables.orgs[0]!.id;
const owner = () => ({ memberId: env.tables.members.find((m) => m.role === "owner")!.id });

type Client = { id: string; name: string; projectId: string | null };
type Person = { memberId: string; orgId: string; teamId: string };

async function client(project?: string): Promise<Client> {
  const id = randomUUID();
  const name = "Quillfeather Mills " + ++n;
  await q("insert into clients (id, org_id, name, code, aliases, domains, billable) values ($1, $2, $3, $4, '{}', '{}', true)", [id, orgId(), name, "QF" + n]);
  const projectId = project ? randomUUID() : null;
  if (project) await q("insert into projects (id, org_id, client_id, name, code, billable, keywords) values ($1, $2, $3, $4, $5, true, '{}')", [projectId, orgId(), id, project, "QP" + n]);
  return { id, name, projectId };
}

async function person(): Promise<Person> {
  const memberId = randomUUID();
  const teamId = randomUUID();
  await q("insert into members (id, org_id, email, name, title, role, status) values ($1, $2, $3, 'Invented Person', 'Staff', 'employee', 'active')", [memberId, orgId(), memberId + "@example.com"]);
  await q("insert into teams (id, org_id, name) values ($1, $2, $3)", [teamId, orgId(), "Invented " + ++n]);
  await q("insert into team_members (org_id, team_id, member_id, is_admin_scope) values ($1, $2, $3, false)", [orgId(), teamId, memberId]);
  return { memberId, orgId: orgId(), teamId };
}

const onProject = (who: Person, c: Client) => q("insert into assignments (org_id, member_id, team_id, project_id) values ($1, null, $2, $3)", [orgId(), who.teamId, c.projectId]);
const onClient = (who: Person, c: Client) => q("insert into client_assignments (org_id, member_id, client_id) values ($1, $2, $3)", [orgId(), who.memberId, c.id]);
const offEverything = (who: Person) => q("delete from assignments where team_id = $1", [who.teamId]);

function computer(who: Person, file = path.join(folder, randomUUID() + ".db")) {
  const queue = new SyncQueue(file);
  let spans: { s: number; e: number; app_id: string; app_name: string; title: string; site: null; url: null }[] = [];
  const written = new Map<number, string>();
  async function sync() {
    const { clients, projects, timeZone } = (await desktopSync(who)) as never as { clients: never[]; projects: never[]; timeZone: string };
    const config = { clients, projects, timeZone };
    queue.setConfig(config);
    const snapshot = () => {
      const open = publicSpans(spans, queue.kept());
      const hours = [...new Set(spans.flatMap((x) => Array.from({ length: Math.ceil((x.e - nine) / HOUR) }, (_, i) => nine + i * HOUR)))]
        .map((start_ms) => ({ start_ms, end_ms: start_ms + HOUR, recorded_until_ms: null, gap: false, from_history: false, title: null, edited: written.has(start_ms), summary: written.get(start_ms) ?? null, facts: { apps: [] } }));
      return daySnapshot({ hours } as never, config, [], open);
    };
    queue.replaceDay(DAY, snapshot().filter((b) => b.clientId), () => ({ here: snapshot(), hushed: [] }));
    for (let blocks = queue.pending(); blocks.length; blocks = queue.pending()) {
      const reply = await desktopSync(who, { deviceId: queue.deviceId, platform: "windows", appVersion: "2.0.0-beta.4", blocks });
      queue.ack(blocks, "held" in reply ? reply.held : undefined);
    }
  }
  return {
    queue,
    sync,
    record: (from: number, to: number, title: string) => spans.push({ s: nine + from * MIN, e: nine + to * MIN, app_id: "app.excel", app_name: "Excel", title, site: null, url: null }),
    erase: () => { spans = []; },
    write: (hour: number, summary: string) => written.set(nine + hour * HOUR, summary),
    keep: (from: number, to: number) => queue.keep({ startMs: nine + from * MIN, endMs: nine + to * MIN }, true),
  };
}

/** The minutes the firm has for a client from one person, no minute counted twice. */
async function firm(who: Person, c: Client, project = false) {
  const { rows } = await q("select id, start, \"end\", client_id, project_id from blocks where member_id = $1 and not deleted", [who.memberId]);
  return countOnce(rows.map((r) => ({ ...r, start: +r.start, end: +r.end })))
    .filter((r) => (project ? r.project_id === c.projectId : r.client_id === c.id))
    .reduce((sum, r) => sum + (r.end - r.start) / MIN, 0);
}

/** Someone on a client through their team, with two hours of it at the firm. */
async function sentTwoHours() {
  const who = await person();
  const c = await client("Audit");
  await onProject(who, c);
  const pc = computer(who);
  pc.record(0, 120, c.name + " ledger.xlsx");
  await pc.sync();
  expect(await firm(who, c)).toBe(120);
  return { who, c, pc };
}

it("gives the app no everyday word to match, and still takes a project an earlier app sends", async () => {
  const who = await person();
  const [own, one, two] = [await client("Payroll"), await client("Internal"), await client("Audit 2026")];
  for (const c of [own, one, two]) await onProject(who, c);
  await q("update clients set code = 'AND' where id = $1", [own.id]);
  await q("update clients set name = 'Access', code = 'TAX', aliases = '{Group,The Group,Group (The),IT (UK),Booking.com,McDonald''s}' where id = $1", [one.id]);
  await q("update clients set name = 'Marlow & Sons Bakery', code = 'C200', aliases = '{Operations,Marlow Bakery}', email_domains = '{gmail.com,marlow.example}' where id = $1", [two.id]);
  await q("update projects set keywords = '{tax,audit}' where id = $1", [two.projectId]);
  await q("update orgs set setup = jsonb_set(setup, '{ownWork}', to_jsonb($2::text)) where id = $1", [orgId(), own.id]);
  try {
    const config = (await desktopSync(who)) as never;
    const matched = (title: string) => daySnapshot(
      { hours: [{ start_ms: nine, end_ms: nine + HOUR, recorded_until_ms: null, facts: { apps: [] } }] } as never, config, [],
      [{ s: nine, e: nine + 30 * MIN, app_id: "app.chrome", app_name: "Google Chrome", title, site: null, url: null }])[0]!.clientId;
    for (const title of ["Pride and Prejudice trailer", "Internal Affairs trailer", "Payroll song lyrics", "My tax return", "Family group chat", "Access your account",
      "Operations Room", "The group stage draw", "Family group: the cousins", "Is Brexit killing IT? UK jobs fall", "Booking.com: Hotels in Zanzibar", "McDonald's near me", "Mercedes C200 for sale", "Inbox - aline@gmail.com", "Audit 2026 questions", "Internal audit checklist", own.name + " handbook"]) {
      expect([title, matched(title)]).toEqual([title, null]);
    }
    for (const title of ["Marlow & Sons Bakery and VAT", "Marlow Bakery internal audit", "Inbox - ines@marlow.example"]) expect([title, matched(title)]).toEqual([title, two.id]);

    const block = { id: "1", revision: 1, startMs: nine, endMs: nine + HOUR, kind: "work", label: "Document", summary: null, app: "Excel", clientId: own.id, projectId: own.projectId, confidence: null, deleted: false };
    await desktopSync(who, { deviceId: randomUUID(), platform: "windows", appVersion: "2.0.0-beta.4", blocks: [block] });
    expect(await firm(who, own, true)).toBe(60);
  } finally {
    await q("update orgs set setup = setup - 'ownWork' where id = $1", [orgId()]);
  }
});

const losses: [string, (who: Person, c: Client) => Promise<unknown>][] = [
  ["the client is archived", (_, c) => q("update clients set archived_at = now() where id = $1", [c.id])],
  ["the client is made private", (_, c) => updateClient(owner(), c.id, { private: true }, env.db)],
  ["the assignment ends", (who) => q("update assignments set ends_at = $2 where team_id = $1", [who.teamId, DAY])],
  ["the team is taken off the client", (who) => offEverything(who)],
  ["the person moves to another team", (who) => q("delete from team_members where member_id = $1", [who.memberId])],
];

it.each(losses)("keeps the same hours at the firm when %s", async (_, lose) => {
  const { who, c, pc } = await sentTwoHours();
  await q("insert into timesheets (org_id, member_id, week_start, status, submitted_at, approved_by, approved_at) values ($1, $2, '2026-11-23', 'approved', now(), $2, now())", [orgId(), who.memberId]);
  pc.record(130, 140, c.name + " ledger.xlsx");
  await lose(who, c);
  expect(((await desktopSync(who)) as never as { clients: { id: string }[] }).clients.map((x) => x.id)).not.toContain(c.id);
  await pc.sync();
  await pc.sync();
  expect(await firm(who, c)).toBe(120);
});

it("counts nothing twice when the person is put back", async () => {
  const { who, c, pc } = await sentTwoHours();
  await offEverything(who);
  await pc.sync();
  await onProject(who, c);
  await pc.sync();
  expect(await firm(who, c)).toBe(120);
  const { rows } = await q("select sum(extract(epoch from \"end\" - start))::int / 60 as minutes from blocks where member_id = $1 and not deleted", [who.memberId]);
  expect(rows[0].minutes).toBe(120);
});

it("still takes back what is kept private or deleted after the client is lost", async () => {
  const { who, c, pc } = await sentTwoHours();
  await offEverything(who);
  await pc.sync();
  pc.keep(30, 40);
  await pc.sync();
  expect(await firm(who, c)).toBe(110);
  pc.keep(60, 120);
  await pc.sync();
  expect(await firm(who, c)).toBe(50);
  pc.erase();
  await pc.sync();
  expect(await firm(who, c)).toBe(0);
});

it("leaves time with its client when a second one comes to fit it", async () => {
  const who = await person();
  const [one, two] = [await client(), await client()];
  await onClient(who, one);
  const pc = computer(who);
  pc.record(0, 60, one.name + " " + two.name + " notes.xlsx");
  await pc.sync();
  await onClient(who, two);
  await pc.sync();
  expect([await firm(who, one), await firm(who, two)]).toEqual([60, 0]);
});

it("doesn't hand a lost client's time to another that shares a project name", async () => {
  const who = await person();
  const [one, two] = [await client("Audit"), await client("Audit")];
  await onProject(who, one);
  const pc = computer(who);
  pc.record(0, 60, one.name + " Audit.xlsx");
  await pc.sync();
  await onProject(who, two);
  await pc.sync();
  await q("delete from assignments where team_id = $1 and project_id = $2", [who.teamId, one.projectId]);
  await pc.sync();
  expect([await firm(who, one), await firm(who, two)]).toEqual([60, 0]);
});

it("keeps a project's hours when the project is archived and its client stays", async () => {
  const who = await person();
  const c = await client("Payroll");
  await onClient(who, c);
  await onProject(who, c);
  const pc = computer(who);
  pc.record(0, 60, c.name + " Payroll.xlsx");
  await pc.sync();
  expect(await firm(who, c, true)).toBe(60);
  await q("update projects set archived_at = now() where id = $1", [c.projectId]);
  await pc.sync();
  expect(await firm(who, c, true)).toBe(60);
});

it("moves an hour the person assigns by hand, once", async () => {
  const { who, c, pc } = await sentTwoHours();
  const other = await client();
  await onClient(who, other);
  await offEverything(who);
  await pc.sync();
  pc.write(0, "Client: " + other.name);
  await pc.sync();
  expect([await firm(who, c), await firm(who, other)]).toEqual([60, 60]);
});

/** A block as a beta 3 app sends it, from and to in minutes. */
function old3(from: number, to: number, revision: number, clientId: string | null, deleted = false) {
  return {
    id: String(nine + from * MIN), revision, startMs: nine + from * MIN, endMs: nine + to * MIN, kind: "work",
    label: deleted ? null : "Ledger", summary: null, app: deleted ? null : "Excel", clientId, projectId: null as string | null, confidence: null, attribution: null, deleted,
  };
}
const batchOf = (deviceId: string, ...blocks: unknown[]) => ({ deviceId, platform: "windows", appVersion: "2.0.0-beta.3", blocks });

/** A queue as beta 3 left it. Each row: from and to in minutes, its revision, and whether beta 3 had dropped it. */
function beta3Queue(deviceId: string, ...rows: [number, number, number, boolean?][]) {
  const file = path.join(folder, randomUUID() + ".db");
  const old = new Database(file);
  old.exec("CREATE TABLE device (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), id TEXT NOT NULL, config TEXT); CREATE TABLE blocks (id TEXT PRIMARY KEY, day TEXT NOT NULL, startMs INTEGER NOT NULL, endMs INTEGER NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, digest BLOB, pending TEXT)");
  old.prepare("INSERT INTO device (singleton, id) VALUES (1, ?)").run(deviceId);
  const add = old.prepare("INSERT INTO blocks VALUES (?, ?, ?, ?, 'work', ?, ?, NULL)");
  for (const [from, to, revision, dropped] of rows) add.run(String(nine + from * MIN), DAY, nine + from * MIN, nine + to * MIN, revision, dropped ? null : new Uint8Array([1]));
  old.close();
  return file;
}

/** As a beta 3 app, which sends everything and drops a block that merged into the one before. */
async function beta3() {
  const who = await person();
  const c = await client("Audit");
  await onProject(who, c);
  const deviceId = randomUUID();
  const block = (from: number, to: number, revision: number, clientId: string | null, deleted = false) => ({
    id: String(nine + from * MIN), revision, startMs: nine + from * MIN, endMs: nine + to * MIN, kind: "work",
    label: deleted ? null : "Ledger", summary: null, app: deleted ? null : "Excel", clientId, projectId: null, confidence: null, attribution: null, deleted,
  });
  const send = (...blocks: unknown[]) => desktopSync(who, { deviceId, platform: "windows", appVersion: "2.0.0-beta.3", blocks });
  await send(block(0, 30, 1, null), block(30, 60, 1, c.id));
  await offEverything(who);
  await send(block(30, 60, 2, null));
  await send(block(0, 60, 2, null), block(30, 60, 3, null, true));
  return { who, c, deviceId, block, send };
}

it("refuses a beta 3 app's drop of merged time", async () => {
  const { who, c } = await beta3();
  expect(await firm(who, c)).toBe(30);
});

it("still takes a beta 3 app's deletion after the client is lost", async () => {
  const who = await person();
  const c = await client("Audit");
  await onProject(who, c);
  const deviceId = randomUUID();
  await desktopSync(who, batchOf(deviceId, old3(30, 60, 1, c.id)));
  await offEverything(who);
  await desktopSync(who, batchOf(deviceId, old3(30, 60, 2, null, true)));
  expect(await firm(who, c)).toBe(0);
});

it("keeps time when a client is renamed, matched or set by hand", async () => {
  const { who, c, pc } = await sentTwoHours();
  pc.record(120, 180, "Plans.xlsx");
  pc.write(2, "Client: " + c.name);
  await pc.sync();
  expect(await firm(who, c)).toBe(180);
  await q("update clients set name = $2 where id = $1", [c.id, "Marigold" + ++n]);
  await pc.sync();
  expect(await firm(who, c)).toBe(180);
});

it("cuts an earlier row to what is still public when it refuses the new match", async () => {
  const who = await person();
  const c = await client("Payroll");
  await onClient(who, c);
  await onProject(who, c);
  const deviceId = randomUUID();
  await desktopSync(who, batchOf(deviceId, { ...old3(0, 60, 1, c.id), projectId: c.projectId }));
  await q("update projects set archived_at = now() where id = $1", [c.projectId]);
  const pc = computer(who, beta3Queue(deviceId, [0, 60, 1]));
  pc.record(0, 60, c.name + " Payroll.xlsx");
  pc.keep(30, 60);
  await pc.sync();
  expect([await firm(who, c, true), await firm(who, c)]).toEqual([30, 30]);
});

it("still lets an earlier project row be kept private after a new block covers it", async () => {
  const who = await person();
  const c = await client("Payroll");
  await onClient(who, c);
  await onProject(who, c);
  const deviceId = randomUUID();
  await desktopSync(who, batchOf(deviceId, { ...old3(30, 60, 1, c.id), projectId: c.projectId }));
  await q("update projects set archived_at = now() where id = $1", [c.projectId]);
  const pc = computer(who, beta3Queue(deviceId, [30, 60, 1]));
  pc.record(0, 60, c.name + " ledger.xlsx");
  await pc.sync();
  expect([await firm(who, c, true), await firm(who, c)]).toEqual([30, 60]);
  pc.keep(30, 60);
  await pc.sync();
  expect([await firm(who, c, true), await firm(who, c)]).toEqual([0, 30]);
});

it("lets the person take back merged time after updating from beta 3", async () => {
  const { who, c, deviceId } = await beta3();
  const file = path.join(folder, randomUUID() + ".db");
  const old = new Database(file);
  old.exec("CREATE TABLE device (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), id TEXT NOT NULL, config TEXT); CREATE TABLE blocks (id TEXT PRIMARY KEY, day TEXT NOT NULL, startMs INTEGER NOT NULL, endMs INTEGER NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, digest BLOB, pending TEXT)");
  old.prepare("INSERT INTO device (singleton, id) VALUES (1, ?)").run(deviceId);
  const add = old.prepare("INSERT INTO blocks VALUES (?, ?, ?, ?, 'work', ?, ?, NULL)");
  add.run(String(nine), DAY, nine, nine + 60 * MIN, 2, new Uint8Array([1]));
  add.run(String(nine + 30 * MIN), DAY, nine + 30 * MIN, nine + 60 * MIN, 3, null);
  old.close();
  const pc = computer(who, file);
  pc.record(0, 60, c.name + " ledger.xlsx");
  await pc.sync();
  expect(await firm(who, c)).toBe(30);
  expect(pc.queue.held({ startMs: nine, endMs: nine + 60 * MIN })).toEqual([{ startMs: nine + 30 * MIN, endMs: nine + 60 * MIN }]);
  pc.keep(30, 60);
  await pc.sync();
  expect(await firm(who, c)).toBe(0);
});

it("removes the merged portion too when beta 3 withdraws its last covering block", async () => {
  const { who, c, send, block } = await beta3();
  await send(block(0, 60, 3, null, true));
  expect(await firm(who, c)).toBe(0);
});

it("keeps the new half hour when an upgraded match grows beyond an archived client's time", async () => {
  const who = await person();
  const old = await client("Audit");
  const next = await client("Plans");
  await onProject(who, old);
  const deviceId = randomUUID();
  await desktopSync(who, batchOf(deviceId, { ...old3(0, 30, 1, old.id), summary: "Earlier summary" }));
  await offEverything(who);
  await onProject(who, next);
  const pc = computer(who, beta3Queue(deviceId, [0, 30, 1]));
  pc.record(0, 60, next.name + " Plans.xlsx");
  await pc.sync();
  await pc.sync();
  expect([await firm(who, old), await firm(who, next)]).toEqual([30, 30]);
  expect((await q("select summary from blocks where member_id = $1 and client_id = $2 and not deleted", [who.memberId, old.id])).rows).toEqual([{ summary: null }]);
});

it("withdraws both halves after beta 3 merged two lost clients and one became available again", async () => {
  const who = await person();
  const a = await client("Survey");
  const b = await client("Audit");
  await onProject(who, a);
  await onProject(who, b);
  const deviceId = randomUUID();
  await desktopSync(who, batchOf(deviceId, old3(0, 30, 1, a.id), old3(30, 60, 1, b.id)));
  await offEverything(who);
  await desktopSync(who, batchOf(deviceId, old3(0, 60, 2, null), old3(30, 60, 2, null, true)));
  expect([await firm(who, a), await firm(who, b)]).toEqual([30, 30]);
  await onProject(who, b);
  await desktopSync(who, batchOf(deviceId, old3(0, 60, 3, null, true)));
  expect([await firm(who, a), await firm(who, b)]).toEqual([0, 0]);
});

const realOdoo = process.env.GITHUB_ACTIONS === "true" && process.env.DAYLENS_TEST_REAL_ODOO === "1";

const desktopWeek = process.env.DAYLENS_TEST_DESKTOP_WEEK;

const fingerprint = (blocks: ReturnType<SyncQueue["pending"]>) => createHash("sha256").update(JSON.stringify(blocks)).digest("hex");

function fixtureWeek() {
  const projects = ["Survey", "Plan"].map((name, i) => ({
    id: `00000000-0000-4000-8000-00000000001${i}`, clientId: `00000000-0000-4000-8000-00000000002${i}`, name: "Fixture " + name, code: "FIX-" + name.toUpperCase(),
  }));
  const days = ["16", "17", "18", "19", "20"].map((day, i) => ({
    date: "2026-11-" + day, project: projects[i % 2]!, hours: i === 4 ? 7.75 : 8, description: "Review drawings " + (i + 1),
  }));
  return { days, projects };
}

it.skipIf(!desktopWeek)("records a desktop week and reopens the offline queue", async () => {
  expect(["windows", "macos"]).toContain(desktopWeek);
  expect(process.platform).toBe(desktopWeek === "windows" ? "win32" : "darwin");
  const { days, projects } = fixtureWeek();
  const file = path.join(folder, "offline.db");
  let queue = new SyncQueue(file);
  try {
    await recordWeek(queue, {
      timeZone: "UTC", projects: [],
      clients: projects.map((p, i) => ({ id: p.clientId, name: "Fixture client " + i, code: "", aliases: [], domains: [], emailDomains: [] })),
    }, days);
    const blocks = queue.pending(false);
    expect(blocks).toHaveLength(40);
    expect(blocks.reduce((sum, b) => sum + b.endMs - b.startMs, 0)).toBe(39.75 * HOUR);
    expect(JSON.stringify(blocks)).not.toContain("private appointment");
    queue.close();
    queue = new SyncQueue(file);
    expect(queue.pending()).toEqual(blocks);
    const output = process.env.GITHUB_OUTPUT;
    if (output) appendFileSync(output, `${desktopWeek}=${fingerprint(blocks)}\n`);
  } finally {
    queue.close();
  }
});

async function recordWeek(queue: SyncQueue, catalog: import("../../app/shared/desktopSync.ts").SyncConfig,
  days: { date: string; hours: number; project: { id: string; name: string; clientId: string } }[]) {
  const { rig } = await import("../../tests/storage/support.ts");
  const { app, focus, line, resetSeq } = await import("../../tests/support/lines.ts");
  const { DB_FILE } = await import("../../capture/store.ts");
  const { openReadOnly } = await import("../../retrieval/reader.ts");
  const { Reader } = await import("../../app/reader/queries.ts");
  const { ReaderSync } = await import("../../app/reader/sync.ts");
  const platform = desktopWeek === "windows" ? "windows" : "macos";
  resetSeq();
  const editor = app("app.editor", { name: "Editor" });
  const recording = rig(path.join(folder, "recording"), { holdDeletions: true });
  try {
    for (const { date, hours, project } of days) {
      const start = Date.parse(date + "T08:00:00Z");
      for (const [from, to] of [[0, 4], [5, 6], [7, hours + 3]] as const) {
        const begin = start + from * HOUR;
        const end = start + to * HOUR;
        recording.feed(line("session", { state: "unlocked", snapshot: false }, begin, { platform }));
        const title = `${catalog.clients.find((c) => c.id === project.clientId)!.name} ${project.name}` + (from === 5 ? " private appointment" : " drawings");
        for (let t = begin; t < end; t += 30_000) {
          recording.feed({ ...focus(editor, title, t, t === begin ? "title_changed" : "reconcile"), platform });
        }
        recording.feed(line("session", { state: "locked", snapshot: false }, end, { platform }));
      }
      queue.keep({ startMs: start + 5 * HOUR, endMs: start + 6 * HOUR }, true);
    }
    recording.store.flush();
    recording.storage.start();
    await recording.storage.derivationSettled();
    const file = path.join(recording.dir, DB_FILE);
    const now = recording.clock.t + 24 * HOUR;
    const db = openReadOnly(file);
    try {
      const reader = new Reader(db, () => now);
      const sync = new ReaderSync(reader, queue);
      queue.setConfig(catalog);
      await sync.batch({ type: "sync", config: null }, () => {});
      for (const { date, hours, project } of days) {
        const start = Date.parse(date + "T08:00:00Z");
        const spans = reader.spans(start, start + 12 * HOUR);
        expect(spans.some((s) => s.title?.includes("private appointment"))).toBe(true);
        expect(spans.reduce((n, s) => n + s.e - s.s, 0)).toBe((hours + 1) * HOUR);
        const blocks = queue.pending(false).filter((b) => b.startMs >= start && b.startMs < start + 12 * HOUR);
        expect(blocks).toHaveLength(8);
        expect(blocks.every((b) => b.projectId === null && b.clientId === project.clientId)).toBe(true);
        expect(blocks.every((b) => b.endMs <= start + 4 * HOUR || b.startMs >= start + 7 * HOUR)).toBe(true);
      }
    } finally {
      db.close();
    }
    return async (reopened: SyncQueue, config: typeof catalog) => {
      const db = openReadOnly(file);
      try {
        await new ReaderSync(new Reader(db, () => now), reopened).batch({ type: "sync", config }, () => {});
      } finally {
        db.close();
      }
    };
  } finally {
    recording.close();
  }
}

it.skipIf(!realOdoo)("records five days, submits edits and retries an approved week in real Odoo 18 without duplicates", async () => {
  const url = process.env.DAYLENS_TEST_ODOO_URL ?? "";
  const apiKey = process.env.DAYLENS_TEST_ODOO_KEY;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !apiKey) throw new Error("The real Odoo test requires the runner's loopback Odoo and an API key.");

  const { url: dbUrl, drop } = await freshDatabase();
  const { db, pool } = connect(dbUrl);
  vi.stubEnv("ODOO_KEY_SECRET", randomBytes(32).toString("base64"));
  try {
    await migrateDb(dbUrl);
    vi.mocked(appDb).mockReturnValue(db);
    const orgId = randomUUID(), ownerId = randomUUID(), staffId = randomUUID();
    const scope = { orgId, memberId: staffId };
    const teamId = randomUUID(), nextTeam = randomUUID();
    const owner = { memberId: ownerId };
    const manager = { memberId: randomUUID() };
    const staff = { name: "Fixture Staff", email: "staff@odoo-fixture.example" };
    const weekStart = "2026-11-16";
    const { days, projects } = fixtureWeek();
    await db.insert(schema.orgs).values({
      id: orgId, name: "Fixture Firm", shortName: "Fixture", domains: ["odoo-fixture.example"],
      policy: { timeZone: "UTC", coreStart: 9 * 60, coreEnd: 17 * 60, workingDays: [1, 2, 3, 4, 5], leaveTypes: [], deadlineDay: 5, deadlineTime: 17 * 60 },
      retention: { activityMonths: 12, timesheetYears: 7 },
    });
    await db.insert(schema.members).values([
      { id: ownerId, orgId: orgId, name: "Fixture Owner", email: "owner@odoo-fixture.example", title: "", role: "owner", status: "active" },
      { id: manager.memberId, orgId, name: "Fixture Manager", email: "manager@odoo-fixture.example", title: "", role: "approver", status: "active" },
      { id: staffId, orgId: orgId, ...staff, title: "", role: "employee", status: "active" },
    ]);
    await db.insert(schema.teams).values([{ id: teamId, orgId, name: "Survey team" }, { id: nextTeam, orgId, name: "Planning team" }]);
    await setPersonTeam(owner, staffId, teamId, db);
    await editDirectory(owner, { kind: "approver", memberId: staffId, approverId: manager.memberId }, db);
    const setup = await getSetup(owner, db);
    expect(setup.people.find((p) => p.id === staffId)).toMatchObject({ teamId, approverId: manager.memberId });
    await db.insert(schema.clients).values(projects.map((p, i) => ({
      id: p.clientId, orgId, name: "Fixture client " + i, code: "CLIENT" + i, aliases: [], domains: [], billable: true,
    })));
    await db.insert(schema.projects).values(projects.map((p) => ({ ...p, orgId, keywords: [], billable: true })));
    await db.insert(schema.assignments).values(projects.map((p) => ({ orgId, teamId, projectId: p.id })));
    const catalog = await desktopSync(scope);
    if (!("clients" in catalog)) throw new Error("Missing desktop catalog");
    const file = path.join(folder, randomUUID() + ".db");
    let queue = new SyncQueue(file);
    try {
      const refresh = await recordWeek(queue, catalog, days);
      const offline = queue.pending(false);
      expect(offline).toHaveLength(40);
      expect(fingerprint(offline)).toBe(process.env.DAYLENS_MAC_WEEK);
      expect(fingerprint(offline)).toBe(process.env.DAYLENS_WINDOWS_WEEK);
      expect(JSON.stringify(offline)).not.toContain("private appointment");
      queue.close();
      queue = new SyncQueue(file);
      const payload = { deviceId: queue.deviceId, platform: "windows", appVersion: "2.0.0-beta.4", blocks: queue.pending() };
      expect(payload.blocks).toEqual(offline);
      await desktopSync(scope, payload);
      queue.close();
      queue = new SyncQueue(file);
      expect(queue.pending()).toEqual(offline);
      await desktopSync(scope, payload);
      queue.ack(payload.blocks);
      expect(queue.pending()).toEqual([]);
      const draft = await getMyWeek(scope, weekStart, db);
      expect(draft.tracked.map((d) => d.seconds)).toEqual([...days.map((d) => d.hours * 3600), 0, 0]);
      expect(draft.lines.map((l) => [l.date, l.projectId, l.hours])).toEqual(days.map((d) => [d.date, d.project.id, d.hours]));
      const lines = draft.lines.map((l, i) => ({ ...l, hours: 8, description: days[i]!.description }));
      const saved = await saveMyWeek(scope, { weekStart, submit: false, version: draft.version, lines }, db);
      expect((await getMyWeek(scope, weekStart, db)).lines).toEqual(lines);
      const submitted = await saveMyWeek(scope, { weekStart, submit: true, version: saved.version, lines }, db);
      expect(submitted.status).toBe("submitted");
      await setClientArchived(owner, projects[0]!.clientId, true, db);
      expect((await getSetup(owner, db)).clients.map((c) => c.id)).toEqual([projects[1]!.clientId]);
      await setPersonTeam(owner, staffId, nextTeam, db);
      const updated = await desktopSync(scope);
      if (!("clients" in updated)) throw new Error("Missing refreshed catalog");
      expect(updated.clients).toHaveLength(0);
      await refresh(queue, updated);
      const changed = queue.pending();
      expect(changed).toHaveLength(40);
      expect(JSON.stringify(changed)).not.toContain("private appointment");
      const reply = await desktopSync(scope, { ...payload, blocks: changed });
      queue.ack(changed, "held" in reply ? reply.held : undefined);
      expect(queue.pending(false)).toEqual([]);
      const after = await getMyWeek(scope, weekStart, db);
      expect(after.lines).toEqual(lines);
      expect(after.tracked.map((d) => d.seconds)).toEqual(draft.tracked.map((d) => d.seconds));
    } finally {
      queue.close();
    }
    const { rows: [sheet] } = await pool.query<{ id: string; version: number }>("select id, version from timesheets where member_id = $1", [staffId]);

    const connection = { url, database: "daylens_fixture", login: "admin", apiKey };
    const { call } = await connectOdoo(connection);
    const employeeId = await call("hr.employee", "create", [{ name: staff.name, work_email: staff.email.toUpperCase() }]) as number;
    const remote = new Map<string, number>();
    for (const project of projects) {
      const projectId = await call("project.project", "create", [{ name: project.name, allow_timesheets: true }]) as number;
      const [{ account_id: [accountId] }] = await call("project.project", "read", [[projectId]], { fields: ["account_id"] }) as [{ account_id: [number, string] }];
      await call("account.analytic.account", "write", [[accountId], { code: project.code }]);
      remote.set(project.id, projectId);
      await call("project.task", "create", [{ name: "Review drawings", project_id: projectId }]);
    }

    const expected = days.map((d) => ({ date: d.date, name: d.description, unit_amount: 8, project_id: remote.get(d.project.id), employee_id: employeeId }));
    const read = () => call("account.analytic.line", "search_read", [[]], {
      fields: ["id", "date", "name", "unit_amount", "project_id", "employee_id"],
      order: "date, id",
    }) as Promise<{ id: number; date: string; name: string; unit_amount: number; project_id: [number, string]; employee_id: [number, string] }[]>;
    await saveOdoo(owner, connection, db);
    const initial = await read();
    expect(initial.some((x) => x.employee_id[0] === employeeId)).toBe(false);
    const send = () => sendToOdoo(owner, { weekStart }, db);
    expect(await send()).toEqual({ sent: [], skipped: [] });
    expect(await read()).toEqual(initial);
    const review = await getTimesheetReview(manager, sheet!.id, db);
    expect(review).toMatchObject({
      status: "submitted", member: { id: staffId, teams: ["Planning team"] },
      claimed: [8, 8, 8, 8, 8], trackedSeconds: days.map((day) => day.hours * 3600),
    });
    expect(review.rows).toMatchObject(projects.map((project) => ({
      projectId: project.id, project: { name: project.name, code: project.code, clientId: project.clientId },
      hours: days.map((day) => day.project.id === project.id ? 8 : 0),
    })));
    expect(JSON.stringify(review)).not.toContain("private appointment");
    await expect(approveTimesheets(manager, [{ id: review.id, version: review.version - 1 }], db)).rejects.toThrow(ValidationError);
    expect(await send()).toEqual({ sent: [], skipped: [] });
    expect(await read()).toEqual(initial);
    expect(await approveTimesheets(manager, [{ id: review.id, version: review.version }], db)).toBe(1);
    expect(await getTimesheetReview(manager, review.id, db)).toMatchObject({ status: "approved", approved: { by: "you" } });
    const duplicate = await call("hr.employee", "create", [{ name: "Fixture alternate", work_email: staff.email }]) as number;
    expect(await send()).toEqual({ sent: [], skipped: [{ name: staff.name, reason: `Multiple active employees in Odoo use ${staff.email}.` }] });
    expect(await read()).toEqual(initial);
    await call("hr.employee", "write", [[duplicate], { active: false }]);
    const other = await call("project.project", "create", [{ name: "Fixture alternate project", allow_timesheets: true }]) as number;
    const [{ account_id: [account] }] = await call("project.project", "read", [[other]], { fields: ["account_id"] }) as [{ account_id: [number, string] }];
    const code = days[1]!.project.code;
    await call("account.analytic.account", "write", [[account], { code }]);
    expect(await send()).toEqual({ sent: [], skipped: [{ name: staff.name, reason: `Multiple projects in Odoo use the code ${code}.` }] });
    expect(await read()).toEqual(initial);
    await call("account.analytic.account", "write", [[account], { code: "OTHER" }]);
    const result = { sent: [{ name: staff.name, lines: expected.length }], skipped: [] };
    // Lose only the HTTP reply, after the disposable server has committed the first import.
    const request = globalThis.fetch;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const response = await request(...args);
      const body = JSON.parse(String(args[1]?.body));
      if (body.params?.args?.[4] === "load") {
        const json = await response.json();
        if (!json.result?.ids?.length) throw new Error("The test import did not commit");
        throw new Error("Fixture lost the response");
      }
      return response;
    });
    try {
      await expect(send()).rejects.toThrow("Fixture lost the response");
    } finally {
      vi.unstubAllGlobals();
    }
    const committed = (await read()).filter((x) => x.employee_id[0] === employeeId);
    expect(committed).toHaveLength(1);
    expect(await send()).toEqual(result);
    const first = await read();
    expect(first.filter((x) => x.employee_id[0] !== employeeId)).toEqual(initial);
    expect(first).toContainEqual(committed[0]);
    expect(first.filter((x) => x.employee_id[0] === employeeId).map(({ date, name, unit_amount, project_id, employee_id }) => ({
      date, name, unit_amount, project_id: project_id[0], employee_id: employee_id[0],
    }))).toEqual(expected);
    expect(await send()).toEqual(result);
    expect(await read()).toEqual(first);

    const partner = await call("res.partner", "create", [{ name: "Fixture Customer" }]);
    const product = await call("product.product", "create", [{
      name: "Fixture service", type: "service", service_tracking: "task_in_project", list_price: 0,
    }]);
    const order = await call("sale.order", "create", [{
      partner_id: partner, order_line: [[0, 0, { product_id: product, product_uom_qty: 1 }]],
    }]);
    expect((await importSales(owner, db)).projects).toBe(0);
    await call("sale.order", "action_confirm", [[order]]);
    expect(await importSales(owner, db)).toMatchObject({ projects: 1, tasks: 1 });
    expect(await importSales(owner, db)).toMatchObject({ projects: 0, tasks: 0 });
    const { rows: [link] } = await pool.query("select p.id, p.odoo_id as project, k.odoo_id as task, k.id as local, k.name from projects p join project_tasks k on p.id = k.project_id where p.org_id = $1 and p.odoo_id is not null", [orgId]);
    const current = async () => (await pool.query("select id, version from timesheets where id = $1", [sheet!.id])).rows[0];
    await reopenTimesheet(owner, await current(), "Move the first day to the sale", db);
    await pool.query("update timesheet_lines set project_id = $1, task_id = $2, task_name = $3 where timesheet_id = $4 and date = $5",
      [link.id, link.local, link.name, sheet!.id, weekStart]);
    await approveTimesheets(owner, [await current()], db);
    expect(await send()).toEqual(result);
    expect(await send()).toEqual(result);
    const routed = await call("account.analytic.line", "search_read", [[["employee_id", "=", employeeId], ["date", "=", weekStart]]],
      { fields: ["project_id", "task_id", "unit_amount"] });
    expect(routed).toEqual([expect.objectContaining({
      project_id: [link.project, expect.any(String)], task_id: [link.task, expect.any(String)], unit_amount: 8,
    })]);
  } finally {
    vi.unstubAllEnvs();
    try {
      await pool.end();
    } finally {
      await drop();
    }
  }
}, 180_000);

it("confirms an empty receipt when an interrupted upload never reached the firm", async () => {
  const who = await person();
  const retry = batchOf(randomUUID(), { ...old3(0, 60, 2, null), label: null });
  expect(await desktopSync(who, retry)).toEqual({ ok: true, held: [] });
  expect(await desktopSync(who, retry)).toEqual({ ok: true, held: [] });
});

it("does not confirm an empty receipt for an older revision of live time", async () => {
  const who = await person();
  const c = await client("Audit");
  await onProject(who, c);
  const id = randomUUID();
  await desktopSync(who, batchOf(id, old3(0, 60, 3, c.id)));
  const reply = await desktopSync(who, batchOf(id, { ...old3(0, 60, 2, null), label: null }));
  expect(reply).toEqual({ ok: true });
  expect(await firm(who, c)).toBe(60);
});

it("takes back the private end of an hour even when the remaining minutes expired", async () => {
  const who = await person();
  const c = await client("Audit");
  await onProject(who, c);
  const device = randomUUID();
  const cutoff = Date.parse("2025-10-26T22:00:00Z");
  const row = { ...old3(0, 60, 1, c.id), startMs: cutoff - 30 * MIN, endMs: cutoff + 30 * MIN };
  await desktopSync(who, batchOf(device, row));
  expect(await firm(who, c)).toBe(60);
  await desktopSync(who, batchOf(device, { ...row, revision: 2, endMs: cutoff, clientId: null, label: null }));
  expect(await firm(who, c)).toBe(0);
});
