import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { approveTimesheets, reopenTimesheet, ValidationError } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { connect as connectOdoo, getOdoo, saveOdoo, sendToOdoo } from "@/lib/data/odoo";
import { asAdmin, connect } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { migrateDb } from "@/lib/db/ops";
import { openKey } from "@/lib/odoo-key";
import { freshDatabase, seededDatabase } from "./db";
import { mockOdoo } from "./odoo-mock";

const realOdoo = process.env.GITHUB_ACTIONS === "true" && process.env.DAYLENS_TEST_REAL_ODOO === "1";

it.skipIf(!realOdoo)("sends an approved week twice to real Odoo 18 with exactly one copy of each line", async () => {
  const url = process.env.DAYLENS_TEST_ODOO_URL ?? "";
  const apiKey = process.env.DAYLENS_TEST_ODOO_KEY;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !apiKey) throw new Error("The real Odoo test requires the runner's loopback Odoo and an API key.");

  const { url: dbUrl, drop } = await freshDatabase();
  const { db, pool } = connect(dbUrl);
  vi.stubEnv("ODOO_KEY_SECRET", randomBytes(32).toString("base64"));
  try {
    await migrateDb(dbUrl);
    const [orgId, ownerId, staffId, clientId, sheetId] = Array.from({ length: 5 }, () => randomUUID());
    const owner = { memberId: ownerId! };
    const staff = { name: "Fixture Staff", email: "staff@odoo-fixture.example" };
    const weekStart = "2024-01-08";
    const projects = [
      { id: randomUUID(), name: "Fixture Survey", code: "FIX-SURVEY", date: weekStart, hours: 1.25, description: "Check survey notes" },
      { id: randomUUID(), name: "Fixture Plan", code: "FIX-PLAN", date: "2024-01-09", hours: 2.5, description: "Draft site plan" },
    ];
    await db.insert(schema.orgs).values({
      id: orgId!, name: "Fixture Firm", shortName: "Fixture", domains: ["odoo-fixture.example"],
      policy: { timeZone: "UTC", coreStart: 9 * 60, coreEnd: 17 * 60, workingDays: [1, 2, 3, 4, 5], leaveTypes: [], deadlineDay: 5, deadlineTime: 17 * 60 },
      retention: { activityMonths: 12, timesheetYears: 7 },
    });
    await db.insert(schema.members).values([
      { id: ownerId!, orgId: orgId!, name: "Fixture Owner", email: "owner@odoo-fixture.example", title: "", role: "owner", status: "active" },
      { id: staffId!, orgId: orgId!, ...staff, title: "", role: "employee", status: "active" },
    ]);
    await db.insert(schema.clients).values({ id: clientId!, orgId: orgId!, name: "Fixture Client", code: "FIX", aliases: [], domains: [], billable: true });
    await db.insert(schema.projects).values(projects.map(({ id, name, code }) => ({ id, orgId: orgId!, clientId: clientId!, name, code, keywords: [], billable: true })));
    await db.insert(schema.timesheets).values({ id: sheetId!, orgId: orgId!, memberId: staffId!, weekStart, status: "submitted", submittedAt: new Date() });
    await db.insert(schema.timesheetLines).values(projects.map(({ id, date, hours, description }) => ({ timesheetId: sheetId!, projectId: id, date, hours, description })));
    const { rows: [sheet] } = await pool.query<{ id: string; version: number }>("select id, version from timesheets where id = $1", [sheetId]);

    const connection = { url, database: "daylens_fixture", login: "admin", apiKey };
    const { call } = await connectOdoo(connection);
    const employeeId = await call("hr.employee", "create", [{ name: staff.name, work_email: staff.email.toUpperCase() }]) as number;
    const expected = [];
    for (const project of projects) {
      const projectId = await call("project.project", "create", [{ name: project.name, allow_timesheets: true }]) as number;
      const [{ account_id: [accountId] }] = await call("project.project", "read", [[projectId]], { fields: ["account_id"] }) as [{ account_id: [number, string] }];
      await call("account.analytic.account", "write", [[accountId], { code: project.code }]);
      expected.push({ date: project.date, name: project.description, unit_amount: project.hours, project_id: projectId, employee_id: employeeId });
    }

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
    await approveTimesheets(owner, [sheet!], db);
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
  } finally {
    vi.unstubAllEnvs();
    try {
      await pool.end();
    } finally {
      await drop();
    }
  }
}, 180_000);

let env: Awaited<ReturnType<typeof seededDatabase>>;
const login = { database: "sample-firm", login: "api@example.com", apiKey: "sample-key-1" };
const mock = mockOdoo(login);
const { odoo } = mock;
const WEEK = "2026-11-23";
const member = (name: string) => env.tables.members.find((m) => m.name === name)!;
const as = (name: string) => ({ memberId: member(name).id });
const connection = () => ({ url: odoo.url, database: login.database, login: login.login, apiKey: login.apiKey });
const pgError = (q: Promise<unknown>) => q.then(() => "no error", (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);

type Sheet = { id: string; version: number; name: string; email: string };
type Line = { timesheet_id: string; date: string; project_id: string; hours: number; description: string };
async function approved(): Promise<Sheet[]> {
  return (await env.db.execute(sql`select t.id, t.version, m.name, m.email from timesheets t join members m on m.id = t.member_id
    where t.week_start = ${WEEK} and t.status = 'approved' order by m.name`)).rows as Sheet[];
}
async function lines(ids: string[]): Promise<Line[]> {
  return (await env.db.execute(sql`select timesheet_id, date::text, project_id, hours, description from timesheet_lines
    where timesheet_id in ${ids.length ? sql`(${sql.join(ids.map((id) => sql`${id}`), sql`, `)})` : sql`(null)`} order by timesheet_id, date, project_id`)).rows as Line[];
}
const projectCode = (id: string) => env.tables.projects.find((p) => p.id === id)!.code;
const odooProject = (code: string) => odoo.projects.find((p) => p.account_id === odoo.accounts.find((a) => a.code === code)?.id)?.id;
const odooEmployee = (email: string) => odoo.employees.find((e) => e.work_email.toLowerCase() === email.toLowerCase())?.id;
const sorted = <T,>(xs: T[]) => xs.map((x) => JSON.stringify(x)).sort();

const secret = randomBytes(32).toString("base64");
const stored = async () => (await env.pool.query("select org_id, url, api_key from odoo_connections")).rows[0] as { org_id: string; url: string; api_key: string };
const opened = async () => { const row = await stored(); return openKey(row.api_key, row.org_id, row.url); };

beforeAll(async () => {
  if (realOdoo) return;
  process.env.ODOO_KEY_SECRET = secret;
  env = await seededDatabase();
  await mock.start();
  env.tables.projects.forEach((p, i) => {
    odoo.accounts.push({ id: 100 + i, code: p.code });
    odoo.projects.push({ id: 200 + i, account_id: 100 + i });
  });
  env.tables.members.forEach((m, i) => odoo.employees.push({ id: 300 + i, work_email: m.email.toUpperCase() }));
}, 600_000);

afterAll(async () => {
  if (realOdoo) return;
  delete process.env.ODOO_KEY_SECRET;
  await mock.stop();
  await env.pool.end();
  await env.drop();
});

it("refuses a rename or switch after sending, preserving the original lines and unrelated IDs", async () => {
  const first = mockOdoo(login);
  const second = mockOdoo(login);
  const isolated = await seededDatabase();
  const owner = { memberId: isolated.tables.members.find((m) => m.role === "owner")!.id };
  try {
    for (const target of [first, second]) {
      await target.start();
      isolated.tables.projects.forEach((p, i) => {
        target.odoo.accounts.push({ id: 100 + i, code: p.code });
        target.odoo.projects.push({ id: 200 + i, account_id: 100 + i });
      });
      isolated.tables.members.forEach((m, i) => target.odoo.employees.push({ id: 300 + i, work_email: m.email }));
    }
    const save = (url: string) => saveOdoo(owner, { ...login, url }, isolated.db);
    const send = () => sendToOdoo(owner, { weekStart: WEEK }, isolated.db);
    const ids = async () => (await isolated.pool.query("select odoo_id from odoo_lines order by odoo_id")).rows;
    await save(first.odoo.url);
    first.odoo.loseLineReply = 1;
    await expect(send()).rejects.toThrow(/Couldn’t reach Odoo/);
    expect(await ids()).toEqual([{ odoo_id: null }]);
    expect(first.odoo.lines.size).toBe(1);
    await expect(save(second.odoo.url)).rejects.toThrow("Keep the same Odoo address and database");
    await send();
    const original = await ids();
    expect(original.length).toBeGreaterThan(0);
    await save(first.odoo.url);
    expect(await ids()).toEqual(original);
    const foreign = { ...first.odoo.lines.values().next().value!, name: "Independent work" };
    second.odoo.lines.set(foreign.id, foreign);
    second.odoo.next = foreign.id + 1;
    const before = structuredClone(first.odoo.lines);
    const unrelated = structuredClone(second.odoo.lines);
    for (const change of [
      { url: first.odoo.url.replace("127.0.0.1", "localhost") },
      { url: second.odoo.url },
      { url: first.odoo.url, database: "renamed" },
    ]) {
      await expect(saveOdoo(owner, { ...login, ...change }, isolated.db)).rejects.toThrow("Keep the same Odoo address and database");
      expect(await getOdoo(owner, isolated.db)).toMatchObject({ url: first.odoo.url, database: login.database });
      await save(first.odoo.url);
      await send();
      expect(await ids()).toEqual(original);
      expect(first.odoo.lines).toEqual(before);
      expect(second.odoo.lines).toEqual(unrelated);
      expect(second.odoo.calls).toEqual([]);
    }
  } finally {
    await first.stop();
    await second.stop();
    await isolated.pool.end();
    await isolated.drop();
  }
}, 60_000);

describe("the Odoo connection", () => {
  it("is the owner's to set, needs Odoo to accept it, and its API key is never read back", async () => {
    expect(await getOdoo(as("Paul Mwangi"), env.db)).toBeNull();
    await expect(sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db)).rejects.toThrow(/Connect Odoo in Settings/);
    await expect(saveOdoo(as("Diane Ingabire"), connection(), env.db)).rejects.toThrow(AccessError);
    await expect(saveOdoo(as("Paul Mwangi"), { ...connection(), apiKey: "wrong" }, env.db)).rejects.toThrow(/Odoo didn’t accept/);
    await expect(saveOdoo(as("Paul Mwangi"), { ...connection(), apiKey: "" }, env.db)).rejects.toThrow(/API key/);
    expect(await getOdoo(as("Paul Mwangi"), env.db)).toBeNull();

    await saveOdoo(as("Paul Mwangi"), connection(), env.db);
    const shown = await getOdoo(as("Diane Ingabire"), env.db);
    expect(shown).toEqual({ url: odoo.url, database: login.database, login: login.login });
    expect(JSON.stringify(shown)).not.toContain(login.apiKey);
    expect(await pgError(asAdmin(env.db, as("Paul Mwangi").memberId, (tx) => tx.execute(sql`select api_key from odoo_connections`)))).toMatch(/permission denied/);
    expect((await stored()).api_key).not.toContain(login.apiKey);
    expect(await opened()).toBe(login.apiKey);
    expect(await pgError(env.pool.query("update odoo_connections set api_key = 'plain-text'"))).toMatch(/odoo_connections_api_key_sealed/);

    await saveOdoo(as("Paul Mwangi"), { ...connection(), login: login.login, apiKey: "" }, env.db);
    await expect(saveOdoo(as("Paul Mwangi"), { ...connection(), url: "https://elsewhere.example", apiKey: "" }, env.db)).rejects.toThrow(/Paste the API key again/);
    const audit = (await env.db.execute(sql`select action, detail from audit_log where action = 'org.odoo_changed' order by at`)).rows as { detail: string }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]!.detail).toContain(odoo.url);
    expect(JSON.stringify(audit)).not.toContain(login.apiKey);
  });

  it("is never an address on the server's own machine when the dashboard is hosted", async () => {
    vi.stubEnv("DAYLENS_WEB_URL", "https://work.example");
    try {
      const own = [odoo.url, odoo.url.replace("http:", "https:"), "https://localhost:8069", "https://app.localhost", "https://localhost.", "https://127.0.0.2",
        "https://0.0.0.0", "https://[::1]:8069", "https://[::ffff:127.0.0.1]"];
      for (const url of own) await expect(saveOdoo(as("Paul Mwangi"), { ...connection(), url }, env.db), url).rejects.toThrow(/its own server/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("takes plain http only for a loopback address, never for a name that merely starts or ends like one", async () => {
    for (const url of ["http://127.example.com", "http://db.localhost", "http://0.0.0.0:8069"]) {
      await expect(saveOdoo(as("Paul Mwangi"), { ...connection(), url }, env.db), url).rejects.toThrow(/starting with https/);
    }
  });

  it("doesn't follow a redirect, so the key goes only to the address the owner typed", async () => {
    const hop = createServer((_req, res) => res.writeHead(307, { Location: odoo.url + "/jsonrpc" }).end());
    await new Promise<void>((resolve) => hop.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(hop.address() as AddressInfo).port}`;
    await expect(saveOdoo(as("Paul Mwangi"), { ...connection(), url }, env.db)).rejects.toThrow(`Odoo at ${url} redirects to ${odoo.url}/jsonrpc`);
    hop.close();
    expect((await getOdoo(as("Paul Mwangi"), env.db))?.url).toBe(odoo.url);
  });
});

describe("the stored API key", () => {
  it("can't be used with another secret, and a missing secret stops a save before Odoo is asked", async () => {
    process.env.ODOO_KEY_SECRET = randomBytes(32).toString("base64");
    try {
      const refused = await sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db).catch((e) => e);
      expect(refused).toBeInstanceOf(ValidationError);
      expect(refused.message).toBe("Daylens can’t read the saved Odoo API key with this server’s ODOO_KEY_SECRET. An owner needs to paste the API key again in Settings.");
      delete process.env.ODOO_KEY_SECRET;
      await expect(saveOdoo(as("Paul Mwangi"), { ...connection(), apiKey: "sample-key-2" }, env.db)).rejects.toThrow("Set ODOO_KEY_SECRET on the server");
    } finally {
      process.env.ODOO_KEY_SECRET = secret;
    }
    expect(await opened()).toBe(login.apiKey);
    await env.pool.query("update odoo_connections set url = 'http://127.0.0.1:1'");
    try {
      const moved = await sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db).catch((e) => e);
      expect(moved.message).toMatch(/can’t read the saved Odoo API key/);
    } finally {
      await env.pool.query("update odoo_connections set url = $1", [odoo.url]);
    }
  });

  it("is sealed by db:migrate when an older row holds it in plain text, and migrate fails without the secret", async () => {
    const { api_key } = await stored();
    await env.pool.query("alter table odoo_connections drop constraint odoo_connections_api_key_sealed");
    await env.pool.query("update odoo_connections set api_key = $1", [login.apiKey]);
    await env.pool.query("alter table odoo_connections add constraint odoo_connections_api_key_sealed check (api_key like 'v1:%') not valid");
    delete process.env.ODOO_KEY_SECRET;
    try {
      await expect(migrateDb(env.url)).rejects.toThrow("1 Odoo API key is stored in plain text. Set ODOO_KEY_SECRET and run db:migrate again.");
      expect((await stored()).api_key).toBe(login.apiKey);
    } finally {
      process.env.ODOO_KEY_SECRET = secret;
    }
    await migrateDb(env.url);
    const sealed = (await stored()).api_key;
    expect(sealed).not.toBe(api_key);
    expect(sealed).not.toContain(login.apiKey);
    expect(await opened()).toBe(login.apiKey);
    expect((await env.pool.query("select convalidated from pg_constraint where conname = 'odoo_connections_api_key_sealed'")).rows).toEqual([{ convalidated: true }]);
  });
});

describe("sending approved timesheets", () => {
  const send = () => sendToOdoo({ memberId: env.tables.members.find((m) => m.role === "owner")!.id }, { weekStart: WEEK }, env.db);
  async function unconfirmed(method: string, result: unknown, message = /Odoo didn’t confirm/) {
    odoo.lineReply = { method, result };
    try {
      await expect(send()).rejects.toThrow(message);
    } finally {
      odoo.lineReply = null;
    }
  }

  it("shows a refused import without counting the line as sent", async () => {
    const pending = async () => (await env.pool.query("select 1 from odoo_lines where odoo_id is null")).rowCount;
    await unconfirmed("load", { ids: false, messages: [{ type: "error", message: "Invalid hours" }] }, /Odoo said: Invalid hours/);
    expect(await pending()).toBe(0);
    await unconfirmed("load", { ids: [1], messages: [{ type: "error", message: "Invalid hours" }] }, /Odoo said: Invalid hours/);
    expect(await pending()).toBe(1);
    await unconfirmed("load", { ids: [1, 2], messages: [] });
    await unconfirmed("load", { ids: [1], messages: [{ type: "error", message: "Invalid hours" }] }, /Odoo said: Invalid hours/);
    odoo.refuse = { model: "account.analytic.line", method: "load", name: "ValidationError", message: "The week is locked." };
    try {
      await expect(sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db)).rejects.toThrow("Odoo said: The week is locked.");
      expect(odoo.lines.size).toBe(0);
    } finally {
      odoo.refuse = null;
    }
  });

  it("finishes a partial send after a lost reply, keeping each line once and listing who it couldn't send", async () => {
    const sheets = await approved();
    const missing = sheets[0]!;
    odoo.employees = odoo.employees.filter((e) => e.work_email.toLowerCase() !== missing.email.toLowerCase());
    odoo.loseLineReply = 2;
    await expect(sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db)).rejects.toThrow(/Couldn’t reach Odoo/);
    expect(odoo.lines.size).toBe(2);
    const accepted = [...odoo.lines.keys()];
    const result = await sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db);
    expect([...odoo.lines.keys()]).toEqual(expect.arrayContaining(accepted));
    expect(result.sent.map((s) => s.name).sort()).toEqual(sheets.slice(1).map((s) => s.name).sort());
    expect(result.skipped).toEqual([{ name: missing.name, reason: `Odoo has no employee with the work email ${missing.email}.` }]);

    const expected = (await lines(sheets.slice(1).map((s) => s.id))).map((l) => ({
      date: l.date, unit_amount: l.hours, name: l.description, project_id: odooProject(projectCode(l.project_id)),
      employee_id: odooEmployee(sheets.find((s) => s.id === l.timesheet_id)!.email),
    }));
    expect(sorted([...odoo.lines.values()].map((l) => ({ ...l, id: undefined })))).toEqual(sorted(expected));

    const ids = [...odoo.lines.keys()];
    odoo.calls = [];
    await sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db);
    expect([...odoo.lines.keys()]).toEqual(ids);
    expect(odoo.calls).not.toContain("account.analytic.line.create");
    expect(odoo.calls).not.toContain("account.analytic.line.load");
    const audits = (await env.db.execute(sql`select target from audit_log where action = 'timesheet.sent_to_odoo'`)).rows as { target: string }[];
    expect(new Set(audits.map((a) => a.target))).toEqual(new Set(sheets.slice(1).map((s) => "timesheet:" + s.id)));
  });

  it("keeps older lines without external IDs when Odoo doesn't confirm the lookup or update", async () => {
    const ids = [...odoo.lines.keys()];
    const legacy = ids.at(-1)!;
    odoo.externalIds.delete(legacy);
    await unconfirmed("search", null);
    await unconfirmed("write", false);
    await send();
    expect([...odoo.lines.keys()]).toEqual(ids);
  });

  it("removes the unconfirmed line even when the employee was replaced, and resends edits and missing lines", async () => {
    const [changed, other] = (await approved()).slice(1);
    const before = await lines([changed!.id]);
    expect(before.length).toBeGreaterThan(1);
    const [gone, kept] = before;
    const lost = [...odoo.lines.values()].find((l) => l.employee_id === odooEmployee(changed!.email) && l.date === gone!.date && l.project_id === odooProject(projectCode(gone!.project_id)))!;
    odoo.lines.delete(lost.id);
    const manual = { ...lost, id: odoo.next++ };
    odoo.lines.set(manual.id, manual);
    odoo.externalIds.set(manual.id, `__import__.daylens_${changed!.id}_${gone!.date}_${randomUUID()}`);
    odoo.loseLineReply = 1;
    await expect(sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db)).rejects.toThrow(/Couldn’t reach Odoo/);
    const original = odoo.employees.find((e) => e.id === lost.employee_id)!;
    original.active = false;
    odoo.employees.unshift({ id: 898, work_email: original.work_email });
    original.work_email = "former@example.com";
    await reopenTimesheet(as("Paul Mwangi"), { id: changed!.id, version: changed!.version }, "Wrong client on Tuesday", env.db);
    await env.pool.query("delete from timesheet_lines where timesheet_id = $1 and date = $2 and project_id = $3", [changed!.id, gone!.date, gone!.project_id]);
    await env.pool.query("update timesheet_lines set hours = 0.25 where timesheet_id = $1 and date = $2 and project_id = $3", [changed!.id, kept!.date, kept!.project_id]);
    const { version } = (await env.pool.query("select version from timesheets where id = $1", [changed!.id])).rows[0];
    await approveTimesheets(as("Paul Mwangi"), [{ id: changed!.id, version }], env.db);
    const deleted = [...odoo.lines.values()].find((l) => l.employee_id === odooEmployee(other!.email))!;
    odoo.lines.delete(deleted.id);

    await unconfirmed("get_external_id", {});
    await unconfirmed("unlink", false);
    expect((await env.pool.query("select odoo_id from odoo_lines where timesheet_id = $1 and odoo_id is null", [changed!.id])).rowCount).toBe(1);
    await send();
    expect([...odoo.lines.values()].filter((l) => l.employee_id === original.id)).toEqual([manual]);
    odoo.lines.delete(manual.id);
    const mine = [...odoo.lines.values()].filter((l) => l.employee_id === odooEmployee(changed!.email));
    expect(sorted(mine.map((l) => [l.date, l.unit_amount]))).toEqual(sorted((await lines([changed!.id])).map((l) => [l.date, l.hours])));
    expect([...odoo.lines.values()].some((l) => l.employee_id === deleted.employee_id && l.date === deleted.date && l.project_id === deleted.project_id)).toBe(true);
  });

  it("refuses a second send while one is running, so no line is created twice", async () => {
    const lines = odoo.lines.size;
    const both = await Promise.allSettled([0, 1].map(() => sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db)));
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(both.find((r) => r.status === "rejected")?.reason?.message).toMatch(/already sending to Odoo/);
    expect(odoo.lines.size).toBe(lines);
  });

  it("sends only a team admin's own teams, and never for an approver", async () => {
    const scoped = await sendToOdoo(as("Diane Ingabire"), { weekStart: WEEK }, env.db);
    const all = await sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db);
    expect(scoped.sent.length).toBeGreaterThan(0);
    expect(scoped.sent.length).toBeLessThan(all.sent.length);
    expect(scoped.sent.map((s) => s.name)).not.toContain("Tomás Herrera");
    const approver = env.tables.members.find((m) => m.role === "approver")!;
    await expect(sendToOdoo({ memberId: approver.id }, { weekStart: WEEK }, env.db)).rejects.toThrow(AccessError);
  });

  it("sends the approved week of someone who has left since", async () => {
    const gone = (await approved()).at(-1)!;
    expect(gone.name).not.toBe("Paul Mwangi");
    await env.pool.query("update members set status = 'deactivated' where email = $1", [gone.email]);
    try {
      const result = await sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db);
      expect(result.sent).toContainEqual({ name: gone.name, lines: (await lines([gone.id])).length });
    } finally {
      await env.pool.query("update members set status = 'active' where email = $1", [gone.email]);
    }
  });

  it("says when someone's employee is archived in Odoo, and sends to the active one when there are both", async () => {
    const gone = (await approved()).at(-1)!;
    const employee = odoo.employees.find((e) => e.work_email.toLowerCase() === gone.email.toLowerCase())!;
    const send = () => sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db);
    odoo.employees.push({ id: 899, work_email: gone.email, active: false });
    expect((await send()).sent.map((s) => s.name)).toContain(gone.name);
    expect([...odoo.lines.values()].some((l) => l.employee_id === 899)).toBe(false);
    employee.active = false;
    expect((await send()).skipped).toContainEqual({ name: gone.name, reason: `The employee with the work email ${gone.email} is archived in Odoo.` });
    employee.active = true;
    odoo.employees.pop();
  });

  it("sends nothing of another firm, even given its team's ID", async () => {
    const [org, staff, team, client, project, sheet] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const q = (text: string, values: unknown[]) => env.pool.query(text, values);
    await q("insert into orgs (id, name, short_name, domains, policy, retention) select $1, 'Zebra Partners', 'Zebra', '{zebra.example}', policy, retention from orgs limit 1", [org]);
    await q("insert into members (id, org_id, email, name, title, role, status) values ($1, $2, 'staff@zebra.example', 'Zebra Staff', '', 'employee', 'active')", [staff, org]);
    await q("insert into teams (id, org_id, name) values ($1, $2, 'Zebra team')", [team, org]);
    await q("insert into team_members (org_id, team_id, member_id, is_admin_scope) values ($1, $2, $3, false)", [org, team, staff]);
    await q("insert into clients (id, org_id, name, code, aliases, domains, billable) values ($1, $2, 'Zebra client', 'ZEB', '{}', '{}', true)", [client, org]);
    await q("insert into projects (id, org_id, client_id, name, code, billable, keywords) values ($1, $2, $3, 'Zebra project', 'ZEB-1', true, '{}')", [project, org, client]);
    await q("insert into timesheets (id, org_id, member_id, week_start, status, submitted_at) values ($1, $2, $3, $4, 'submitted', now())", [sheet, org, staff, WEEK]);
    await q("insert into timesheet_lines (timesheet_id, date, project_id, hours, description) values ($1, $2, $3, 2, 'Zebra note')", [sheet, WEEK, project]);
    await q("update timesheets set status = 'approved', approved_by = $2, approved_at = now() where id = $1", [sheet, staff]);
    odoo.accounts.push({ id: 900, code: "ZEB-1" });
    odoo.projects.push({ id: 901, account_id: 900 });
    odoo.employees.push({ id: 902, work_email: "staff@zebra.example" });

    for (const args of [{ weekStart: WEEK, teamId: team }, { weekStart: WEEK }]) {
      const result = await sendToOdoo(as("Paul Mwangi"), args, env.db).catch((e: Error) => ({ refused: e.constructor.name }));
      expect(JSON.stringify(result)).not.toMatch(/zebra/i);
    }
    expect([...odoo.lines.values()].filter((l) => l.employee_id === 902)).toEqual([]);
  });

  it("shows Odoo's own words when it refuses, and skips a project Odoo doesn't have", async () => {
    const message = "You are not allowed to modify 'Analytic Line' (account.analytic.line) records.";
    odoo.refuse = { model: "account.analytic.line", method: "write", name: "odoo.exceptions.AccessError", message };
    const refused = await sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db).catch((e) => e);
    expect(refused).toBeInstanceOf(ValidationError);
    expect(refused.message).toBe(`Odoo said: ${message}`);
    odoo.refuse = null;

    const sheet = (await approved())[1]!;
    const code = projectCode((await lines([sheet.id]))[0]!.project_id);
    odoo.accounts = odoo.accounts.filter((a) => a.code !== code);
    const result = await sendToOdoo(as("Paul Mwangi"), { weekStart: WEEK }, env.db);
    expect(result.skipped).toContainEqual({ name: sheet.name, reason: `Odoo has no project with the code ${code}.` });
  });
});
