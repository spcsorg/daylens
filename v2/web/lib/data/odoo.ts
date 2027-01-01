import { and, eq, inArray, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import { loadOrg, loadTimesheets } from "../db/store";
import { addDays, mondayOf } from "../domain/time";
import { KeyError, openKey, sealKey } from "../odoo-key";
import { membersInScope, requireAdmin, requirePower, type Session } from "./access";
import { asWriter, audit, ValidationError, type Fields } from "./catalog";
import { requireOwner } from "./settings";

/**
 * Approved timesheets go to Odoo as timesheet lines (account.analytic.line) over Odoo's JSON-RPC API (FR-41).
 * Projects match by the code on their analytic account, people by work email. Odoo's own error text reaches the screen.
 */

export type OdooInput = { url: string; database: string; login: string; apiKey: string };
type Login = OdooInput;
export type Call = (model: string, method: string, args: unknown[], kwargs?: Record<string, unknown>) => Promise<unknown>;

export async function connect(login: Login): Promise<{ call: Call; uid: number }> {
  async function rpc(service: string, method: string, args: unknown[]) {
    let res: Response;
    try {
      res = await fetch(login.url + "/jsonrpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "call", params: { service, method, args }, id: 1 }),
        signal: AbortSignal.timeout(30_000),
        redirect: "manual",
      });
    } catch (e) {
      throw new ValidationError({ form: `Couldn’t reach Odoo at ${login.url}: ${(e as Error).message}` });
    }
    if (res.status >= 300 && res.status < 400) {
      const to = new URL(res.headers.get("location") ?? "", login.url + "/jsonrpc").href;
      throw new ValidationError({ form: `Odoo at ${login.url} redirects to ${to}, so Daylens didn’t send the key there. Check the address.` });
    }
    const body = (await res.json().catch(() => null)) as { result?: unknown; error?: { message?: string; data?: { message?: string } } } | null;
    if (!res.ok || !body) throw new ValidationError({ form: `Odoo at ${login.url} answered ${res.status} ${res.statusText}.` });
    if (body.error) throw new ValidationError({ form: `Odoo said: ${body.error.data?.message || body.error.message}` });
    return body.result;
  }
  const uid = await rpc("common", "authenticate", [login.database, login.login, login.apiKey, {}]);
  if (typeof uid !== "number") throw new ValidationError({ form: `Odoo didn’t accept that login and API key for the database ${login.database}.` });
  return { uid, call: (model, method, args, kwargs = {}) => rpc("object", "execute_kw", [login.database, uid, login.apiKey, model, method, args, kwargs]) };
}

/** Read by the server's own connection: the app role can't select the key. */
export async function apiKey(db: Db, orgId: string) {
  const [row] = await db.select({ url: s.odooConnections.url, apiKey: s.odooConnections.apiKey }).from(s.odooConnections).where(eq(s.odooConnections.orgId, orgId));
  return row ? openSaved(row, orgId) : null;
}

export const openSaved = (row: { url: string; apiKey: string }, orgId: string) => usable(() => openKey(row.apiKey, orgId, row.url));

/** A missing or changed ODOO_KEY_SECRET reaches the screen as a message for whoever runs the server. */
function usable<T>(fn: () => T) {
  try {
    return fn();
  } catch (e) {
    throw e instanceof KeyError ? new ValidationError({ form: e.message }) : e;
  }
}

export const fields = { url: s.odooConnections.url, database: s.odooConnections.database, login: s.odooConnections.login };

/** The connection without its API key, for Settings. Admins see it; only owners change it. */
export function getOdoo(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const access = requireAdmin(await loadOrg(tx, session.memberId, "people"), session);
    const [row] = await tx.select(fields).from(s.odooConnections).where(eq(s.odooConnections.orgId, access.org.id));
    return row ?? null;
  });
}

function checkInput(input: OdooInput) {
  const errors: Fields = {};
  const url = URL.parse(input.url.trim());
  const host = url?.hostname.replace(/\.$/, "") ?? "";
  const loopback = host === "localhost" || host === "[::1]" || /^127(\.\d+){3}$/.test(host);
  const own = loopback || host.endsWith(".localhost") || host.startsWith("[::ffff:7f") || ["0.0.0.0", "[::]"].includes(host);
  if (!url || url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && loopback))) {
    errors.url = "Enter your Odoo address, starting with https://.";
  } else if (own && URL.parse(process.env.DAYLENS_WEB_URL ?? "")?.protocol === "https:") {
    // Only the local Windows dashboard runs on the same machine as an Odoo it may use; a hosted one would be calling itself.
    errors.url = "Daylens can’t call an Odoo on its own server. Enter your Odoo’s https:// address.";
  }
  const database = input.database.trim();
  const login = input.login.trim();
  if (!database || database.length > 200) errors.database = "Enter the Odoo database name.";
  if (!login || login.length > 200) errors.login = "Enter the Odoo user that owns the API key.";
  if (input.apiKey.length > 500) errors.apiKey = "That API key is too long.";
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { url: url!.origin + url!.pathname.replace(/\/+$/, ""), database, login, apiKey: input.apiKey.trim() };
}

/** Saves the connection once Odoo accepts it. An empty API key keeps the saved one. */
export async function saveOdoo(session: Session, input: OdooInput, db: Db = appDb()) {
  const next = checkInput(input);
  async function checkDestination(tx: Tx, orgId: string, current?: Pick<OdooInput, "url" | "database">) {
    if (current?.url === next.url && current.database === next.database) return;
    const [sent] = await tx.select({ id: s.odooLines.odooId }).from(s.odooLines).where(eq(s.odooLines.orgId, orgId)).limit(1);
    const [mapped] = await tx.select({ id: s.projects.id }).from(s.projects).where(and(eq(s.projects.orgId, orgId), sql`${s.projects.odooId} is not null`)).limit(1);
    if (mapped) throw new ValidationError({ form: "Projects are linked to this Odoo. Keep the same Odoo address and database." });
    if (sent) throw new ValidationError({ form: "Odoo may already have timesheets. Keep the same Odoo address and database." });
  }
  const { orgId, old } = await asWriter(session, db, async (tx, _t, access) => {
    requireOwner(access);
    const [row] = await tx.select(fields).from(s.odooConnections).where(eq(s.odooConnections.orgId, access.org.id));
    await checkDestination(tx, access.org.id, row);
    return { orgId: access.org.id, old: row ?? null };
  });
  const key = next.apiKey || (old?.url === next.url ? await apiKey(db, orgId) : null);
  if (!key) throw new ValidationError({ apiKey: old ? "Paste the API key again to use a new address." : "Paste the API key from your Odoo user’s Account Security tab." });
  const sealed = usable(() => sealKey(key, orgId, next.url));
  await connect({ ...next, apiKey: key });
  await asWriter(session, db, async (tx, _t, access) => {
    requireOwner(access);
    const [send] = (await tx.execute(sql`select pg_try_advisory_xact_lock(hashtextextended('odoo:' || ${access.org.id}::text, 0)) as locked`)).rows;
    if (!send?.locked) throw new ValidationError({ form: "Someone is already sending to Odoo. Try again once it’s done." });
    // Read again under a lock: another owner, or a run bringing in leave, may have been here since.
    const [old] = await tx.select(fields).from(s.odooConnections).where(eq(s.odooConnections.orgId, access.org.id)).for("update");
    await checkDestination(tx, access.org.id, old);
    const changes = [
      old?.url !== next.url && `address ${next.url}`,
      old?.database !== next.database && `database ${next.database}`,
      old?.login !== next.login && `login ${next.login}`,
      next.apiKey && "a new API key",
    ].filter(Boolean);
    if (!changes.length) return;
    await tx.insert(s.odooConnections).values({ orgId: access.org.id, ...next, apiKey: sealed })
      .onConflictDoUpdate({ target: s.odooConnections.orgId, set: { url: next.url, database: next.database, login: next.login, apiKey: sealed } });
    // Another Odoo numbers its leave afresh. What's here stays, and the next sync takes it up again by its dates.
    if (old && (old.url !== next.url || old.database !== next.database)) await tx.update(s.leave).set({ odooId: null, odooUnsure: false }).where(eq(s.leave.orgId, access.org.id));
    await audit(tx, access, "org.odoo_changed", `org:${access.org.id}`, changes.join("; "));
  });
}

export const m2o = (v: unknown) => (Array.isArray(v) ? v[0] : v) as number;

export type OdooResult = { sent: { name: string; lines: number }[]; skipped: { name: string; reason: string }[] };

/** Sends the week's approved timesheets in the admin's scope. Sending again updates what's in Odoo instead of duplicating it. */
export function sendToOdoo(session: Session, args: { weekStart: string; teamId?: string }, db: Db = appDb()): Promise<OdooResult> {
  return withOdooLock(session, db, () => send(session, args, db));
}

export function withOdooLock<T>(session: Session, db: Db, run: () => Promise<T>) {
  return db.transaction(async (lock) => {
    const [row] = (await lock.execute(sql`select pg_try_advisory_xact_lock(hashtextextended('odoo:' || org_id::text, 0)) as locked from members where id = ${session.memberId}`)).rows;
    if (row && !row.locked) throw new ValidationError({ form: "Someone is already sending to Odoo. Try again once it’s done." });
    return run();
  });
}

async function send(session: Session, args: { weekStart: string; teamId?: string }, db: Db): Promise<OdooResult> {
  const plan = await asWriter(session, db, async (tx, t, access) => {
    requirePower(access, "export");
    requirePower(access, "approve");
    if (mondayOf(args.weekStart) !== args.weekStart) throw new ValidationError({ form: "Choose a Monday to start the week." });
    const [conn] = await tx.select(fields).from(s.odooConnections).where(eq(s.odooConnections.orgId, access.org.id));
    if (!conn) throw new ValidationError({ form: "Connect Odoo in Settings first." });
    await loadTimesheets(tx, t, access.org.id, args.weekStart, membersInScope(t, access, args.teamId, true).map((m) => m.id), true);
    const approved = t.timesheets.filter((x) => x.status === "approved");
    const pending = approved.length ? await tx.select({ id: s.timesheets.id }).from(s.timesheets)
      .where(and(inArray(s.timesheets.id, approved.map((sheet) => sheet.id)), sql`app_week_change_pending(${s.timesheets.id})`)) : [];
    const waiting = new Set(pending.map((x) => x.id));
    const skipped = approved.filter((x) => waiting.has(x.id)).map((x) => ({
      name: t.members.find((m) => m.id === x.memberId)!.name, reason: "Waiting for a requested change.",
    }));
    const taskIds = [...new Set(t.timesheetLines.flatMap((l) => l.taskId ? [l.taskId] : []))];
    const mappings = taskIds.length ? await tx.select().from(s.projectTasks).where(and(eq(s.projectTasks.orgId, access.org.id), inArray(s.projectTasks.id, taskIds))) : [];
    const mapped = new Map(mappings.map((k) => [k.id, k.odooId]));
    const projectIds = t.projects.flatMap((p) => p.odooId ? [p.odooId] : []);
    if (new Set(projectIds).size !== projectIds.length) throw new ValidationError({ form: "More than one project links to the same Odoo project. Check the links before sending." });
    const sheets = approved.filter((x) => !waiting.has(x.id)).map((x) => {
      const m = t.members.find((y) => y.id === x.memberId)!;
      const lines = t.timesheetLines.filter((l) => l.timesheetId === x.id).map((l) => ({ ...l, taskKey: l.taskId ?? "", odooTask: l.taskId ? mapped.get(l.taskId) : null, project: t.projects.find((p) => p.id === l.projectId)! }));
      return { id: x.id, name: m.name, email: m.email, lines };
    }).sort((a, b) => a.name.localeCompare(b.name));
    const ids = sheets.map((x) => x.id);
    const sent = ids.length ? await tx.select().from(s.odooLines).where(inArray(s.odooLines.timesheetId, ids)) : [];
    return { orgId: access.org.id, conn, sheets, sent, skipped };
  }, "snapshot");
  const result: OdooResult = { sent: [], skipped: plan.skipped };
  if (!plan.sheets.length) return result;
  const key = await apiKey(db, plan.orgId);
  if (!key) throw new ValidationError({ form: "Connect Odoo in Settings first." });
  const { call } = await connect({ ...plan.conn, apiKey: key });

  // Odoo 18 renamed project.project's analytic_account_id to account_id.
  const lines = plan.sheets.flatMap((x) => x.lines);
  const codes = [...new Set(lines.filter((l) => !l.project.odooId).map((l) => l.project.code))];
  const accounts = await call("account.analytic.account", "search_read", [[["code", "in", codes]]], { fields: ["id", "code"] }) as { id: number; code: string }[];
  const field = "account_id" in (await call("project.project", "fields_get", [], { attributes: ["type"] }) as object) ? "account_id" : "analytic_account_id";
  const projects = await call("project.project", "search_read", [[[field, "in", accounts.map((a) => a.id)]]], { fields: ["id", field] }) as Record<string, unknown>[];
  const projectByCode = new Map<string, number | null>();
  const accountCodes = new Map(accounts.map((a) => [a.id, a.code]));
  for (const project of projects) {
    const code = accountCodes.get(m2o(project[field]));
    if (code !== undefined) projectByCode.set(code, projectByCode.has(code) ? null : project.id as number);
  }
  const pinned = [...new Set(lines.flatMap((l) => l.project.odooId ? [l.project.odooId] : []))];
  if (pinned.length) {
    const active = await call("project.project", "search_read", [[["id", "in", pinned]]], { fields: ["id"] }) as { id: number }[];
    for (const { project } of lines) {
      if (!project.odooId) continue;
      projectByCode.delete(project.code);
      if (active.some((p) => p.id === project.odooId)) projectByCode.set(project.code, project.odooId);
    }
  }
  const projectsWithTasks = [...new Set(lines.filter((l) => l.taskId).map((l) => projectByCode.get(l.project.code)).filter(Boolean))];
  const tasks = projectsWithTasks.length ? await call("project.task", "search_read", [[["project_id", "in", projectsWithTasks]]],
    { fields: ["id", "project_id", "name"] }) as { id: number; name: string; project_id: [number, string] }[] : [];
  const taskById = new Map<string, number>();
  for (const line of lines) {
    if (!line.taskId) continue;
    const matches = tasks.filter((k) => m2o(k.project_id) === projectByCode.get(line.project.code) &&
      (line.odooTask ? k.id === line.odooTask : k.name.trim().toLowerCase() === line.taskName?.trim().toLowerCase()));
    if (matches.length === 1) taskById.set(line.taskId, matches[0]!.id);
  }
  const emails = [...new Set(plan.sheets.map((x) => x.email))];
  const domain = [...emails.slice(1).map(() => "|"), ...emails.map((e) => ["work_email", "=ilike", e])];
  const employees = await call("hr.employee", "search_read", [domain], { fields: ["id", "work_email", "active"], context: { active_test: false } }) as { id: number; work_email: string; active: boolean }[];
  const employeeByEmail = new Map<string, number | null>();
  for (const employee of employees) {
    if (!employee.active) continue;
    const email = String(employee.work_email).toLowerCase();
    employeeByEmail.set(email, employeeByEmail.has(email) ? null : employee.id);
  }
  const recorded = new Set(plan.sent.flatMap((r) => r.odooId === null ? [] : [r.odooId]));
  const days = Array.from({ length: 7 }, (_, i) => addDays(args.weekStart, i));
  const unconfirmed = { form: "Odoo didn’t confirm the timesheet line. Try again." };
  const lineId = (id: unknown): id is number => typeof id === "number" && Number.isInteger(id) && id > 0;
  // An employee can be archived and replaced between a lost reply and the retry.
  const ids = ["id", "in", [...recorded]];
  type Identity = { date: string; projectId: string; taskKey: string };
  const same = (a: Identity, b: Identity) => a.date === b.date && a.projectId === b.projectId && a.taskKey === b.taskKey;
  const removedPending = plan.sent.some((r) => r.odooId === null && !plan.sheets.find((sheet) => sheet.id === r.timesheetId)
    ?.lines.some((line) => same(r, line)));
  const search = removedPending ? ["|", ids, ["date", "in", days]] : [ids];
  const found = await call("account.analytic.line", "search", [search]);
  if (!Array.isArray(found) || !found.every(lineId)) throw new ValidationError(unconfirmed);
  const alive = new Set(found);
  // A line can be removed from the sheet after Odoo accepted it but before its ID reached Daylens.
  const unknown = [...alive].filter((id) => !recorded.has(id));
  const external = unknown.length ? await call("account.analytic.line", "get_external_id", [unknown]) as Record<number, string> : {};
  if (unknown.some((id) => typeof external?.[id] !== "string")) throw new ValidationError(unconfirmed);

  const record = (fn: Parameters<typeof asWriter>[2]) => asWriter(session, db, fn);
  for (const sheet of plan.sheets) {
    const employee = employeeByEmail.get(sheet.email.toLowerCase());
    const missing = sheet.lines.find((l) => !projectByCode.get(l.project.code));
    const archived = !employee && employees.some((e) => String(e.work_email).toLowerCase() === sheet.email.toLowerCase());
    if (employee === null) result.skipped.push({ name: sheet.name, reason: `Multiple active employees in Odoo use ${sheet.email}.` });
    else if (archived) result.skipped.push({ name: sheet.name, reason: `The employee with the work email ${sheet.email} is archived in Odoo.` });
    else if (!employee) result.skipped.push({ name: sheet.name, reason: `Odoo has no employee with the work email ${sheet.email}.` });
    else if (missing && projectByCode.has(missing.project.code)) result.skipped.push({ name: sheet.name, reason: `Multiple projects in Odoo use the code ${missing.project.code}.` });
    else if (missing) result.skipped.push({ name: sheet.name, reason: `Odoo has no project with the code ${missing.project.code}.` });
    if (!employee || missing) continue;
    const missingTask = sheet.lines.find((l) => l.taskId && !taskById.has(l.taskId));
    if (missingTask) {
      result.skipped.push({ name: sheet.name, reason: `Check the task “${missingTask.taskName}” in ${missingTask.project.name}. Odoo needs one active match in that project.` });
      continue;
    }
    const before = plan.sent.filter((r) => r.timesheetId === sheet.id);
    const prefix = `__import__.daylens_${sheet.id}_`;
    const externalId = (line: Identity) => `${prefix}${line.date}_${line.projectId}${line.taskKey ? "_" + line.taskKey : ""}`;
    for (const line of sheet.lines) {
      const task = line.taskId ? taskById.get(line.taskId) : undefined;
      const vals = { ...(task ? { task_id: task } : {}), date: line.date, unit_amount: line.hours, name: line.description || line.project.name, project_id: projectByCode.get(line.project.code), employee_id: employee };
      const known = before.find((r) => same(r, line));
      if (known?.odooId && alive.has(known.odooId)) {
        if (await call("account.analytic.line", "write", [[known.odooId], vals]) !== true) throw new ValidationError(unconfirmed);
        continue;
      }
      const remember = (odooId: number | null) => record((tx, _t, access) => tx.insert(s.odooLines)
        .values({ orgId: access.org.id, timesheetId: sheet.id, date: line.date, projectId: line.projectId, taskKey: line.taskKey, odooId })
        .onConflictDoUpdate({ target: [s.odooLines.timesheetId, s.odooLines.date, s.odooLines.projectId, s.odooLines.taskKey], set: { odooId } }));
      // Pin this exact line and destination before a first reply can be lost.
      if (known?.odooId !== null) await remember(null);
      // Odoo imports the same external ID as an update, even if the previous reply was lost.
      const imported = await call("account.analytic.line", "load", [
        ["id", "date", "unit_amount", "name", "project_id/.id", "employee_id/.id", ...(task ? ["task_id/.id"] : [])],
        [[externalId(line), vals.date, String(vals.unit_amount), vals.name, String(vals.project_id), String(employee), ...(task ? [String(task)] : [])]],
      ]) as { ids: number[] | false; messages: { type: string; message: string }[] };
      const error = imported?.messages?.find((m) => m.type === "error");
      if (error) {
        // An explicit refusal of the first attempt leaves no remote line. An earlier lost reply still may have.
        if (!known && imported.ids === false) await record((tx) => tx.delete(s.odooLines).where(and(eq(s.odooLines.timesheetId, sheet.id),
          eq(s.odooLines.date, line.date), eq(s.odooLines.projectId, line.projectId), eq(s.odooLines.taskKey, line.taskKey), sql`${s.odooLines.odooId} is null`)));
        throw new ValidationError({ form: `Odoo said: ${error.message}` });
      }
      const odooId = Array.isArray(imported?.ids) && imported.ids.length === 1 && imported.ids[0];
      if (!lineId(odooId)) throw new ValidationError(unconfirmed);
      await remember(odooId);
    }
    const removed = before.filter((r) => !sheet.lines.some((l) => same(r, l)));
    const stale = removed.flatMap((r) => r.odooId === null
      ? unknown.filter((id) => external[id] === externalId(r))
      : alive.has(r.odooId) ? [r.odooId] : []);
    if (stale.length && await call("account.analytic.line", "unlink", [stale]) !== true) throw new ValidationError(unconfirmed);
    await record(async (tx, _t, access) => {
      for (const r of removed) {
        await tx.delete(s.odooLines).where(and(eq(s.odooLines.timesheetId, sheet.id), eq(s.odooLines.date, r.date), eq(s.odooLines.projectId, r.projectId), eq(s.odooLines.taskKey, r.taskKey)));
      }
      await audit(tx, access, "timesheet.sent_to_odoo", `timesheet:${sheet.id}`, `${sheet.lines.length} lines to ${plan.conn.url}`);
    });
    result.sent.push({ name: sheet.name, lines: sheet.lines.length });
  }
  return result;
}
