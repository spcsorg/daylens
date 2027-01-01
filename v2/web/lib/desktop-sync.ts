import { appNames, descriptions } from "../../app/shared/cleanWork";
import { appCuts } from "../../app/shared/managedApps";
import { createHash } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { appDb, type Tx } from "./db/client";
import { assignments as a, blocks as b, clients as c, clientAssignments, dailyRollups, devices, projects as p, teamMembers, timesheets } from "./db/schema";
import { PUBLIC_MAIL } from "./data/invite";
import { owesTimesheet, type Org } from "./domain/model";
import { rollupDay, type Policy } from "./domain/rollup";
import { addDays, datesBetween, dayStart, DAY_MS, localDate, mondayOf, monthsBefore, timesheetDue } from "./domain/time";

type Scope = { orgId: string; memberId: string };
type Block = Pick<typeof b.$inferSelect, "id" | "revision" | "kind" | "label" | "summary" | "app" | "clientId" | "projectId" | "confidence" | "deleted"> & {
  groupStartMs?: number;
  startMs: number;
  endMs: number;
  attribution?: typeof b.$inferSelect.attribution;
};
type Batch = { deviceId: string; platform: typeof devices.$inferSelect.platform; appVersion: string; blocks: Block[] };

export class SyncError extends Error {}

const uuid = (v: unknown) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const text = (v: unknown, max: number) => typeof v === "string" && v.length <= max && !v.includes("\0");
const fields = new Set(["groupStartMs", "id", "revision", "startMs", "endMs", "kind", "label", "summary", "app", "clientId", "projectId", "confidence", "attribution", "deleted"]);

function validBatch(input: unknown): input is Batch {
  const v = input as Batch;
  return !!v && Object.keys(v).every((k) => ["deviceId", "platform", "appVersion", "blocks"].includes(k)) &&
    uuid(v.deviceId) && ["windows", "macos", "linux"].includes(v.platform) && text(v.appVersion, 128) && !!v.appVersion.trim() &&
    Array.isArray(v.blocks) && v.blocks.length <= 100 && v.blocks.every((x) =>
      x && Object.keys(x).every((k) => fields.has(k)) && text(x.id, 256) && x.id.length > 0 &&
      (x.groupStartMs === undefined || (Number.isSafeInteger(x.groupStartMs) && x.groupStartMs >= 0 &&
        x.groupStartMs <= x.startMs && x.startMs - x.groupStartMs < 2 * DAY_MS && x.kind === "work" &&
        !!x.clientId && !!x.attribution && !!x.label && descriptions.has(x.label) && x.summary === null &&
        !!x.app && appNames.has(x.app))) &&
      Number.isInteger(x.revision) && x.revision >= 0 && x.revision <= 2147483647 &&
      Number.isSafeInteger(x.startMs) && Number.isSafeInteger(x.endMs) && x.startMs >= 0 && x.endMs < Date.UTC(9999, 0, 1) &&
      x.endMs > x.startMs && x.endMs - x.startMs <= 31 * DAY_MS && ["work", "idle", "away"].includes(x.kind) &&
      (x.label === null || text(x.label, 2048)) && (x.summary === null || text(x.summary, 8192)) && (x.app === null || text(x.app, 512)) &&
      (x.clientId === null || uuid(x.clientId)) && (x.projectId === null || uuid(x.projectId)) &&
      (x.confidence === null || (typeof x.confidence === "number" && x.confidence >= 0 && x.confidence <= 1)) && typeof x.deleted === "boolean" &&
      [undefined, null, "auto", "corrected"].includes(x.attribution),
    );
}

export async function catalog(tx: Tx, { orgId, memberId }: Scope, timeZone: string, clean = false) {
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
    .where(and(eq(c.orgId, orgId), clean ? eq(c.private, false) : undefined, isNull(c.archivedAt), or(isNotNull(p.id), inArray(c.id, direct))))
    .orderBy(asc(c.id), asc(p.id));
  const clients = [...new Map(rows.map(({ client }) => [client.id, client])).values()];
  const projects = rows.flatMap(({ project }) => project ? [project] : []);
  return { clients, projects, timeZone };
}

/** Two words or more, so no everyday word is one. "Booking.com" and "The Group" are one. */
const phrase = (s: string) => {
  const words = s.normalize("NFKC").split(/\s+/).map((w) => w.replace(/[^\p{L}\p{M}\p{N}]/gu, "")).filter((w) => w && !/^(?:the|a|an|and|of)$/i.test(w));
  return words.length > 1 && words.join("").length > 5;
};

/**
 * What the app may look for in window titles. Anything it finds there is sent to the firm, so a word people also see in their private
 * life can't be here: no code, no project ("Payroll"), no name of one word, and not the firm's own work. An app up to beta 4 takes a
 * project's name without its client's, so only desktops that request clean hours get the project list.
 */
function matchable(clients: Awaited<ReturnType<typeof catalog>>["clients"], ownWork: string | null) {
  return clients.filter((c) => c.id !== ownWork && phrase(c.name)).map((c) => ({
    ...c, code: "", aliases: c.aliases.filter(phrase),
    domains: c.domains.filter((d) => !PUBLIC_MAIL.test(d)), emailDomains: c.emailDomains.filter((d) => !PUBLIC_MAIL.test(d)),
  }));
}

/** Every project they're on, with the days they are. One that has ended still counts as a choice for its own days. */
function openProjects(tx: Tx, { orgId, memberId }: Scope) {
  const teams = tx.select({ id: teamMembers.teamId }).from(teamMembers).where(and(eq(teamMembers.orgId, orgId), eq(teamMembers.memberId, memberId)));
  return tx.select({ id: p.id, clientId: p.clientId, startsAt: a.startsAt, endsAt: a.endsAt }).from(a)
    .innerJoin(p, and(eq(p.orgId, orgId), eq(p.id, a.projectId), isNull(p.archivedAt)))
    .where(and(eq(a.orgId, orgId), or(eq(a.memberId, memberId), inArray(a.teamId, teams))));
}

/** Last week, until the person sends it. The app reminds them once, and only if it recorded something that week. */
async function reminder(tx: Tx, { orgId, memberId }: Scope, policy: Org["policy"]) {
  const weekStart = addDays(mondayOf(localDate(Date.now(), policy.timeZone)), -7);
  const [sheet] = await tx.select({ status: timesheets.status }).from(timesheets)
    .where(and(eq(timesheets.orgId, orgId), eq(timesheets.memberId, memberId), eq(timesheets.weekStart, weekStart)));
  // Apps up to beta 3 refuse an answer without dueMs.
  return owesTimesheet(sheet?.status ?? "missing", true) ? { weekStart, dueMs: timesheetDue(policy, weekStart) } : null;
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

/** A block's name, then those of the blocks it was split off: a piece is its block's name, "+" and its start. */
function names(id: string) {
  const all = [id];
  for (let at = id.lastIndexOf("+"); at > 0; at = id.lastIndexOf("+")) all.push(id = id.slice(0, at));
  return all;
}

/** What the app calls work by itself. Anything else someone typed, about an hour that can be partly private. */
const OWN_LABELS = new Set(["Meeting", "Email", "Web activity", "Document", "App activity"]);
function wordless(row: typeof b.$inferInsert) {
  const task = row.evidence?.[0]?.startsWith("clean:") && row.label && descriptions.get(row.label);
  return task ? { ...row, summary: task }
    : { ...row, summary: null, label: !row.label || OWN_LABELS.has(row.label) ? row.label : "App activity" };
}

const anonymousWork = (x: Block) => !x.deleted && x.kind === "work" && x.label === null && !x.clientId;

async function upload(tx: Tx, { orgId, memberId }: Scope, policy: Org["policy"], retention: Org["retention"], batch: Batch) {
  const { platform, appVersion } = batch;
  const deviceId = batch.deviceId.toLowerCase();
  const heartbeat = { platform, appVersion, lastSeenAt: new Date(Date.now()) };
  const [device] = await tx.insert(devices).values({ id: deviceId, orgId, memberId, ...heartbeat }).onConflictDoUpdate({
    target: devices.id, set: heartbeat, setWhere: and(eq(devices.orgId, orgId), eq(devices.memberId, memberId)),
  }).returning({ id: devices.id });
  if (!device) throw new SyncError("invalid_batch");
  // Dropped, not refused: the desktop reads any refusal as access denied.
  const kept = dayStart(monthsBefore(localDate(Date.now(), policy.timeZone), retention.activityMonths), policy.timeZone);
  const blocks = batch.blocks.filter((x) => x.deleted || x.endMs > kept || anonymousWork(x));
  if (!blocks.length) return;

  // Desktop IDs may contain activity timestamps. Keep only a device-specific digest on the server.
  const digest = (name: string) => createHash("sha256").update(deviceId).update(name).digest("hex");
  const latest = new Map<string, Block>();
  for (const block of blocks) {
    const id = digest(block.id);
    if ((latest.get(id)?.revision ?? -1) < block.revision) latest.set(id, block);
  }
  const own = and(eq(b.orgId, orgId), eq(b.memberId, memberId), eq(b.deviceId, deviceId));
  const sources = new Map([...latest].map(([id, block]) => [id, names(block.id).map(digest)]));
  // As the rows were before this upload.
  const stored = new Map((await tx.select().from(b).where(and(own, inArray(b.id, [...new Set([...sources.values()].flat())]))))
    .map((row) => [row.id, row]));
  const changed = new Set<string>();
  function mark(start: number, end: number) {
    for (const day of datesBetween(localDate(start, policy.timeZone), localDate(end - 1, policy.timeZone))) changed.add(day);
  }
  for (const [id, block] of latest) {
    const old = stored.get(id);
    if (!old) continue;
    if (old.revision >= block.revision) latest.delete(id);
    else if (!old.deleted) mark(+old.start, +old.end);
  }
  if (!latest.size) return;

  const { clients, projects } = await catalog(tx, { orgId, memberId }, policy.timeZone, blocks.some(x => x.groupStartMs !== undefined));
  const needsDates = [...latest.values()].some(x => !x.deleted && x.clientId && x.attribution !== "corrected" &&
    (x.groupStartMs === undefined ? !x.projectId : !!x.projectId));
  const open = needsDates ? await openProjects(tx, { orgId, memberId }) : [];
  /** The client's only project for them that day. With two or more, the choice is theirs. */
  const onlyProject = (clientId: string, date: string) => {
    const ids = new Set(open.filter((x) => x.clientId === clientId && (!x.startsAt || x.startsAt <= date) && (!x.endsAt || x.endsAt >= date)).map((x) => x.id));
    return ids.size === 1 ? projects.find((p) => ids.has(p.id))?.id ?? null : null;
  };
  /** For a client or project this person no longer gets. */
  const lost = (x: typeof b.$inferSelect) => !x.deleted && !!x.clientId &&
    (!clients.some((c) => c.id === x.clientId) || (!!x.projectId && !projects.some((p) => p.id === x.projectId)));
  // An app up to beta 3 drops a block that merged into another. That isn't the person taking it back.
  const dropped = [...latest].flatMap(([id, x]) => {
    const old = stored.get(id);
    return x.deleted && old && lost(old) ? [old] : [];
  });
  const around = dropped.length
    ? await tx.select().from(b).where(and(own, eq(b.deleted, false), or(...dropped.map((old) => and(lte(b.start, old.start), gte(b.end, old.end))))))
    : [];
  const now = [
    ...around.filter((x) => !latest.has(x.id)).map(({ id, start, end, label, clientId, projectId, attribution }) => ({ id, start: +start, end: +end, label, clientId, projectId, attribution })),
    ...[...latest].filter(([, x]) => !x.deleted).map(([id, x]) => ({ id, start: x.startMs, end: x.endMs, label: x.label, clientId: x.clientId, projectId: x.projectId, attribution: x.attribution })),
  ];
  // A correction is the person's own, so it never stands for what was there before.
  const stillThere = (old: typeof b.$inferSelect) => now.some((x) => x.id !== old.id && x.label !== null && x.attribution !== "corrected" &&
    (x.clientId === null || (x.clientId === old.clientId && x.projectId === null)) && x.start <= +old.start && x.end >= +old.end);

  const rows = [...latest].map(([id, block]) => {
    const { revision, deleted, startMs, kind, label, summary, app, clientId, projectId, confidence, attribution = null } = block;
    const cuts = policy.appRules ? appCuts(policy.appRules, startMs, block.endMs, app) : [];
    const endMs = cuts.reduce((end, cut) => Math.min(end, cut.startMs), block.endMs);
    const key = { id, revision, deleted, deviceId, orgId, memberId };
    const removed = { ...key, deleted: true, start: new Date(0), end: new Date(0), kind: "away" as const };
    const old = stored.get(id);
    if (deleted) return old && lost(old) && stillThere(old) ? { ...old, revision } : removed;
    // A privacy edit may leave only an expired prefix of a block that crosses the cutoff.
    if (endMs <= kept || endMs <= startMs) return removed;
    if ((clientId && !clients.some((c) => c.id === clientId)) || (projectId && !projects.some((p) => p.id === projectId && p.clientId === clientId))) {
      throw new SyncError("invalid_attribution");
    }
    mark(startMs, endMs);
    /** What the firm had, cut to what is still on the computer, without its words if that is less or "wordless". */
    const keep = (source: typeof b.$inferSelect, wordless = false) => {
      const start = Math.max(+source.start, startMs);
      const end = Math.min(+source.end, endMs);
      if (end <= start) return removed;
      const drop = wordless || start !== +source.start || end !== +source.end;
      return { ...source, id, revision, start: new Date(start), end: new Date(end), label: drop ? null : source.label, summary: drop ? null : source.summary };
    };
    // Still on the computer, matched to no client now: what had one stays. Confidence 0 says other blocks cover it now, so it
    // stays only for a lost client or project. An empty summary says something in its hour is private.
    if (kind === "work" && clientId === null && label === null) {
      const source = sources.get(id)!.map((name) => stored.get(name))
        .find((x) => x && !x.deleted && x.clientId && +x.start < endMs && +x.end > startMs && (confidence !== 0 || lost(x)));
      return source ? keep(source, summary === "") : removed;
    }
    // The app doesn't know which project was filled in here, so it keeps adding to the same block after that project closes.
    const closed = old && lost(old) && kind === "work" && clientId === old.clientId && attribution !== "corrected" ? old.projectId : null;
    // Only the person's own correction moves time off what they've lost. An app up to beta 3 re-matches it by itself.
    if (old && lost(old) && !closed && !(attribution === "corrected" && clientId)) return keep(old, !summary);
    const date = localDate(startMs, policy.timeZone);
    let project = closed ?? projectId;
    if (!closed && kind === "work" && clientId && attribution !== "corrected") {
      if (block.groupStartMs === undefined) project ??= onlyProject(clientId, date);
      else if (project && !open.some(p => p.id === project && p.clientId === clientId &&
        (!p.startsAt || p.startsAt <= date) && (!p.endsAt || p.endsAt >= date))) project = null;
    }
    const evidence = block.groupStartMs === undefined ? null : ["clean:" + digest(String(block.groupStartMs))];
    return { ...key, evidence, start: new Date(startMs), end: new Date(endMs), kind, label: cuts.length ? null : label, summary: cuts.length ? null : summary, app, clientId, projectId: project, confidence, attribution };
  });
  // Beta 3 sent one block for a merged stretch, then withdrew only that covering ID.
  if (appVersion === "2.0.0-beta.3") {
    const withdrawn = [...latest].flatMap(([id, x]) => {
      const old = stored.get(id);
      return x.deleted && old && !old.deleted && old.kind === "work" && x.startMs === +old.start && x.endMs >= +old.end
        ? [{ start: old.start, end: new Date(x.endMs) }] : [];
    });
    if (withdrawn.length) {
      const covered = await tx.select().from(b).where(and(own, eq(b.deleted, false), isNotNull(b.clientId),
        or(...withdrawn.map((old) => and(gte(b.start, old.start), lte(b.end, old.end))))));
      for (const child of covered) {
        if (latest.has(child.id) || stillThere(child)) continue;
        mark(+child.start, +child.end);
        await tx.update(b).set({ deleted: true, kind: "away", start: new Date(0), end: new Date(0), clientId: null,
          projectId: null, label: null, summary: null, app: null, title: null, evidence: null, siteDomain: null, confidence: null, attribution: null })
          .where(and(own, eq(b.id, child.id)));
      }
    }
  }
  // The member lock serializes revisions across devices. Replacing the whole row also erases old evidence on deletion.
  if (stored.size) await tx.delete(b).where(and(own, inArray(b.id, [...latest.keys()])));
  await tx.insert(b).values(rows.map(wordless));
  await recount(tx, { orgId, memberId }, policy, changed);
}

export async function desktopSync(scope: Scope, input?: unknown, clean = false) {
  if (input !== undefined && !validBatch(input)) throw new SyncError("invalid_batch");
  return appDb().transaction(async (tx) => {
    // A policy change rebuilds the same totals. Hold its row for reading and serialize uploads only for this member.
    const { rows } = await tx.execute<Pick<Org, "policy" | "retention"> & { ownWork: string | null }>(sql`
      select o.policy, o.retention, o.setup->>'ownWork' as "ownWork" from orgs o join members m on m.org_id = o.id
      where o.id = ${scope.orgId} and m.id = ${scope.memberId} and m.status = 'active'
      ${input ? sql`for share of o for no key update of m` : sql``}`);
    if (!rows[0]) throw new SyncError("denied");
    const { policy, retention, ownWork } = rows[0];
    if (!input) {
      const { clients, projects, timeZone } = await catalog(tx, scope, policy.timeZone, clean);
      const eligible = matchable(clients, ownWork);
      const ids = new Set(eligible.map(c => c.id));
      return {
        ...(policy.appRules && { appRules: policy.appRules }), timeZone,
        clients: eligible, ...(clean && { cleanHours: true }),
        projects: clean ? projects.filter(p => ids.has(p.clientId)) : [], timesheet: await reminder(tx, scope, policy),
      };
    }
    await upload(tx, scope, policy, retention, input);
    // A migrated queue knows the time but not the former client. Confirm only what's still held, including on replay.
    const anonymous = input.blocks.filter(anonymousWork);
    if (!anonymous.length) return { ok: true };
    const deviceId = input.deviceId.toLowerCase();
    const ids = new Map(anonymous.map((x) => [createHash("sha256").update(deviceId).update(x.id).digest("hex"), x]));
    const receipts = await tx.select({ id: b.id, start: b.start, end: b.end, revision: b.revision }).from(b).where(and(
      eq(b.orgId, scope.orgId), eq(b.memberId, scope.memberId), eq(b.deviceId, deviceId), eq(b.deleted, false), isNotNull(b.clientId), inArray(b.id, [...ids.keys()]),
    ));
    // An older replay cannot say what the server kept for a different revision.
    if (receipts.some((r) => ids.get(r.id)!.revision !== r.revision)) return { ok: true };
    const held = receipts.map((r) => ({ id: ids.get(r.id)!.id, startMs: +r.start, endMs: +r.end }));
    return { ok: true, held };
  });
}
