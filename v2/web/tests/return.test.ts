import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { approveTimesheets, reopenTimesheet, ValidationError } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { getOdoo, saveOdoo, sendToOdoo } from "@/lib/data/odoo";
import { asAdmin } from "@/lib/db/client";
import { migrateDb } from "@/lib/db/ops";
import { openKey } from "@/lib/odoo-key";
import { seededDatabase } from "./db";
import { mockOdoo } from "./odoo-mock";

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
  delete process.env.ODOO_KEY_SECRET;
  await mock.stop();
  await env.pool.end();
  await env.drop();
});

it("reuses the original hours after renaming the endpoint and switching away and back", async () => {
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
    await send();
    const original = await ids();
    expect(original.length).toBeGreaterThan(0);
    await save(first.odoo.url);
    expect(await ids()).toEqual(original);
    const previousAddress = first.odoo.url;
    const originalLines = structuredClone([...first.odoo.lines.entries()]);
    await first.stop();
    await first.start();
    expect(first.odoo.url).not.toBe(previousAddress);
    await save(first.odoo.url);
    expect(await ids()).toEqual([]);
    await send();
    expect(await ids()).toEqual(original);
    expect([...first.odoo.lines.entries()]).toEqual(originalLines);
    console.log("RENAME retained original lines", original.length);
    const foreign = { ...first.odoo.lines.values().next().value!, name: "Independent work" };
    second.odoo.lines.set(foreign.id, foreign);
    second.odoo.next = foreign.id + 1;
    await save(second.odoo.url);
    expect(await ids()).toEqual([]);
    await send();
    expect(second.odoo.lines.get(foreign.id)).toEqual({ ...foreign, name: "Independent work" });
    expect(second.odoo.lines.size).toBe(original.length + 1);
    await save(first.odoo.url);
    expect(await ids()).toEqual([]);
    await send();
    await send();
    expect(await ids()).toEqual(original);
    expect([...first.odoo.lines.entries()]).toEqual(originalLines);
    expect(second.odoo.lines.size).toBe(original.length + 1);
    expect(second.odoo.lines.get(foreign.id)).toEqual({ ...foreign, name: "Independent work" });
    console.log("SWITCH BACK twice retained original lines", original.length);
    await isolated.pool.query("update odoo_connections set database = 'previous'");
    await save(second.odoo.url);
    expect(await ids()).toEqual([]);
  } finally {
    await first.stop();
    await second.stop();
    await isolated.pool.end();
    await isolated.drop();
  }
}, 60_000);
