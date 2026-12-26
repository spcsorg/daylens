import { createHash } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { appDb, type Tx } from "./db/client";
import { assignments as a, blocks as b, clients as c, clientAssignments, dailyRollups, devices, projects as p, teamMembers, timesheets } from "./db/schema";
import { owesTimesheet, type Org } from "./domain/model";
import { rollupDay, type Policy } from "./domain/rollup";
import { addDays, datesBetween, dayStart, DAY_MS, localDate, mondayOf, monthsBefore, timesheetDue } from "./domain/time";

type Scope = { orgId: string; memberId: string };
type Block = Pick<typeof b.$inferSelect, "id" | "revision" | "kind" | "label" | "summary" | "app" | "clientId" | "projectId" | "confidence" | "deleted"> & {
  startMs: number;
  endMs: number;
  attribution?: typeof b.$inferSelect.attribution;
};
type Batch = { deviceId: string; platform: typeof devices.$inferSelect.platform; appVersion: string; blocks: Block[] };

export class SyncError extends Error {}

const uuid = (v: unknown) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const text = (v: unknown, max: number) => typeof v === "string" && v.length <= max && !v.includes("\0");
const fields = new Set(["id", "revision", "startMs", "endMs", "kind", "label", "summary", "app", "clientId", "projectId", "confidence", "attribution", "deleted"]);

function validBatch(input: unknown): input is Batch {
  const v = input as Batch;
  return !!v && Object.keys(v).every((k) => ["deviceId", "platform", "appVersion", "blocks"].includes(k)) &&
    uuid(v.deviceId) && ["windows", "macos", "linux"].includes(v.platform) && text(v.appVersion, 128) && !!v.appVersion.trim() &&
    Array.isArray(v.blocks) && v.blocks.length <= 100 && v.blocks.every((x) =>
      x && Object.keys(x).every((k) => fields.has(k)) && text(x.id, 256) && x.id.length > 0 &&
      Number.isInteger(x.revision) && x.revision >= 0 && x.revision <= 2147483647 &&
      Number.isSafeInteger(x.startMs) && Number.isSafeInteger(x.endMs) && x.startMs >= 0 && x.endMs < Date.UTC(9999, 0, 1) &&
      x.endMs > x.startMs && x.endMs - x.startMs <= 31 * DAY_MS && ["work", "idle", "away"].includes(x.kind) &&
      (x.label === null || text(x.label, 2048)) && (x.summary === null || text(x.summary, 8192)) && (x.app === null || text(x.app, 512)) &&
      (x.clientId === null || uuid(x.clientId)) && (x.projectId === null || uuid(x.projectId)) &&
      (x.confidence === null || (typeof x.confidence === "number" && x.confidence >= 0 && x.confidence <= 1)) && typeof x.deleted === "boolean" &&
      [undefined, null, "auto", "corrected"].includes(x.attribution),
    );
}

async function catalog(tx: Tx, { orgId, memberId }: Scope, timeZone: string) {
  const today = localDate(Date.now(), timeZone);
  const teams = tx.select({ id: teamMembers.teamId }).from(teamMembers).where(and(eq(teamMembers.orgId, orgId), eq(teamMembers.memberId, memberId)));
  const assigned = tx.select({ id: a.projectId }).from(a).where(and(
    eq(a.orgId, orgId), or(eq(a.memberId, memberId), inArray(a.teamId, teams)),
    or(isNull(a.startsAt), lte(a.startsAt, today)), or(isNull(a.endsAt), gte(a.endsAt, today)),
  ));
  const direct = tx.select({ id: clientAssignments.clientId }).from(clientAssignments)
    .where(and(eq(clientAssignments.orgId, orgId), eq(clientAssignments.memberId, memberId)));
  const rows = await tx.select({
    client: { id: c.id, name: c.name, code: c.code, aliases: c.aliases, domains: c.domains, emailDomains: c.emailDomains },
    project: { id: p.id, clientId: p.clientId, name: p.name, code: p.code, keywords: p.keywords },
  }).from(c)
    .leftJoin(p, and(eq(p.orgId, orgId), eq(p.clientId, c.id), isNull(p.archivedAt), inArray(p.id, assigned)))
    .where(and(eq(c.orgId, orgId), isNull(c.archivedAt), or(isNotNull(p.id), inArray(c.id, direct))))
    .orderBy(asc(c.id), asc(p.id));
  const clients = [...new Map(rows.map(({ client }) => [client.id, client])).values()];
  const projects = rows.flatMap(({ project }) => project ? [project] : []);
  return { clients, projects, timeZone };
}

/** The newest week the person still owes that is due within a day, or was due in the last week. */
async function reminder(tx: Tx, { orgId, memberId }: Scope, policy: Org["policy"]) {
  const now = Date.now();
  const thisWeek = mondayOf(localDate(now, policy.timeZone));
  // A deadline can fall in the week after, so a week two back can still be inside its late week.
  for (const weekStart of [thisWeek, addDays(thisWeek, -7), addDays(thisWeek, -14)]) {
    const dueMs = timesheetDue(policy, weekStart);
    if (dueMs - DAY_MS > now || now - dueMs > 7 * DAY_MS) continue;
    const [sheet] = await tx.select({ status: timesheets.status }).from(timesheets)
      .where(and(eq(timesheets.orgId, orgId), eq(timesheets.memberId, memberId), eq(timesheets.weekStart, weekStart)));
    const [work] = sheet ? [] : await tx.select({ date: dailyRollups.date }).from(dailyRollups).where(and(
      eq(dailyRollups.orgId, orgId), eq(dailyRollups.memberId, memberId), gte(dailyRollups.date, weekStart),
      lte(dailyRollups.date, addDays(weekStart, 6)), gt(dailyRollups.seconds, 0),
    )).limit(1);
    if (owesTimesheet(sheet?.status ?? "missing", !!sheet || !!work)) return { weekStart, dueMs };
  }
  return null;
}

async function recount(tx: Tx, { orgId, memberId }: Scope, policy: Policy, changed: Set<string>) {
  if (!changed.size) return;
  const days = [...changed].sort();
  const from = new Date(dayStart(days[0]!, policy.timeZone));
  const to = new Date(dayStart(addDays(days.at(-1)!, 1), policy.timeZone));
  const live = await tx.select({ id: b.id, start: b.start, end: b.end, kind: b.kind, projectId: b.projectId, billable: p.billable, clientBillable: c.billable })
    .from(b).leftJoin(p, and(eq(p.orgId, orgId), eq(p.id, b.projectId))).leftJoin(c, and(eq(c.orgId, orgId), eq(c.id, b.clientId)))
    .where(and(eq(b.orgId, orgId), eq(b.memberId, memberId), eq(b.deleted, false), lt(b.start, to), gt(b.end, from)))
    .orderBy(asc(b.id));
  const billable = new Set(live.filter((x) => x.billable).map((x) => x.projectId));
  const blocks = live.map((x) => ({ id: x.id, start: +x.start, end: +x.end, kind: x.kind, projectId: x.projectId ?? undefined, clientBillable: x.clientBillable ?? undefined }));
  const rows = days.flatMap((date) => rollupDay(blocks, date, policy, (id) => billable.has(id)).map((row) => ({ ...row, orgId, memberId, date })));
  await tx.delete(dailyRollups).where(and(eq(dailyRollups.orgId, orgId), eq(dailyRollups.memberId, memberId), inArray(dailyRollups.date, days)));
  for (let i = 0; i < rows.length; i += 1000) await tx.insert(dailyRollups).values(rows.slice(i, i + 1000));
}

async function upload(tx: Tx, { orgId, memberId }: Scope, policy: Policy, retention: Org["retention"], batch: Batch) {
  const { platform, appVersion } = batch;
  const deviceId = batch.deviceId.toLowerCase();
  const heartbeat = { platform, appVersion, lastSeenAt: new Date(Date.now()) };
  const [device] = await tx.insert(devices).values({ id: deviceId, orgId, memberId, ...heartbeat }).onConflictDoUpdate({
    target: devices.id, set: heartbeat, setWhere: and(eq(devices.orgId, orgId), eq(devices.memberId, memberId)),
  }).returning({ id: devices.id });
  if (!device) throw new SyncError("invalid_batch");
  // Dropped, not refused: the desktop reads any refusal as access denied.
  const kept = dayStart(monthsBefore(localDate(Date.now(), policy.timeZone), retention.activityMonths), policy.timeZone);
  const blocks = batch.blocks.filter((x) => x.deleted || x.endMs > kept);
  if (!blocks.length) return;

  const latest = new Map<string, Block>();
  for (const block of blocks) {
    // Desktop IDs may contain activity timestamps. Keep only a device-specific digest on the server.
    const id = createHash("sha256").update(deviceId).update(block.id).digest("hex");
    if ((latest.get(id)?.revision ?? -1) < block.revision) latest.set(id, block);
  }
  const own = and(eq(b.orgId, orgId), eq(b.memberId, memberId), eq(b.deviceId, deviceId));
  const prior = await tx.select({ id: b.id, revision: b.revision, start: b.start, end: b.end, deleted: b.deleted })
    .from(b).where(and(own, inArray(b.id, [...latest.keys()])));
  const changed = new Set<string>();
  function mark(start: number, end: number) {
    for (const day of datesBetween(localDate(start, policy.timeZone), localDate(end - 1, policy.timeZone))) changed.add(day);
  }
  for (const old of prior) {
    if (old.revision >= latest.get(old.id)!.revision) latest.delete(old.id);
    else if (!old.deleted) mark(+old.start, +old.end);
  }
  if (!latest.size) return;

  const attributed = [...latest.values()].some((x) => !x.deleted && (x.clientId || x.projectId));
  const { clients, projects } = attributed ? await catalog(tx, { orgId, memberId }, policy.timeZone) : { clients: [], projects: [] };
  const rows = [...latest].map(([id, block]) => {
    const { revision, deleted, startMs, endMs, kind, label, summary, app, clientId, projectId, confidence, attribution = null } = block;
    const key = { id, revision, deleted, deviceId, orgId, memberId };
    if (deleted) return { ...key, start: new Date(0), end: new Date(0), kind: "away" as const };
    if ((clientId && !clients.some((c) => c.id === clientId)) || (projectId && !projects.some((p) => p.id === projectId && p.clientId === clientId))) {
      throw new SyncError("invalid_attribution");
    }
    mark(startMs, endMs);
    return { ...key, start: new Date(startMs), end: new Date(endMs), kind, label, summary, app, clientId, projectId, confidence, attribution };
  });
  // The member lock serializes revisions across devices. Replacing the whole row also erases old evidence on deletion.
  if (prior.length) await tx.delete(b).where(and(own, inArray(b.id, [...latest.keys()])));
  await tx.insert(b).values(rows);
  await recount(tx, { orgId, memberId }, policy, changed);
}

export async function desktopSync(scope: Scope, input?: unknown) {
  if (input !== undefined && !validBatch(input)) throw new SyncError("invalid_batch");
  return appDb().transaction(async (tx) => {
    // A policy change rebuilds the same totals. Hold its row for reading and serialize uploads only for this member.
    const { rows } = await tx.execute<Pick<Org, "policy" | "retention">>(sql`
      select o.policy, o.retention from orgs o join members m on m.org_id = o.id
      where o.id = ${scope.orgId} and m.id = ${scope.memberId} and m.status = 'active'
      ${input ? sql`for share of o for no key update of m` : sql``}`);
    if (!rows[0]) throw new SyncError("denied");
    const { policy, retention } = rows[0];
    if (!input) return { ...(await catalog(tx, scope, policy.timeZone)), timesheet: await reminder(tx, scope, policy) };
    await upload(tx, scope, policy, retention, input);
    return { ok: true };
  });
}
