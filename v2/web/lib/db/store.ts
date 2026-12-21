import { and, desc, eq, getTableColumns, gte, inArray, lt, lte, sql } from "drizzle-orm";
import { alias, type PgColumn, type PgTable } from "drizzle-orm/pg-core";
import type { Block, Tables, Timesheet } from "../domain/model";
import type { Db, Tx } from "./client";
import * as s from "./schema";

const BATCH = 1000;
const opt = <T>(v: T | null) => v ?? undefined;
const ms = (d: Date | string | null) => (typeof d === "string" ? Date.parse(d) : d?.getTime());
const date = (x: number | undefined) => (x === undefined ? null : new Date(x));

export function emptyTables(): Tables {
  return { orgs: [], members: [], teams: [], teamMembers: [], devices: [], clients: [], clientAssignments: [], projects: [], assignments: [], blocks: [], dailyRollups: [], timesheets: [], timesheetLines: [], leave: [], auditLog: [] };
}

async function insertAll<T>(rows: T[], insert: (batch: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += BATCH) await insert(rows.slice(i, i + BATCH));
}

/** Replaces every org's data with these tables, once check passes in the same transaction. Used by the dev seed and the tests, never by the app. */
export async function replaceAll(db: Db, t: Tables, check?: (tx: Tx) => Promise<void>) {
  await db.transaction(async (tx) => {
    await check?.(tx);
    await tx.execute(sql`truncate orgs cascade`);
    await insertAll(t.orgs, (b) => tx.insert(s.orgs).values(b));
    await insertAll(t.members, (b) => tx.insert(s.members).values(b));
    await insertAll(t.teams, (b) => tx.insert(s.teams).values(b));
    await insertAll(t.teamMembers, (b) => tx.insert(s.teamMembers).values(b));
    await insertAll(t.devices, (b) => tx.insert(s.devices).values(b.map((d) => ({ ...d, lastSeenAt: new Date(d.lastSeenAt) }))));
    await insertAll(t.clients, (b) => tx.insert(s.clients).values(b.map((x) => ({ ...x, archivedAt: date(x.archivedAt) }))));
    await insertAll(t.clientAssignments, (b) => tx.insert(s.clientAssignments).values(b));
    await insertAll(t.projects, (b) => tx.insert(s.projects).values(b.map((x) => ({ ...x, archivedAt: date(x.archivedAt) }))));
    await insertAll(t.assignments, (b) => tx.insert(s.assignments).values(b));
    await insertAll(t.blocks, (b) => tx.insert(s.blocks).values(b.map((x) => ({ ...x, start: new Date(x.start), end: new Date(x.end) }))));
    await insertAll(t.dailyRollups, (b) => tx.insert(s.dailyRollups).values(b));
    // Lines can't go into an approved timesheet, so approved ones arrive as submitted and are approved once their lines are in.
    await insertAll(t.timesheets, (b) =>
      tx.insert(s.timesheets).values(
        b.map((x) => ({
          ...x,
          status: x.status === "approved" ? ("submitted" as const) : x.status,
          submittedAt: x.submittedAt ? new Date(x.submittedAt) : null,
          approvedAt: x.approvedAt ? new Date(x.approvedAt) : null,
        })),
      ),
    );
    await insertAll(t.timesheetLines, (b) => tx.insert(s.timesheetLines).values(b));
    const approved = t.timesheets.filter((x) => x.status === "approved").map((x) => x.id);
    await insertAll(approved, (b) => tx.update(s.timesheets).set({ status: "approved" }).where(inArray(s.timesheets.id, b)));
    await insertAll(t.leave, (b) => tx.insert(s.leave).values(b));
    await insertAll(t.auditLog, (b) => tx.insert(s.auditLog).values(b.map((x) => ({ ...x, at: new Date(x.at) }))));
  });
}

/** The admin's org with its people, teams, clients and projects, as row-level security lets the admin see them. */
export async function loadOrg(tx: Tx, adminId: string): Promise<Tables> {
  const t = emptyTables();
  const viewer = alias(s.members, "viewer");
  // Aggregate each relation separately so a single round trip doesn't multiply people by projects.
  function rows<T extends PgTable>(table: T, org: PgColumn) {
    type Row = T["$inferSelect"];
    type JsonRow = { [K in keyof Row]: Row[K] extends Date | null ? string | null : Row[K] };
    const fields = Object.entries(getTableColumns(table)).map(([key, column]) => sql`${column} as ${sql.identifier(key)}`);
    return sql<JsonRow[]>`(select coalesce(json_agg(r), '[]') from (
      select ${sql.join(fields, sql`, `)} from ${table} where ${eq(org, viewer.orgId)}
    ) r)`;
  }
  const [data] = await tx.select({
    orgs: rows(s.orgs, s.orgs.id), members: rows(s.members, s.members.orgId),
    teams: rows(s.teams, s.teams.orgId), links: rows(s.teamMembers, s.teamMembers.orgId),
    clients: rows(s.clients, s.clients.orgId), projects: rows(s.projects, s.projects.orgId),
  }).from(viewer).where(eq(viewer.id, adminId));
  if (!data) return t;
  const { members, teams, links, clients, projects } = data;
  t.orgs = data.orgs;
  t.members = members.map((m) => ({ ...m, adminScope: opt(m.adminScope) }));
  t.teams = teams;
  t.teamMembers = links;
  t.clients = clients.map((c) => ({ ...c, archivedAt: ms(c.archivedAt) }));
  t.projects = projects.map((p) => ({ ...p, odooId: opt(p.odooId), archivedAt: ms(p.archivedAt) }));
  return t;
}

export async function loadClientAssignments(tx: Tx, t: Tables, orgId: string) {
  t.clientAssignments = await tx.select().from(s.clientAssignments).where(eq(s.clientAssignments.orgId, orgId));
}

export async function loadAssignments(tx: Tx, t: Tables, orgId: string) {
  const rows = await tx.select().from(s.assignments).where(eq(s.assignments.orgId, orgId));
  t.assignments = rows.map((a) => ({ ...a, memberId: opt(a.memberId), teamId: opt(a.teamId), startsAt: opt(a.startsAt), endsAt: opt(a.endsAt) }));
}

export async function loadRollups(tx: Tx, t: Tables, orgId: string, from: string, to: string, memberIds: string[]) {
  if (!memberIds.length) return;
  const rows = await tx
    .select()
    .from(s.dailyRollups)
    .where(and(eq(s.dailyRollups.orgId, orgId), gte(s.dailyRollups.date, from), lte(s.dailyRollups.date, to), inArray(s.dailyRollups.memberId, memberIds)));
  t.dailyRollups.push(...rows.map((r) => ({ ...r, projectId: opt(r.projectId) })));
}

export async function loadDevices(tx: Tx, t: Tables, orgId: string, seenSince: number, memberIds: string[]) {
  if (!memberIds.length) return;
  const rows = await tx
    .select()
    .from(s.devices)
    .where(and(eq(s.devices.orgId, orgId), gte(s.devices.lastSeenAt, new Date(seenSince)), inArray(s.devices.memberId, memberIds)));
  t.devices = rows.map((d) => ({ ...d, lastSeenAt: d.lastSeenAt.getTime() }));
}

export async function loadBlocks(tx: Tx, t: Tables, orgId: string, from: number, to: number, memberIds: string[]) {
  if (!memberIds.length) return;
  const rows = await tx
    .select()
    .from(s.blocks)
    .where(
      and(
        eq(s.blocks.orgId, orgId),
        inArray(s.blocks.memberId, memberIds),
        gte(s.blocks.start, new Date(from)),
        lt(s.blocks.start, new Date(to)),
        eq(s.blocks.deleted, false),
      ),
    )
    .orderBy(s.blocks.start);
  t.blocks = rows.map(
    (b): Block => ({
      ...b,
      start: b.start.getTime(),
      end: b.end.getTime(),
      label: opt(b.label),
      summary: opt(b.summary),
      app: opt(b.app),
      title: opt(b.title),
      siteDomain: opt(b.siteDomain),
      clientId: opt(b.clientId),
      projectId: opt(b.projectId),
      confidence: opt(b.confidence),
      attribution: opt(b.attribution),
      evidence: opt(b.evidence),
    }),
  );
}

const sheet = (x: typeof s.timesheets.$inferSelect): Timesheet => ({
  ...x,
  submittedAt: ms(x.submittedAt),
  approvedAt: ms(x.approvedAt),
  approvedBy: opt(x.approvedBy),
  reviewNote: opt(x.reviewNote),
});

export async function loadTimesheets(tx: Tx, t: Tables, orgId: string, weekStart: string, memberIds: string[] | null, withLines: boolean) {
  if (memberIds?.length === 0) return;
  const rows = await tx
    .select()
    .from(s.timesheets)
    .where(and(eq(s.timesheets.orgId, orgId), eq(s.timesheets.weekStart, weekStart), memberIds ? inArray(s.timesheets.memberId, memberIds) : undefined));
  t.timesheets = rows.map(sheet);
  if (withLines && rows.length) {
    t.timesheetLines = await tx.select().from(s.timesheetLines).where(inArray(s.timesheetLines.timesheetId, rows.map((x) => x.id)));
  }
}

export async function loadTimesheet(tx: Tx, t: Tables, orgId: string, id: string) {
  const rows = await tx.select().from(s.timesheets).where(and(eq(s.timesheets.orgId, orgId), eq(s.timesheets.id, id)));
  t.timesheets = rows.map(sheet);
  if (rows.length) t.timesheetLines = await tx.select().from(s.timesheetLines).where(eq(s.timesheetLines.timesheetId, id));
}

/** Each person's first day with any activity, so attendance doesn't count the days before they had Daylens. */
export async function loadFirstDays(tx: Tx, orgId: string, memberIds: string[]) {
  if (!memberIds.length) return new Map<string, string>();
  const rows = await tx
    .select({ memberId: s.dailyRollups.memberId, first: sql<string>`min(${s.dailyRollups.date})::text` })
    .from(s.dailyRollups)
    .where(and(eq(s.dailyRollups.orgId, orgId), inArray(s.dailyRollups.memberId, memberIds)))
    .groupBy(s.dailyRollups.memberId);
  return new Map(rows.map((r) => [r.memberId, r.first]));
}

/** Leave overlapping the range, for the people given. */
export async function loadLeave(tx: Tx, t: Tables, orgId: string, from: string, to: string, memberIds: string[]) {
  if (!memberIds.length) return;
  t.leave = await tx
    .select()
    .from(s.leave)
    .where(and(eq(s.leave.orgId, orgId), lte(s.leave.startsOn, to), gte(s.leave.endsOn, from), inArray(s.leave.memberId, memberIds)));
}

/** Submitted timesheets per week, for the people given: what's waiting for the admin. */
export async function loadWaiting(tx: Tx, orgId: string, memberIds: string[] | null) {
  if (memberIds?.length === 0) return [];
  return tx
    .select({ weekStart: s.timesheets.weekStart, count: sql<number>`count(*)::int` })
    .from(s.timesheets)
    .where(and(eq(s.timesheets.orgId, orgId), eq(s.timesheets.status, "submitted"), memberIds ? inArray(s.timesheets.memberId, memberIds) : undefined))
    .groupBy(s.timesheets.weekStart)
    .orderBy(s.timesheets.weekStart);
}

/** The newest send-back or reopen of a timesheet, for who did it and when. */
export async function loadLastReview(tx: Tx, orgId: string, timesheetId: string) {
  const [row] = await tx
    .select({ action: s.auditLog.action, actorId: s.auditLog.actorId, at: s.auditLog.at })
    .from(s.auditLog)
    .where(and(eq(s.auditLog.orgId, orgId), eq(s.auditLog.target, `timesheet:${timesheetId}`), inArray(s.auditLog.action, ["timesheet.rejected", "timesheet.reopened"])))
    .orderBy(desc(s.auditLog.at))
    .limit(1);
  return row ? { action: row.action, actorId: row.actorId, at: row.at.getTime() } : null;
}
