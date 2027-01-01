import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { reopenTimesheet, approveTimesheets } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { saveOdoo, sendToOdoo } from "@/lib/data/odoo";
import { importSales } from "@/lib/data/odoo-sales";
import { seededDatabase } from "./db";
import { mockOdoo } from "./odoo-mock";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const login = { database: "test", login: "orders@example.test", apiKey: randomBytes(16).toString("hex") };
const mock = mockOdoo(login);
const { odoo } = mock;
const owner = () => ({ memberId: env.tables.members.find((m) => m.role === "owner")!.id });
const pull = () => importSales(owner(), env.db);

beforeAll(async () => {
  process.env.ODOO_KEY_SECRET = randomBytes(32).toString("base64");
  env = await seededDatabase();
  await mock.start();
  await saveOdoo(owner(), { ...login, url: odoo.url }, env.db);
});
afterAll(async () => {
  delete process.env.ODOO_KEY_SECRET;
  await mock.stop();
  await env.pool.end();
  await env.drop();
});

it("imports confirmed sales once, keeps projects private, and retries two tasks on one day without overwriting either", async () => {
  const employee = env.tables.members.find((m) => m.role === "employee")!;
  await expect(importSales({ memberId: employee.id }, env.db)).rejects.toBeInstanceOf(AccessError);
  expect(odoo.calls).toEqual([]);
  odoo.sales.push(
    { id: 14, state: "sale", order_id: 10, order_partner_id: 71, project_id: 41, task_id: 91 },
    { id: 15, state: "draft", order_id: 11, order_partner_id: 72, project_id: 42, task_id: 93 },
  );
  odoo.projects.push({ id: 41, account_id: 77, name: "Juniper" }, { id: 42, account_id: 78, name: "Juniper" });
  odoo.tasks.push({ id: 91, project_id: 41, name: "Prepare" }, { id: 92, project_id: 41, name: "Review" }, { id: 93, project_id: 42, name: "Prepare" });
  expect(await pull()).toMatchObject({ projects: 1, tasks: 2 });
  expect(await pull()).toMatchObject({ projects: 0, tasks: 0 });
  const q = env.pool.query.bind(env.pool);
  const rows = (await q("select p.id, c.private from projects p join clients c on c.id = p.client_id where p.odoo_id is not null")).rows;
  expect(rows).toEqual([{ id: expect.any(String), private: true }]);
  const id = rows[0].id;
  await expect(saveOdoo(owner(), { ...login, url: odoo.url, database: "replaced" }, env.db)).rejects.toThrow(/same Odoo/);
  const weekStart = "2026-11-23";
  const [sheet] = (await q("select t.id, m.email from timesheets t join members m on t.member_id = m.id where t.status::text = 'approved' and week_start = $1 limit 1", [weekStart])).rows;
  odoo.employees.push({ id: 21, work_email: sheet.email });
  const version = async () => (await q("select version from timesheets where id = $1", [sheet.id])).rows[0].version;
  const reopen = async () => reopenTimesheet(owner(), { id: sheet.id, version: await version() }, "Move work to the order", env.db);
  const approve = async () => approveTimesheets(owner(), [{ id: sheet.id, version: await version() }], env.db);
  await reopen();
  await q("delete from timesheet_lines where timesheet_id = $1", [sheet.id]);
  await q("insert into timesheet_lines (timesheet_id, date, project_id, task_id, task_name, hours, description) select $1, $2, project_id, id, name, 1, name from project_tasks where project_id = $3", [sheet.id, weekStart, id]);
  await approve();
  const send = () => sendToOdoo(owner(), { weekStart }, env.db);
  odoo.tasks[0]!.name = "Renamed";
  odoo.loseLineReply = 1;
  await expect(send()).rejects.toThrow(/Couldn’t reach Odoo/);
  await send();
  await send();
  expect([...odoo.lines.values()].map((line) => line.task_id).sort()).toEqual([91, 92]);
  odoo.tasks[0]!.project_id = 42;
  const moved = await send();
  expect(moved.skipped.some((s) => /task/i.test(s.reason))).toBe(true);
  expect(odoo.lines.size).toBe(2);
  odoo.tasks[0]!.project_id = 41;
  await reopen();
  await q("delete from timesheet_lines where timesheet_id = $1 and task_name = 'Review'", [sheet.id]);
  await approve();
  await send();
  expect([...odoo.lines.values()].map((line) => line.task_id)).toEqual([91]);
}, 60_000);

it("keeps a previously mapped project on its client when several orders use it", async () => {
  const project = env.tables.projects.find((p) => !p.archivedAt)!;
  await env.pool.query("update projects set odoo_id = 45 where id = $1", [project.id]);
  odoo.projects.push({ id: 45, account_id: 81, name: "S00045 - Projects" });
  odoo.sales.push(...[16, 17].map((id) => ({
    id, state: "sale", order_id: id, order_partner_id: 75, project_id: 45, task_id: 95,
  })));
  odoo.tasks.push({ id: 95, project_id: 45, name: "Review" });
  expect(await pull()).toEqual({ projects: 0, tasks: 1, skipped: 0 });
  expect((await env.pool.query("select id from clients where odoo_partner_id = 75")).rows).toEqual([{ id: project.clientId }]);
  // It was here before Odoo's name was kept.
  expect((await env.pool.query("select name, odoo_name from projects where id = $1", [project.id])).rows).toEqual([{ name: project.name, odoo_name: "S00045 - Projects" }]);
  odoo.projects.at(-1)!.name = "S00045 - Audit";
  expect(await pull()).toEqual({ projects: 0, tasks: 0, skipped: 0 });
  expect((await env.pool.query("select name, odoo_name from projects where id = $1", [project.id])).rows).toEqual([{ name: project.name, odoo_name: "S00045 - Audit" }]);
  await env.pool.query("insert into project_tasks (org_id, project_id, name) values ($1, $2, 'Review (#96)')", [project.orgId, project.id]);
  odoo.tasks.push({ id: 96, project_id: 45, name: "Review" });
  expect(await pull()).toEqual({ projects: 0, tasks: 1, skipped: 0 });
  expect((await env.pool.query("select name from project_tasks where odoo_id = 96")).rows).toEqual([{ name: "Review (#96-2)" }]);
  odoo.sales.at(-1)!.order_partner_id = 76;
  await expect(pull()).rejects.toThrow(/client/);
});
