import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import { clients, members, orgs, projects, weekChanges } from "../db/schema";
import { emptyTables, splitClientTime } from "../db/store";
import type { Org, Role, TimesheetStatus } from "../domain/model";
import { addDays, isoWeekday, timesheetDue } from "../domain/time";
import { hrs, shortDate, weekdayShort } from "../format";
import { AccessError, type Session } from "./access";
import { validDate, ValidationError } from "./catalog";

/** What the app calls work it can't describe. The project's name says more. */
const KIND_ONLY = /^(Document|Web activity|App activity)$/;

export type WeekLine = { date: string; projectId: string; clientId?: string; taskId?: string; hours: number; description: string };
export type WeekInput = { weekStart: string; version: number; submit: boolean; lines: WeekLine[] };
export type MyWeek = {
  name: string; orgName: string; role: Role; timeZone: string; workingDays: number[]; weekStart: string;
  /** Nobody is late any more. The desktop app may still read these. */
  due: number; late: boolean;
  id: string | null; version: number; status: TimesheetStatus; reviewNote: string | null; changeRequest?: string;
  projects: { id: string; name: string; code: string; clientId: string; clientName: string; billable: boolean; dates: string[]; /** What Odoo calls it, for finding it. */ otherName?: string; tasks?: { id: string; name: string; archived: boolean }[] }[];
  /** `projects` is what was recorded for each, so a week can say what rounding left out of its entries. */
  tracked: { date: string; seconds: number; unassignedSeconds: number; projects: { projectId: string; seconds: number }[] }[];
  /** Time on no project they can use, by the client it was for, while the week can still be changed. */
  clientTime?: { date: string; clientId: string; clientName: string; seconds: number }[];
  lines: WeekLine[];
};

type Snapshot = Omit<MyWeek, "tracked" | "due" | "late"> & {
  deadlineDay: number; deadlineTime: number;
  activity: { date: string; seconds: number; projectId: string | null; description: string | null }[];
};

export function getMyRole(session: Session, db: Db = appDb()): Promise<Role | null> {
  return asAdmin(db, session.memberId, async (tx) => {
    const [me] = await tx.select({ role: members.role }).from(members)
      .where(and(eq(members.id, session.memberId), eq(members.status, "active")));
    return me?.role ?? null;
  });
}

function checkMonday(day: string) {
  if (typeof day !== "string" || !validDate(day) || isoWeekday(day) !== 1) {
    throw new ValidationError({ form: "Choose a Monday to start the week." });
  }
}

/** What Odoo calls these projects. On the server's connection, because an employee's can't read projects: give it only ones this person was already shown. */
export async function odooNames(db: Db, ids: string[]) {
  const rows = ids.length ? await db.select({ id: projects.id, name: projects.odooName }).from(projects).where(and(inArray(projects.id, ids), isNotNull(projects.odooName))) : [];
  return new Map(rows.map((p) => [p.id, p.name!]));
}

async function withOdoo(db: Db, week: MyWeek): Promise<MyWeek> {
  const odoo = await odooNames(db, week.projects.map((p) => p.id));
  return odoo.size ? { ...week, projects: week.projects.map((p) => ({ ...p, ...(odoo.has(p.id) && { otherName: odoo.get(p.id) }) })) } : week;
}

async function read(tx: Tx, weekStart?: string): Promise<MyWeek> {
  const { rows } = await tx.execute<{ week: Snapshot | null; pins: string[] | null }>(sql`
    select app_my_week(${weekStart ?? null}::date) as week,
      (select client_ids from folder_choices where member_id = app_admin_id()) as pins`);
  if (!rows[0]?.week) throw new AccessError("You need an active work account to open your week.");
  const { activity, deadlineDay, deadlineTime, ...week } = rows[0].week;
  if (week.id && (week.status === "approved" || week.status === "submitted")) {
    const [request] = await tx.select({ reason: weekChanges.reason }).from(weekChanges).where(eq(weekChanges.timesheetId, week.id));
    if (request) week.changeRequest = request.reason;
  }
  const pins = new Set(rows[0].pins);
  if (pins.size) week.projects.sort((a, b) => Number(pins.has(b.clientId)) - Number(pins.has(a.clientId)));
  const multi = !week.id && week.projects.some((p) => (p.tasks?.filter((k) => !k.archived).length ?? 0) > 1);
  const evidence = multi ? (await tx.execute<{ day: string; project: string; task: string | null; seconds: number }>(
    sql`select * from app_my_task_seconds(${week.weekStart}::date)`,
  )).rows : [];
  const tracked: MyWeek["tracked"] = Array.from({ length: 7 }, (_, day) => ({ date: addDays(week.weekStart, day), seconds: 0, unassignedSeconds: 0, projects: [] }));
  for (const day of tracked) {
    const rows = activity.filter((a) => a.date === day.date);
    day.seconds = rows.reduce((n, a) => n + a.seconds, 0);
    // Projectless rollups include work matched to a client only.
    day.unassignedSeconds = rows.reduce((n, a) => a.projectId ? n : n + a.seconds, 0);
    day.projects = rows.flatMap(({ projectId, seconds }) => projectId ? [{ projectId, seconds }] : []).sort((a, b) => b.seconds - a.seconds || a.projectId.localeCompare(b.projectId));
    if (week.id) continue;

    // Round once per day, then award remaining quarters to the largest remainders.
    const assigned = day.projects.reduce((ms, p) => ms + Math.round(p.seconds * 1000), 0);
    const unit = Math.max(900_000, assigned / 96);
    let remaining = Math.min(96, Math.round(assigned / 900_000));
    const shares = rows.flatMap(({ projectId, description, seconds }) => {
      if (!projectId) return [];
      const ms = Math.round(seconds * 1000);
      const quarters = Math.floor(ms / unit);
      remaining -= quarters;
      return [{ projectId, description, quarters, remainder: ms - quarters * unit }];
    });
    shares.sort((a, b) => b.remainder - a.remainder || a.projectId.localeCompare(b.projectId));
    for (const share of shares) {
      const units = share.quarters + (remaining-- > 0 ? 1 : 0);
      if (!units) continue;
      const project = week.projects.find((p) => p.id === share.projectId);
      const tasks = project?.tasks?.filter((task) => !task.archived);
      if (tasks && tasks.length > 1) {
        const work = evidence.filter((e) => e.day === day.date && e.project === share.projectId);
        const seconds = work.reduce((n, e) => n + e.seconds, 0);
        const recorded = day.projects.find((p) => p.projectId === share.projectId)!.seconds;
        const names = new Map(tasks.map((k) => [k.id, k.name]));
        // A partial match must not assign the rest of the day to the wrong task.
        if (seconds && Math.abs(seconds - recorded) < 0.01 && work.every((e) => e.task && names.has(e.task))) {
          const portions = work.map((e) => ({ id: e.task!, exact: units * e.seconds / seconds }));
          let left = units - portions.reduce((n, p) => n + Math.floor(p.exact), 0);
          portions.sort((a, b) => b.exact % 1 - a.exact % 1 || a.id.localeCompare(b.id));
          for (const { id, exact } of portions) {
            const quarters = Math.floor(exact) + (left-- > 0 ? 1 : 0);
            if (quarters) week.lines.push({ date: day.date, projectId: share.projectId, taskId: id, hours: quarters / 4, description: names.get(id)! });
          }
          continue;
        }
      }
      week.lines.push({
        ...(tasks?.length === 1 && { taskId: tasks[0]!.id }),
        date: day.date, projectId: share.projectId, hours: units / 4,
        description: (!KIND_ONLY.test(share.description ?? "") && share.description) || project?.name || "",
      });
    }
  }
  const due = timesheetDue({ timeZone: week.timeZone, deadlineDay, deadlineTime }, week.weekStart);
  return { ...week, tracked, due, late: false };
}

/** Each entry whose hours differ, for the audit log, which shows the project's id as its name. */
function hourChanges(before: WeekLine[], after: WeekLine[]): string | null {
  const entries = new Map<string, { date: string; projectId: string; taskId?: string; from: number; to: number }>();
  const entry = ({ date, projectId, taskId }: WeekLine) => {
    const key = date + projectId + (taskId ?? "");
    return entries.get(key) ?? entries.set(key, { date, projectId, taskId, from: 0, to: 0 }).get(key)!;
  };
  for (const line of before) entry(line).from = line.hours;
  for (const line of after) entry(line).to = line.hours;
  return [...entries.values()].filter((e) => e.from !== e.to).sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => `${weekdayShort(e.date)} ${shortDate(e.date)}, ${e.projectId}${e.taskId ? ` · task ${e.taskId}` : ""}: ${hrs(e.from * 3600)} to ${hrs(e.to * 3600)}`).join("; ") || null;
}

/** A week without a saved sheet is a live draft. A saved sheet keeps the employee's edits as new blocks arrive. */
export async function getMyWeek(session: Session, weekStart?: string, db: Db = appDb()): Promise<MyWeek> {
  if (weekStart !== undefined) checkMonday(weekStart);
  return withClients(session, await withOdoo(db, await asAdmin(db, session.memberId, (tx) => read(tx, weekStart))), db);
}

/** Says whose time has no project, so a person choosing one never has to guess. */
async function withClients({ memberId }: Session, week: MyWeek, db: Db): Promise<MyWeek> {
  if ((week.status !== "draft" && week.status !== "rejected") || !week.tracked.some((d) => d.unassignedSeconds > 0)) return week;
  const from = week.weekStart, to = addDays(from, 6);
  const mine = await asAdmin(db, memberId, async (tx) => (await tx.execute<{ mine: {
    rollups: { date: string; projectId: string | null; seconds: number; coreSeconds: number; billableSeconds: number; idleSeconds: number }[];
    projects: { id: string; clientId: string; clientName: string }[];
  } | null }>(sql`select app_my_summary(${from}::date, ${to}::date) as mine`)).rows[0]?.mine);
  if (!mine) return week;
  const t = emptyTables();
  const names = new Map(mine.projects.map((p) => [p.clientId, p.clientName]));
  // Only their own blocks, on the server's connection, because an employee's can't read blocks.
  await db.transaction(async (tx) => {
    const [me] = await tx.select({ org: orgs }).from(members).innerJoin(orgs, eq(orgs.id, members.orgId)).where(eq(members.id, memberId));
    if (!me) return;
    t.dailyRollups = mine.rollups.map(({ projectId, ...r }) => ({ ...r, orgId: me.org.id, memberId, ...(projectId && { projectId }) }));
    await splitClientTime(tx, t, me.org as Org, from, to);
    const ids = [...new Set(t.dailyRollups.flatMap((r) => r.clientId ?? []))];
    if (ids.length) for (const c of await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.orgId, me.org.id), inArray(clients.id, ids)))) names.set(c.id, c.name);
  });
  const usable = new Set(week.projects.flatMap((p) => p.dates.map((date) => p.id + date)));
  const clientOf = new Map(mine.projects.map((p) => [p.id, p.clientId]));
  const time = new Map<string, NonNullable<MyWeek["clientTime"]>[number]>();
  for (const { date, projectId, clientId, seconds } of t.dailyRollups) {
    const id = projectId ? clientOf.get(projectId) : clientId;
    const clientName = id && names.get(id);
    if (!id || !clientName || seconds <= 0 || (projectId && usable.has(projectId + date))) continue;
    const row = time.get(date + id) ?? time.set(date + id, { date, clientId: id, clientName, seconds: 0 }).get(date + id)!;
    row.seconds += seconds;
  }
  return { ...week, clientTime: [...time.values()].sort((a, b) => a.date.localeCompare(b.date) || b.seconds - a.seconds || a.clientName.localeCompare(b.clientName)) };
}

export async function saveMyWeek(session: Session, input: WeekInput, db: Db = appDb()): Promise<MyWeek> {
  if (!input || Object.keys(input).some((key) => !["weekStart", "version", "submit", "lines"].includes(key)) ||
      !Number.isInteger(input.version) || input.version < 0 || input.version > 2147483647 ||
      typeof input.submit !== "boolean" || !Array.isArray(input.lines) || input.lines.length > 7 * 96) {
    throw new ValidationError({ form: "Check your week and try again." });
  }
  const { weekStart, submit, version } = input;
  checkMonday(weekStart);
  if (submit && !input.lines.length) throw new ValidationError({ form: "Add time to a project before submitting your week." });
  const lines = input.lines.map((line) => {
    if (!line || Object.keys(line).some((key) => !["date", "projectId", "taskId", "hours", "description"].includes(key)) ||
        typeof line.date !== "string" || !validDate(line.date) || typeof line.projectId !== "string" ||
        !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(line.projectId)) {
      throw new ValidationError({ form: "Choose a project and a date in this week." });
    }
    if (line.taskId !== undefined && (typeof line.taskId !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(line.taskId))) {
      throw new ValidationError({ form: "Choose a task on this project." });
    }
    if (typeof line.hours !== "number" || line.hours <= 0 || line.hours > 24 || !Number.isInteger(line.hours * 4)) {
      throw new ValidationError({ form: "Enter hours in 15-minute steps, up to 24 hours per day." });
    }
    if (typeof line.description !== "string" || line.description.trim().length > 2000 || line.description.includes("\0")) {
      throw new ValidationError({ form: "Keep each description to 2,000 characters or fewer." });
    }
    return { ...line, ...(line.taskId && { taskId: line.taskId.toLowerCase() }), projectId: line.projectId.toLowerCase(), description: line.description.trim() };
  });
  const saved = await asAdmin(db, session.memberId, async (tx) => {
    const changes = hourChanges((await read(tx, weekStart)).lines, lines);
    const { rows } = await tx.execute<{ result: string }>(sql`
      select app_save_my_week(${weekStart}::date, ${version}, ${submit}, ${JSON.stringify(lines)}::jsonb, ${changes}) as result`);
    switch (rows[0]?.result) {
      case "ok": return read(tx, weekStart);
      case "denied": throw new AccessError("You need an active work account to save your week.");
      case "changed": throw new ValidationError({ form: "This week changed since you opened it. Reload before saving." });
      case "invalid_task": throw new ValidationError({ form: "Choose a current task on each project that has tasks. Reload if the list changed." });
      case "locked": throw new ValidationError({ form: "This week is already submitted or approved and can’t be edited." });
      default: throw new ValidationError({ form: "Use one entry per assigned project and task each day, up to 24 hours a day." });
    }
  });
  return withClients(session, await withOdoo(db, saved), db);
}
