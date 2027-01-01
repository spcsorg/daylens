import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { approveTimesheets, getAudit, getCatalog, getTimesheetReview, getTimesheets, rejectTimesheet, setProjectTask, ValidationError } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { getMyRole, getMyWeek, saveMyWeek, type WeekInput } from "@/lib/data/my-week";
import { appDb } from "@/lib/db/client";
import { desktopSync } from "@/lib/desktop-sync";
import { dayStart } from "@/lib/domain/time";
import { seededDatabase } from "./db";

vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const as = (name: string) => ({ memberId: env.tables.members.find((m) => m.name === name)!.id });
const employee = () => as("Grace Mukamana");
const reviewer = () => as("Patrick Mugisha");
const project = () => env.tables.projects.find((p) => p.code === "LKB-ACC-26")!;

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
});
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("drafts from synced work, preserves edits and locks a revised week after approval", async () => {
  const { db, pool } = env;
  const me = employee();
  const weekStart = "2031-02-10";
  const org = env.tables.orgs[0]!;
  const start = dayStart(weekStart, org.policy.timeZone) + 8 * 3_600_000;
  const clientId = randomUUID();
  await pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Sample bakery','BAKE','{}','{}',true)", [clientId, org.id]);
  await pool.query("insert into client_assignments (org_id,member_id,client_id) values ($1,$2,$3)", [org.id, me.memberId, clientId]);
  const deviceId = randomUUID();
  const send = (...blocks: unknown[]) => desktopSync({ ...me, orgId: org.id }, { deviceId, platform: "linux", appVersion: "2", blocks });
  const block = {
    id: "first", startMs: start, endMs: start + 83 * 60_000, kind: "work", app: "Writer",
    label: "Checked the ledger", summary: null, confidence: null, revision: 1, deleted: false,
    projectId: project().id, clientId: project().clientId,
  };
  await send(block, { ...block, id: "direct", startMs: block.endMs, endMs: block.endMs + 35 * 60_000, projectId: null, clientId },
    { ...block, id: "idle", startMs: start + 120 * 60_000, endMs: start + 135 * 60_000, kind: "idle", projectId: null, clientId: null });
  const open = () => getMyWeek(me, weekStart, db);
  const draft = await open();
  expect(draft).toMatchObject({ id: null, status: "draft", version: 0, role: "employee", name: "Grace Mukamana" });
  expect(draft.projects.find((p) => p.id === block.projectId)).toMatchObject({ clientName: "Lakeside Breweries", name: project().name });
  expect(draft.tracked[0]).toEqual({ date: weekStart, seconds: 118 * 60, unassignedSeconds: 35 * 60, projects: [{ projectId: draft.lines[0]!.projectId, seconds: 83 * 60 }] });
  expect(draft.lines).toEqual([{ date: weekStart, projectId: block.projectId, hours: 1.5, description: project().name }]);

  const edited = { ...draft.lines[0]!, hours: 1.75, description: "Reviewed the ledger and the supporting receipts" };
  const save = (version: number, submit: boolean, hours = edited.hours) =>
    saveMyWeek(me, { weekStart, version, submit, lines: [{ ...edited, hours }] }, db);
  const saved = await save(0, false);
  const id = saved.id!;
  await expect(getTimesheetReview(reviewer(), id, db)).rejects.toThrow(AccessError);
  await send({ ...block, revision: 2, endMs: start + 3_600_000 });
  expect((await open()).lines).toEqual([edited]);
  await expect(save(0, true)).rejects.toThrow("changed");
  const submitted = await save(saved.version, true);
  expect(submitted.status).toBe("submitted");
  await expect(save(submitted.version, false)).rejects.toThrow("submitted");
  expect((await getTimesheetReview(reviewer(), id, db)).rows[0]).toMatchObject({ total: 1.75, descriptions: [edited.description] });
  const comment = "Please check the hours again.";
  await rejectTimesheet(reviewer(), { id, version: submitted.version }, comment, db);
  const returned = await open();
  expect(returned).toMatchObject({ status: "rejected", reviewNote: comment });
  const corrected = await save(returned.version, false, 1);
  expect(corrected.reviewNote).toBe(comment);
  const resubmitted = await save(corrected.version, true, 1);
  expect(resubmitted).toMatchObject({ id, status: "submitted", reviewNote: null });
  await expect(approveTimesheets(reviewer(), [{ id, version: submitted.version }], db)).rejects.toThrow("changed");
  await approveTimesheets(reviewer(), [{ id, version: resubmitted.version }], db);
  const approved = await open();
  expect(approved).toMatchObject({ status: "approved", lines: [{ hours: 1 }] });
  await expect(save(approved.version, false)).rejects.toThrow("approved");
  const { rows } = await pool.query("select action, actor_id from audit_log where target = $1 order by at", ["timesheet:" + id]);
  expect(rows.map((r) => r.action)).toEqual(["timesheet.saved", "timesheet.submitted", "timesheet.rejected", "timesheet.saved", "timesheet.resubmitted", "timesheet.approved"]);
  expect(rows.map((r) => r.actor_id)).toEqual([me.memberId, me.memberId, reviewer().memberId, me.memberId, me.memberId, reviewer().memberId]);
});

it("says in the audit log which hours each save changed, from and to, starting from what Daylens recorded", async () => {
  const me = employee();
  const weekStart = "2031-04-07";
  const [a, b] = (await getMyWeek(me, weekStart, env.db)).projects.filter((p) => p.dates.length === 7);
  await env.pool.query(`insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds)
    values ($1,$2,$3,$4,10800,0,0,0)`, [project().orgId, me.memberId, weekStart, a!.id]);
  const line = (p: typeof a, date: string, hours: number) => ({ date, projectId: p!.id, hours, description: "Stock count" });
  let version = 0;
  const save = async (submit: boolean, ...lines: WeekInput["lines"]) => ({ version } = await saveMyWeek(me, { weekStart, version, submit, lines }, env.db));
  const day = "2031-04-08";
  await save(false, line(a, weekStart, 5));
  await save(false, line(a, weekStart, 3), line(b, day, 2.25));
  await save(false, line(a, weekStart, 3));
  await save(true, { ...line(a, weekStart, 3), description: "Counted the stock again" });

  const view = await getAudit(as("Paul Mwangi"), { from: "2026-01-01", to: "2126-01-01", person: me.memberId }, undefined, env.db);
  const rows = view.rows.filter((r) => r.target === "Grace Mukamana’s timesheet, week of 7 Apr").map((r) => [r.what, r.detail]).reverse();
  const [first, second] = [a, b].map((p) => `${p!.code} ${p!.name}`);
  expect(rows).toEqual([
    ["Timesheet saved", `Mon 7 Apr, ${first}: 3.00 h to 5.00 h`],
    ["Timesheet saved", `Mon 7 Apr, ${first}: 5.00 h to 3.00 h; Tue 8 Apr, ${second}: 0.00 h to 2.25 h`],
    ["Timesheet saved", `Tue 8 Apr, ${second}: 2.25 h to 0.00 h`],
    ["Timesheet sent", ""],
  ]);
});

it("allows only one concurrent first save and uses the signed-in person even when another employee opens that week", async () => {
  const weekStart = "2031-02-17";
  const input = { weekStart, submit: false, version: 0, lines: [{ date: weekStart, projectId: project().id, hours: 1, description: "Reconciliation" }] };
  const save = () => saveMyWeek(employee(), input, env.db);
  const results = await Promise.allSettled([save(), save()]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")?.reason).toBeInstanceOf(ValidationError);
  expect((await env.pool.query("select id from timesheets where member_id = $1 and week_start = $2", [employee().memberId, weekStart])).rows).toHaveLength(1);
  expect((await getMyWeek(as("Eric Nkurunziza"), weekStart, env.db)).lines).toEqual([]);
  await expect(saveMyWeek(as("Eric Nkurunziza"), { ...input, memberId: employee().memberId } as WeekInput, env.db)).rejects.toThrow(ValidationError);
});

it("refuses foreign, unassigned, inactive and out-of-date projects and invalid line totals", async () => {
  const weekStart = "2031-02-24";
  const { db, pool } = env;
  const me = employee();
  const other = randomUUID(), client = randomUUID(), foreign = randomUUID();
  await pool.query("insert into orgs (id,name,short_name,domains,policy,retention) values ($1,'Other firm','Other','{}','{}','{}')", [other]);
  await pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Other client','OTHER','{}','{}',true)", [client, other]);
  await pool.query("insert into projects (id,org_id,client_id,name,code,keywords,billable) values ($1,$2,$3,'Other project','JOB','{}',true)", [foreign, other, client]);
  const limited = env.tables.projects.find((p) => p.code === "KV-ADM")!;
  const line = { date: weekStart, projectId: project().id, hours: 1, description: "" };
  const special = { ...line, projectId: limited.id };
  const submit = (...lines: typeof line[]) => saveMyWeek(me, { weekStart, submit: true, version: 0, lines }, db);
  await expect(submit({ ...line, projectId: foreign })).rejects.toThrow(ValidationError);
  await expect(submit(special)).rejects.toThrow(ValidationError);
  await pool.query("insert into assignments (org_id,member_id,project_id,starts_at,ends_at) values ($1,$2,$3,$4,$4)", [limited.orgId, me.memberId, limited.id, weekStart]);
  const week = await getMyWeek(me, weekStart, db);
  expect(week.projects.find((p) => p.id === limited.id)?.dates).toEqual([weekStart]);
  expect(week.projects.some((p) => p.id === foreign)).toBe(false);
  for (const lines of [[], [line, line], [line, { ...special, hours: 24 }], [{ ...special, date: "2031-02-25" }],
    [{ ...line, hours: 0.2 }], [{ ...line, hours: 0 }], [{ ...line, date: "2031-03-03" }]]) {
    await expect(submit(...lines)).rejects.toThrow(ValidationError);
  }
  await pool.query("update projects set archived_at = now() where id = $1", [limited.id]);
  await expect(submit(special)).rejects.toThrow(ValidationError);
  expect((await getMyWeek(me, weekStart, db)).id).toBeNull();
});

it("rounds assigned time once per day and breaks equal remainders by project ID", async () => {
  const me = employee();
  const weekStart = "2031-03-10";
  const ids = (await getMyWeek(me, weekStart, env.db)).projects.filter((p) => p.dates.length === 7).map((p) => p.id).sort().slice(0, 2);
  expect(ids).toHaveLength(2);
  for (const [date, minutes] of [["2031-03-10", 7], ["2031-03-11", 8]] as const) {
    await env.pool.query(`insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds)
      values ($1,$2,$3,$4,$6,0,0,0), ($1,$2,$3,$5,$6,0,0,0), ($1,$2,$3,null,600,0,0,0)`,
    [project().orgId, me.memberId, date, ids[0], ids[1], minutes * 60]);
  }
  await env.pool.query(`insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds)
    values ($1,$2,'2031-03-12',$3,450,0,0,0), ($1,$2,'2031-03-12',null,100.002,0,0,0)`, [project().orgId, me.memberId, ids[0]]);
  const draft = await getMyWeek(me, weekStart, env.db);
  expect(draft.lines).toMatchObject([
    { projectId: ids[0], date: "2031-03-10", hours: 0.25 },
    { projectId: ids[0], date: "2031-03-11", hours: 0.25 },
    { projectId: ids[0], date: "2031-03-12", hours: 0.25 },
  ]);
  expect(draft.tracked.slice(0, 2).map((d) => d.unassignedSeconds)).toEqual([600, 600]);
});

it("names recorded work that rounding left out of the day, before and after the draft is saved", async () => {
  const me = employee();
  const weekStart = "2031-05-05";
  const [a, b] = (await getMyWeek(me, weekStart, env.db)).projects.filter((p) => p.dates.length === 7).map((p) => p.id);
  await env.pool.query(`insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds)
    values ($1,$2,$3,$4,4140,0,0,0), ($1,$2,$3,$5,360,0,0,0)`, [project().orgId, me.memberId, weekStart, a, b]);
  const draft = await getMyWeek(me, weekStart, env.db);
  expect(draft.lines).toMatchObject([{ projectId: a, date: weekStart, hours: 1.25 }]);
  const recorded = [{ projectId: a, seconds: 4140 }, { projectId: b, seconds: 360 }];
  expect(draft.tracked[0]!.projects).toEqual(recorded);
  const saved = await saveMyWeek(me, { weekStart, version: 0, submit: false, lines: draft.lines }, env.db);
  expect(saved.tracked[0]!.projects).toEqual(recorded);
});

it("never says a week is late, however long after", async () => {
  const me = employee();
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2031-05-01T16:00:00Z"));
  try {
    const week = await getMyWeek(me, "2031-03-10", env.db);
    expect(week.tracked.some((d) => d.seconds > 0)).toBe(true);
    expect(week.late).toBe(false);
  } finally {
    now.mockRestore();
  }
});

it("blocks a deactivated account on both reads and saves", async () => {
  const me = as("Tomás Herrera");
  expect(await getMyRole(me, env.db)).toBe("employee");
  await env.pool.query("update members set status = 'deactivated' where id = $1", [me.memberId]);
  expect(await getMyRole(me, env.db)).toBeNull();
  await expect(getMyWeek(me, undefined, env.db)).rejects.toThrow(AccessError);
  await expect(saveMyWeek(me, { weekStart: "2031-02-10", version: 0, submit: false, lines: [] }, env.db)).rejects.toThrow(AccessError);
});

it("prefills one clear task, allows a split and keeps tasks attached to their own project and reviewed hours", async () => {
  const { db, pool } = env;
  const me = employee();
  const orgId = project().orgId, projectId = project().id;
  const date = "2031-05-12";
  const open = () => getMyWeek(me, date, db);
  await pool.query("insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds) values ($1,$2,$3,$4,7200,0,0,0)", [orgId, me.memberId, date, projectId]);
  const admin = as("Paul Mwangi");
  const add = (id: string, name: string) => setProjectTask(admin, id, name, false, db);
  await expect(setProjectTask(me, projectId, "Check invoices", false, db)).rejects.toThrow(AccessError);
  await expect(add(projectId, "  ")).rejects.toThrow(ValidationError);
  const first = await add(projectId, "Check invoices");
  expect((await open()).lines).toMatchObject([{ taskId: first, hours: 2 }]);
  await expect(add(projectId, " check INVOICES ")).rejects.toThrow(ValidationError);
  const second = await add(projectId, "Reconcile receipts");
  const catalog = await getCatalog(admin, { from: date, to: date }, db);
  expect(catalog.clients.flatMap((c) => c.projects).find((p) => p.id === projectId)?.tasks).toEqual(["Check invoices", "Reconcile receipts"]);
  const other = (await open()).projects.find((p) => p.id !== projectId)!;
  const elsewhere = await add(other.id, "Check invoices");
  const week = await open();
  expect(week.lines[0]).not.toHaveProperty("taskId");
  expect(week.projects.find((p) => p.id === projectId)?.tasks?.map((t) => t.id)).toEqual([first, second]);
  const line = { date, projectId, hours: 1, description: "Checked entries" };
  const a = { ...line, taskId: first }, b = { ...line, taskId: second };
  const save = (lines: WeekInput["lines"], submit = true, version = 0) => saveMyWeek(me, { weekStart: date, version, lines, submit }, db);
  for (const invalid of [[line], [a, a], [{ ...a, taskId: elsewhere }], [a, { ...b, hours: 24 }]]) {
    await expect(save(invalid)).rejects.toThrow(ValidationError);
  }
  const saved = await save([a, b], false);
  expect((await open()).lines).toEqual(expect.arrayContaining([a, b]));
  await setProjectTask(admin, projectId, "Check invoices", true, db);
  await expect(save([a, b], true, saved.version)).rejects.toThrow(ValidationError);
  expect(await add(projectId, "Check invoices")).toBe(first);
  const sheet = await save([a, b], true, saved.version);
  await setProjectTask(admin, projectId, "Check invoices", true, db);
  const review = await getTimesheetReview(reviewer(), sheet.id!, db);
  expect(review.rows.map((r) => r.taskName).sort()).toEqual(["Check invoices", "Reconcile receipts"]);
  expect(review.claimed[0]).toBe(2);
  const audit = await getAudit(admin, { from: "2026-01-01", to: "2126-01-01", person: me.memberId }, undefined, db);
  expect(audit.rows.some((r) => r.detail.includes("Check invoices") && r.detail.includes("Reconcile receipts"))).toBe(true);
  expect((await open()).projects.find((p) => p.id === projectId)?.tasks).toContainEqual({ id: first, name: "Check invoices", archived: true });
});

it("splits an unsaved day between tasks named by the work, counting overlapping devices once", async () => {
  const { db, pool } = env;
  const me = employee(), admin = as("Paul Mwangi");
  const { orgId, clientId, id: projectId } = project();
  const date = "2031-06-02";
  const start = dayStart(date, env.tables.orgs[0]!.policy.timeZone) + 9 * 3_600_000;
  const first = await setProjectTask(admin, projectId, "Review books", false, db);
  const second = await setProjectTask(admin, projectId, "Balance cash", false, db);
  // Uploads don't store a typed name, so it's put there as an earlier version would have.
  const send = async (deviceId: string, revision: number, label: string, minute: number, end: number) => {
    await desktopSync({ ...me, orgId }, { deviceId, platform: "windows", appVersion: "2", blocks: [{
      id: "task", startMs: start + minute * 60_000, endMs: start + end * 60_000, kind: "work",
      app: "Writer", label: null, summary: null, confidence: null, revision, deleted: false, projectId, clientId,
    }] });
    await pool.query("update blocks set label = $2 where device_id = $1", [deviceId, label]);
  };
  const laptop = randomUUID(), other = randomUUID();
  await send(laptop, 1, "Review books", 0, 120);
  await send(other, 1, "BALANCE CASH", 15, 45);
  const open = () => getMyWeek(me, date, db);
  const draft = await open();
  expect(draft.tracked[0]!.seconds).toBe(7200);
  expect(draft.lines).toHaveLength(2);
  expect(draft.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ projectId, taskId: first, hours: 1.5, description: "Review books" }),
    expect.objectContaining({ projectId, taskId: second, hours: 0.5, description: "Balance cash" }),
  ]));
  await send(other, 2, "Review books or balance cash", 15, 45);
  const uncertain = await open();
  expect(uncertain.lines).toHaveLength(1);
  expect(uncertain.lines[0]!.hours).toBe(2);
  expect(uncertain.lines[0]).not.toHaveProperty("taskId");
  await saveMyWeek(me, { weekStart: date, version: 0, lines: draft.lines, submit: false }, db);
  await send(laptop, 2, "Balance cash", 0, 120);
  expect((await open()).lines).toEqual(expect.arrayContaining(draft.lines));
});

it("fills in a client's only project by its name, and never brings back an entry someone removed", async () => {
  const { db, pool } = env;
  const me = employee();
  const weekStart = "2031-07-07";
  const org = env.tables.orgs[0]!;
  const start = dayStart(weekStart, org.policy.timeZone) + 8 * 3_600_000;
  const [clientId, projectId] = [randomUUID(), randomUUID()];
  await pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Orchard Hotels','ORCH','{}','{}',true)", [clientId, org.id]);
  await pool.query("insert into projects (id,org_id,client_id,name,code,billable,keywords) values ($1,$2,$3,'Payroll','PAY',true,'{}')", [projectId, org.id, clientId]);
  await pool.query("insert into assignments (org_id,member_id,project_id) values ($1,$2,$3)", [org.id, me.memberId, projectId]);
  const block = { id: "sheet", startMs: start, endMs: start + 3_600_000, kind: "work", app: "Writer", label: "Document", summary: null,
    confidence: null, revision: 1, deleted: false, projectId: null, clientId, attribution: "auto" };
  const deviceId = randomUUID();
  const send = (changes = {}) => desktopSync({ ...me, orgId: org.id }, { deviceId, platform: "linux", appVersion: "2", blocks: [{ ...block, ...changes }] });
  await send();
  const draft = await getMyWeek(me, weekStart, db);
  expect(draft.lines).toEqual([{ date: weekStart, projectId, hours: 1, description: "Payroll" }]);

  await saveMyWeek(me, { weekStart, version: 0, submit: false, lines: [] }, db);
  await send({ revision: 2, endMs: start + 2 * 3_600_000 });
  const week = await getMyWeek(me, weekStart, db);
  expect(week.lines).toEqual([]);
  expect(week.tracked[0]).toMatchObject({ seconds: 7200, unassignedSeconds: 0 });

  // Hours typed on one day say nothing about work recorded on another.
  const noProject = randomUUID();
  await pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Sample florist','FLOR','{}','{}',true)", [noProject, org.id]);
  await pool.query("insert into client_assignments (org_id,member_id,client_id) values ($1,$2,$3)", [org.id, me.memberId, noProject]);
  const day = 24 * 3_600_000;
  await send({ id: "florist", clientId: noProject, startMs: start + day, endMs: start + day + 3 * 3_600_000 });
  await saveMyWeek(me, { weekStart, version: week.version, submit: true, lines: [{ date: "2031-07-09", projectId, hours: 5, description: "Payroll" }] }, db);
  const listed = (await getTimesheets(reviewer(), { weekStart }, db)).people.find((p) => p.memberId === me.memberId);
  expect(listed).toMatchObject({ hours: 5, trackedSeconds: 5 * 3600, unattributedSeconds: 3 * 3600 });
});

it("says whose time has no project until the week is sent, for the person's own work only", async () => {
  const { db, pool } = env;
  const me = employee();
  const weekStart = "2031-08-04";
  const org = env.tables.orgs[0]!;
  const start = dayStart(weekStart, org.policy.timeZone) + 8 * 3_600_000;
  const clientId = randomUUID();
  const projects = [randomUUID(), randomUUID()];
  await pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Sample orchard','SORC','{}','{}',true)", [clientId, org.id]);
  for (const [i, id] of projects.entries()) {
    await pool.query("insert into projects (id,org_id,client_id,name,code,billable,keywords) values ($1,$2,$3,$4,$5,true,'{}')", [id, org.id, clientId, ["Payroll", "Year-end"][i], "SO" + i]);
    await pool.query("insert into assignments (org_id,member_id,project_id) values ($1,$2,$3)", [org.id, me.memberId, id]);
  }
  const block = { id: "open-time", startMs: start, endMs: start + 2 * 3_600_000, kind: "work", app: "Writer", label: "Document", summary: null,
    confidence: null, revision: 1, deleted: false, projectId: null, clientId, attribution: "auto" };
  const sync = (who: typeof me, ...blocks: unknown[]) => desktopSync({ ...who, orgId: org.id }, { deviceId: randomUUID(), platform: "linux", appVersion: "2", blocks });
  await sync(me, block, { ...block, id: "known", startMs: block.endMs, endMs: block.endMs + 3_600_000, projectId: projects[0] });
  // The same two hours on a second computer are counted once.
  await sync(me, { ...block, id: "twice" });
  const open = [{ date: weekStart, clientId, clientName: "Sample orchard", seconds: 7200 }];
  const draft = await getMyWeek(me, weekStart, db);
  expect(draft.tracked[0]).toMatchObject({ seconds: 3 * 3600, unassignedSeconds: 7200 });
  expect(draft.clientTime).toEqual(open);
  expect((await getMyWeek(reviewer(), weekStart, db)).clientTime).toBeUndefined();

  const line = { date: weekStart, projectId: projects[0]!, hours: 1, description: "Payroll" };
  const save = (version: number, submit: boolean, lines: WeekInput["lines"]) => saveMyWeek(me, { weekStart, version, submit, lines }, db);
  const saved = await save(0, false, [line]);
  expect(saved.clientTime).toEqual(open);
  await expect(save(saved.version, true, [line, { ...line, projectId: "", clientId, hours: 2 } as WeekInput["lines"][number]])).rejects.toThrow(ValidationError);
  const sent = await save(saved.version, true, [{ ...line, hours: 3 }]);
  expect(sent.clientTime).toBeUndefined();

  // Off one of the projects, its time still says whose it was.
  await rejectTimesheet(reviewer(), { id: sent.id!, version: sent.version }, "Please check the hours again.", db);
  await pool.query("delete from assignments where member_id = $1 and project_id = $2", [me.memberId, projects[0]]);
  expect((await getMyWeek(me, weekStart, db)).clientTime).toEqual([{ ...open[0], seconds: 3 * 3600 }]);
});
