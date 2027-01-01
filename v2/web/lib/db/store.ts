import { and, desc, eq, getTableColumns, gt, gte, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { alias, type PgColumn, type PgTable } from "drizzle-orm/pg-core";
import type { Block, Leave, Org, Tables, Timesheet } from "../domain/model";
import { addDays, atLocalTime, datesBetween, DAY_MS, dayStart, isoWeekday } from "../domain/time";
import type { Db, Tx } from "./client";
import * as s from "./schema";

const BATCH = 1000;
const opt = <T>(v: T | null) => v ?? undefined;
const ms = (d: Date | string | null) => (typeof d === "string" ? Date.parse(d) : d?.getTime());
const date = (x: number | undefined) => (x === undefined ? null : new Date(x));

export function emptyTables(): Tables {
  return { orgs: [], members: [], teams: [], teamMembers: [], accessGrants: [], devices: [], clients: [], clientTeams: [], clientAssignments: [], projects: [], assignments: [], blocks: [], dailyRollups: [], timesheets: [], timesheetLines: [], leave: [], auditLog: [] };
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
    await insertAll(t.accessGrants, (b) => tx.insert(s.accessGrants).values(b));
    await insertAll(t.devices, (b) => tx.insert(s.devices).values(b.map((d) => ({ ...d, lastSeenAt: new Date(d.lastSeenAt) }))));
    await insertAll(t.clients, (b) => tx.insert(s.clients).values(b.map((x) => ({ ...x, archivedAt: date(x.archivedAt) }))));
    await insertAll(t.clientTeams, (b) => tx.insert(s.clientTeams).values(b));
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
    teams: rows(s.teams, s.teams.orgId), links: rows(s.teamMembers, s.teamMembers.orgId), grants: rows(s.accessGrants, s.accessGrants.orgId),
    clients: rows(s.clients, s.clients.orgId), clientTeams: rows(s.clientTeams, s.clientTeams.orgId), projects: rows(s.projects, s.projects.orgId),
  }).from(viewer).where(eq(viewer.id, adminId));
  if (!data) return t;
  const { teams, links, clients, projects } = data;
  t.orgs = data.orgs;
  t.members = data.members.filter((m) => !m.support);
  t.support = data.members.filter((m) => m.support);
  t.teams = teams;
  t.teamMembers = links;
  t.accessGrants = data.grants;
  t.clients = clients.map((c) => ({ ...c, archivedAt: ms(c.archivedAt) }));
  t.clientTeams = data.clientTeams;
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

/**
 * People's work between two instants with no moment counted twice, by the rule countOnce uses for the rollups: the block that started last keeps it.
 * Sync caps a block at 31 days, so the lower bound on start lets the (org, member, start) index serve the range.
 */
export function workOnce(orgId: string, memberIds: string[], from: number, to: number, only: SQL = sql`true`) {
  const at = (x: number) => sql`${new Date(x).toISOString()}::timestamptz`;
  return sql`
    select b.member_id, b.project_id, b.client_id, b.app, b.attribution, b.confidence,
      case when b.evidence[1] like 'clean:%' then b.label end as clean_task, lower(piece) as beginning, upper(piece) as finish
    from blocks b cross join lateral unnest(tstzmultirange(tstzrange(b.start, b."end")) - coalesce((
      select range_agg(tstzrange(o.start, o."end")) from blocks o
      where o.org_id = b.org_id and o.member_id = b.member_id and o.kind = 'work' and not o.deleted
        and o.start >= b.start and o.start < b."end" and (o.start > b.start or o.id collate "C" > b.id collate "C")
    ), '{}'::tstzmultirange)) as piece
    where b.org_id = ${orgId} and b.member_id in ${memberIds} and b.kind = 'work' and not b.deleted
      and b.start >= ${at(from - 31 * DAY_MS)} and b.start < ${at(to)} and b."end" > ${at(from)} and ${only}`;
}

/**
 * Rollups keep one row a day for all work without a project, whichever client it was for. This moves each client's part of the
 * loaded rows into a row of its own, read from the blocks, and leaves every day's hours as they were stored. Whether that time is
 * billable follows the client's setting now, as in Reports: changing it doesn't rewrite the stored rows.
 */
export async function splitClientTime(tx: Tx, t: Tables, org: Org, from: string, to: string) {
  const stored = new Map(t.dailyRollups.filter((r) => !r.projectId && r.seconds > 0).map((r) => [`${r.memberId} ${r.date}`, r]));
  if (!stored.size) return;
  const { timeZone, coreStart, coreEnd, workingDays } = org.policy;
  const at = (x: number) => sql`${new Date(x).toISOString()}::timestamptz`;
  const days = datesBetween(from, to).map((day) => {
    const start = dayStart(day, timeZone);
    const core = workingDays.includes(isoWeekday(day)) ? [atLocalTime(day, coreStart, timeZone), atLocalTime(day, coreEnd, timeZone)] as const : [start, start] as const;
    return sql`(${day}::date, ${at(start)}, ${at(dayStart(addDays(day, 1), timeZone))}, ${at(core[0])}, ${at(core[1])})`;
  });
  const members = [...new Set([...stored.values()].map((r) => r.memberId))];
  const { rows } = await tx.execute<{ member_id: string; date: string; client_id: string; seconds: number; core: number }>(sql`
    select w.member_id, d.date::text as date, w.client_id,
           sum(extract(epoch from least(w.finish, d.finish) - greatest(w.beginning, d.beginning)))::float8 as seconds,
           sum(extract(epoch from greatest(interval '0', least(w.finish, d.core_to) - greatest(w.beginning, d.core_from))))::float8 as core
    from (${workOnce(org.id, members, dayStart(from, timeZone), dayStart(addDays(to, 1), timeZone), sql`b.project_id is null and b.client_id is not null`)}) w
    cross join lateral generate_series((w.beginning at time zone ${timeZone})::date, (w.finish at time zone ${timeZone})::date, interval '1 day') day
    join (values ${sql.join(days, sql`, `)}) d(date, beginning, finish, core_from, core_to) on d.date = day::date and w.beginning < d.finish and w.finish > d.beginning
    group by w.member_id, d.date, w.client_id`);
  const billable = new Map(t.clients.map((c) => [c.id, c.billable]));
  // What's left has no client, so none of it is billable.
  for (const rest of stored.values()) rest.billableSeconds = 0;
  for (const row of rows) {
    const rest = stored.get(`${row.member_id} ${row.date}`);
    if (!rest) continue;
    const seconds = Math.min(row.seconds, rest.seconds);
    const coreSeconds = Math.min(row.core, rest.coreSeconds);
    rest.seconds -= seconds;
    rest.coreSeconds -= coreSeconds;
    t.dailyRollups.push({ orgId: org.id, memberId: row.member_id, date: row.date, clientId: row.client_id, seconds, coreSeconds, billableSeconds: billable.get(row.client_id) ? seconds : 0, idleSeconds: 0 });
  }
}

export async function loadDevices(tx: Tx, t: Tables, orgId: string, seenSince: number, memberIds: string[]) {
  if (!memberIds.length) return;
  const rows = await tx
    .select()
    .from(s.devices)
    .where(and(eq(s.devices.orgId, orgId), gte(s.devices.lastSeenAt, new Date(seenSince)), inArray(s.devices.memberId, memberIds)));
  t.devices = rows.map((d) => ({ ...d, lastSeenAt: d.lastSeenAt.getTime() }));
}

/** A month needs the app totals without loading every title and document into memory. */
export async function loadAppTotals(tx: Tx, orgId: string, memberId: string, from: number, to: number) {
  const at = (ms: number) => sql`${new Date(ms).toISOString()}::timestamptz`;
  const { rows } = await tx.execute<{ name: string; seconds: number }>(sql`
    select app as name, sum(extract(epoch from least(finish, ${at(to)}) - greatest(beginning, ${at(from)})))::float8 as seconds
    from (${workOnce(orgId, [memberId], from, to, sql`b.app is not null and b.app <> ''`)}) w
    where beginning < ${at(to)} and finish > ${at(from)}
    group by app order by seconds desc, app`);
  return rows;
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
        gte(s.blocks.start, new Date(from - 31 * DAY_MS)),
        gt(s.blocks.end, new Date(from)),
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

const sheet = (x: typeof s.timesheets.$inferSelect & { changeRequest?: string | null }): Timesheet => ({
  ...x,
  submittedAt: ms(x.submittedAt),
  approvedAt: ms(x.approvedAt),
  approvedBy: opt(x.approvedBy),
  reviewNote: opt(x.reviewNote),
  changeRequest: opt(x.changeRequest ?? null),
});

export async function loadTimesheets(tx: Tx, t: Tables, orgId: string, weekStart: string, memberIds: string[] | null, withLines: boolean) {
  if (memberIds?.length === 0) return;
  const rows = await tx
    .select({ ...getTableColumns(s.timesheets), changeRequest: s.weekChanges.reason })
    .from(s.timesheets)
    .leftJoin(s.weekChanges, eq(s.weekChanges.timesheetId, s.timesheets.id))
    .where(and(eq(s.timesheets.orgId, orgId), eq(s.timesheets.weekStart, weekStart), memberIds ? inArray(s.timesheets.memberId, memberIds) : undefined));
  t.timesheets = rows.map(sheet);
  if (withLines && rows.length) {
    t.timesheetLines = await tx.select().from(s.timesheetLines).where(inArray(s.timesheetLines.timesheetId, rows.map((x) => x.id)));
  }
}

export async function loadTimesheet(tx: Tx, t: Tables, orgId: string, id: string) {
  const rows = await tx.select({ ...getTableColumns(s.timesheets), changeRequest: s.weekChanges.reason })
    .from(s.timesheets).leftJoin(s.weekChanges, eq(s.weekChanges.timesheetId, s.timesheets.id))
    .where(and(eq(s.timesheets.orgId, orgId), eq(s.timesheets.id, id)));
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

/** Leave overlapping the range, for the people given. Its type reads "Away" to anyone who doesn't look after leave. */
export async function loadLeave(tx: Tx, t: Tables, orgId: string, from: string, to: string, memberIds: string[]) {
  if (!memberIds.length) return;
  const { rows } = await tx.execute<Leave>(sql`select * from app_leave(${from}::date, ${to}::date) l where "orgId" = ${orgId} and "memberId" in ${memberIds}`);
  t.leave = rows;
}

/** Submitted timesheets per week, for the people given: what's waiting for the admin. */
export async function loadWaiting(tx: Tx, orgId: string, memberIds: string[] | null) {
  if (memberIds?.length === 0) return [];
  return tx
    .select({ weekStart: s.timesheets.weekStart, count: sql<number>`count(*)::int` })
    .from(s.timesheets)
    .leftJoin(s.weekChanges, eq(s.weekChanges.timesheetId, s.timesheets.id))
    .where(and(eq(s.timesheets.orgId, orgId), or(eq(s.timesheets.status, "submitted"), sql`${s.weekChanges.timesheetId} is not null and app_can('approve')`), memberIds ? inArray(s.timesheets.memberId, memberIds) : undefined))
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
