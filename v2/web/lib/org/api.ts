import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { asMember, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import { validDate } from "../data/catalog";
import { rollupDay } from "../domain/rollup";
import { addDays, dayStart, isoWeekday, localDate } from "../domain/time";

/**
 * The org API the Daylens desktop app speaks (v2/protocol/ORG.md). A computer connects once through the connect page and PKCE,
 * then calls with its bearer token. Each call finds the computer as the table owner, then does its work as daylens_app with
 * app.member_id set, so row-level security limits it to that person's own rows whatever the query asks for.
 */

export type Platform = "windows" | "macos" | "linux";
type Fields = Record<string, string>;
type Org = typeof s.orgs.$inferSelect;
type Member = typeof s.members.$inferSelect;
type Caller = { deviceId: string; member: Member; org: Org };

const PLATFORMS: readonly string[] = ["windows", "macos", "linux"];
const KINDS: readonly string[] = ["work", "idle", "away"];
const CODE_LIFETIME_MS = 60_000;
const HOUR_MS = 3_600_000;
export const MAX_BLOCKS = 500;
const MAX_LINES = 500;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][0-9A-Za-z.+-]{1,40})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const AGAIN = "Sign in again from Settings in Daylens.";
const CHANGED = "This timesheet changed since Daylens last read it, on another computer or by your admin. Daylens has the latest copy now; check it and save again.";

export class OrgError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Fields,
  ) {
    super(message);
  }
}

export const invalid = (fields: Fields) => new OrgError(422, "invalid", Object.values(fields)[0]!, fields);
const conflict = (message: string) => new OrgError(409, "conflict", message);
const signedOut = () => new OrgError(401, "signed_out", `This computer is signed out of your firm. ${AGAIN}`);
const deactivated = () => new OrgError(403, "deactivated", "Your firm has switched off your Daylens account. Ask your firm’s Daylens admin to switch it back on.");
const notInOrg = () => new OrgError(403, "not_in_org", "You’re not in a firm on Daylens any more. Ask your firm’s Daylens admin to add you.");

export const sha256 = (secret: string) => createHash("sha256").update(secret).digest("hex");
const newSecret = () => randomBytes(32).toString("base64url");
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown) => (typeof x === "string" ? x : "");
const instant = (x: unknown) => (typeof x === "string" && ISO.test(x) ? Date.parse(x) : NaN);
const failIf = (fields: Fields) => {
  if (Object.keys(fields).length) throw invalid(fields);
};

// Connecting a computer

export type ConnectRequest = { redirectUri: string; codeChallenge: string; state: string; deviceName: string; platform: Platform; appVersion: string };

/** RFC 8252 loopback redirect: plain http to the computer itself on the port the app is listening on. */
export function isLoopback(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "[::1]") && u.port !== "" && u.pathname === "/callback" && !u.search && !u.hash && !u.username && !u.password;
}

/** The connect page's query, or null when it can't have come from the Daylens app, in which case nothing is sent anywhere. */
export function parseConnect(q: Record<string, string | string[] | undefined>): ConnectRequest | null {
  const one = (k: string) => str(q[k]);
  const r = {
    redirectUri: one("redirect_uri"),
    codeChallenge: one("code_challenge"),
    state: one("state"),
    deviceName: one("device_name").trim(),
    platform: one("platform") as Platform,
    appVersion: one("app_version"),
  };
  const ok =
    isLoopback(r.redirectUri) &&
    one("code_challenge_method") === "S256" &&
    /^[A-Za-z0-9_-]{43}$/.test(r.codeChallenge) &&
    /^[\x21-\x7e]{1,512}$/.test(r.state) &&
    /^[^\p{Cc}]{1,100}$/u.test(r.deviceName) &&
    PLATFORMS.includes(r.platform) &&
    VERSION.test(r.appVersion);
  return ok ? r : null;
}

export function connectQuery(r: ConnectRequest): string {
  return new URLSearchParams({ redirect_uri: r.redirectUri, code_challenge: r.codeChallenge, code_challenge_method: "S256", state: r.state, device_name: r.deviceName, platform: r.platform, app_version: r.appVersion }).toString();
}

export function connectRedirect(r: ConnectRequest, params: Record<string, string>): string {
  const u = new URL(r.redirectUri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.searchParams.set("state", r.state);
  return u.toString();
}

/** Who is signed in on the connect page, and their firm. */
export async function connectingMember(db: Db, memberId: string) {
  const [row] = await db
    .select({ name: s.members.name, email: s.members.email, status: s.members.status, org: s.orgs.name, shortName: s.orgs.shortName, titleSharing: s.orgs.titleSharing })
    .from(s.members)
    .innerJoin(s.orgs, eq(s.orgs.id, s.members.orgId))
    .where(eq(s.members.id, memberId));
  return row ?? null;
}

/** A one-time code for the connect page to hand back to the app; only its hash is stored, and it lasts a minute. */
export async function issueCode(db: Db, memberId: string, r: ConnectRequest, now = Date.now()): Promise<string> {
  const code = newSecret();
  await db.transaction(async (tx) => {
    await tx.delete(s.connectCodes).where(lt(s.connectCodes.expiresAt, new Date(now)));
    const [m] = await tx.select({ orgId: s.members.orgId }).from(s.members).where(and(eq(s.members.id, memberId), eq(s.members.status, "active")));
    if (!m) throw notInOrg();
    await tx.insert(s.connectCodes).values({
      codeHash: sha256(code),
      orgId: m.orgId,
      memberId,
      codeChallenge: r.codeChallenge,
      redirectUri: r.redirectUri,
      deviceName: r.deviceName,
      platform: r.platform,
      appVersion: r.appVersion,
      expiresAt: new Date(now + CODE_LIFETIME_MS),
    });
  });
  return code;
}

async function self(tx: Tx): Promise<{ member: Member; org: Org }> {
  const [member] = await tx.select().from(s.members).where(sql`${s.members.id} = app_member_id()`);
  if (!member) throw notInOrg();
  if (member.status !== "active") throw deactivated();
  const [org] = await tx.select().from(s.orgs).where(eq(s.orgs.id, member.orgId));
  if (!org) throw notInOrg();
  return { member, org };
}

async function audit(tx: Tx, c: { member: Member; org: Org }, action: string, target: string, detail?: string) {
  await tx.insert(s.auditLog).values({ orgId: c.org.id, actorId: c.member.id, action, target, detail });
}

/** POST /token: trades a code and its PKCE verifier for the computer's token. A code works once, whether or not the trade succeeds. */
export async function exchange(db: Db, body: unknown, now = Date.now()) {
  const b = isObject(body) ? body : {};
  const code = str(b.code);
  const verifier = str(b.code_verifier);
  const redirectUri = str(b.redirect_uri);
  const fields: Fields = {};
  if (!code) fields.code = `The sign-in code is missing. ${AGAIN}`;
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) fields.code_verifier = `The code_verifier must be 43 to 128 letters, digits or - . _ ~. ${AGAIN}`;
  if (!redirectUri) fields.redirect_uri = `The redirect_uri is missing. ${AGAIN}`;
  failIf(fields);
  const [row] = await db.delete(s.connectCodes).where(eq(s.connectCodes.codeHash, sha256(code))).returning();
  if (!row || row.expiresAt.getTime() <= now) throw invalid({ code: `That sign-in expired or was already used. ${AGAIN}` });
  if (row.redirectUri !== redirectUri) throw invalid({ redirect_uri: `That sign-in was started from another window. ${AGAIN}` });
  if (createHash("sha256").update(verifier).digest("base64url") !== row.codeChallenge) throw invalid({ code_verifier: `That sign-in was started on another computer. ${AGAIN}` });
  const token = newSecret();
  return asMember(db, row.memberId, async (tx) => {
    const c = await self(tx);
    const [device] = await tx
      .insert(s.devices)
      .values({ orgId: c.org.id, memberId: c.member.id, name: row.deviceName, platform: row.platform, appVersion: row.appVersion, lastSeenAt: new Date(now), tokenHash: sha256(token) })
      .returning({ id: s.devices.id });
    await audit(tx, c, "device.connected", `device:${device!.id}`, row.deviceName);
    return { token, deviceId: device!.id, org: { id: c.org.id, name: c.org.name, shortName: c.org.shortName }, member: { id: c.member.id, name: c.member.name, email: c.member.email } };
  });
}

/** Finds the computer behind a bearer token, then runs fn as its person under row-level security. */
async function asDevice<T>(db: Db, authorization: string | null, fn: (tx: Tx, c: Caller) => Promise<T>): Promise<T> {
  const token = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(authorization ?? "")?.[1];
  if (!token) throw signedOut();
  const [device] = await db
    .select({ id: s.devices.id, memberId: s.devices.memberId, status: s.members.status })
    .from(s.devices)
    .innerJoin(s.members, eq(s.members.id, s.devices.memberId))
    .where(and(eq(s.devices.tokenHash, sha256(token)), isNull(s.devices.revokedAt)));
  if (!device) throw signedOut();
  if (device.status !== "active") throw deactivated();
  return asMember(db, device.memberId, async (tx) => fn(tx, { deviceId: device.id, ...(await self(tx)) }));
}

/** DELETE /device: the app's Sign out. */
export function signOutDevice(db: Db, authorization: string | null, now = Date.now()) {
  return asDevice(db, authorization, async (tx, c) => {
    await tx.update(s.devices).set({ revokedAt: new Date(now) }).where(eq(s.devices.id, c.deviceId));
    await audit(tx, c, "device.revoked", `device:${c.deviceId}`, "Signed out on the computer");
  });
}

// Reading the org

/** The projects the person can log time to today: active ones assigned to them or a team of theirs, and every active internal one. */
export function getMe(db: Db, authorization: string | null, now = Date.now()) {
  return asDevice(db, authorization, async (tx, { member, org }) => {
    const today = localDate(now, org.policy.timeZone);
    const teams = (await tx.select({ id: s.teamMembers.teamId }).from(s.teamMembers).where(eq(s.teamMembers.memberId, member.id))).map((r) => r.id);
    const assigned = await tx
      .select()
      .from(s.assignments)
      .where(and(eq(s.assignments.orgId, org.id), or(eq(s.assignments.memberId, member.id), teams.length ? inArray(s.assignments.teamId, teams) : sql`false`)));
    const current = new Set(assigned.filter((a) => (!a.startsAt || a.startsAt <= today) && (!a.endsAt || a.endsAt >= today)).map((a) => a.projectId));
    const rows = await tx
      .select({ p: s.projects, c: s.clients })
      .from(s.projects)
      .innerJoin(s.clients, eq(s.clients.id, s.projects.clientId))
      .where(and(eq(s.projects.orgId, org.id), isNull(s.projects.archivedAt), isNull(s.clients.archivedAt)))
      .orderBy(asc(s.clients.name), asc(s.projects.name));
    const { timeZone, coreStart, coreEnd, workingDays } = org.policy;
    return {
      org: { id: org.id, name: org.name, shortName: org.shortName, policy: { timeZone, coreStart, coreEnd, workingDays } },
      member: { id: member.id, name: member.name, email: member.email, role: member.role },
      sharing: { titles: org.titleSharing },
      projects: rows
        .filter(({ p }) => !p.billable || current.has(p.id))
        .map(({ p, c }) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          billable: p.billable,
          keywords: p.keywords,
          client: { id: c.id, name: c.name, code: c.code, aliases: c.aliases, domains: c.domains, emailDomains: c.emailDomains },
        })),
      timesheetDeadline: { weekday: 5, minutes: 18 * 60 },
    };
  });
}

// Presence

export function heartbeat(db: Db, authorization: string | null, body: unknown, now = Date.now()) {
  return asDevice(db, authorization, async (tx, c) => {
    const b = isObject(body) ? body : {};
    const fields: Fields = {};
    if (!VERSION.test(str(b.appVersion))) fields.appVersion = "appVersion must be the app’s version, like 2.1.0.";
    if (!PLATFORMS.includes(str(b.platform))) fields.platform = "platform must be windows, macos or linux.";
    if (b.at !== undefined && Number.isNaN(instant(b.at))) fields.at = "at must be an ISO 8601 time with its offset.";
    failIf(fields);
    await tx.update(s.devices).set({ lastSeenAt: new Date(now), appVersion: str(b.appVersion) }).where(eq(s.devices.id, c.deviceId));
  });
}

// Activity

type BlockIn = {
  id: string;
  revision: number;
  start: number;
  end: number;
  kind: "work" | "idle" | "away";
  label: string | null;
  summary: string | null;
  app: string | null;
  title: string | null;
  siteDomain: string | null;
  projectId: string | null;
  confidence: number | null;
  evidence: string[] | null;
  deleted: boolean;
};

function parseBlock(x: unknown, i: number, timeZone: string, fields: Fields): BlockIn | null {
  const at = `blocks.${i}`;
  const bad = (k: string, message: string) => {
    fields[`${at}.${k}`] ??= message;
    return null;
  };
  if (!isObject(x)) return bad("id", `Block ${i + 1} isn’t an object.`);
  const text = (k: string, max: number): string | null => {
    const v = x[k];
    if (v === null || v === undefined) return null;
    if (typeof v !== "string" || v.length > max) return bad(k, `${k} must be text of at most ${max} characters, or null.`);
    return v;
  };
  const id = str(x.id);
  if (!/^[\x21-\x7e]{1,128}$/.test(id)) bad("id", "id must be 1 to 128 printable ASCII characters.");
  const revision = x.revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) bad("revision", "revision must be a whole number, 0 or more.");
  const start = instant(x.start);
  const end = instant(x.end);
  if (Number.isNaN(start)) bad("start", "start must be an ISO 8601 time with its offset.");
  if (Number.isNaN(end)) bad("end", "end must be an ISO 8601 time with its offset.");
  else if (!Number.isNaN(start)) {
    if (end <= start) bad("end", "A block has to end after it starts.");
    else if (end - start > HOUR_MS) bad("end", "A block can be at most an hour long.");
    else if (localDate(start, timeZone) !== localDate(end - 1, timeZone)) bad("end", "A block can’t cross midnight in the firm’s time zone.");
  }
  const kind = str(x.kind);
  if (!KINDS.includes(kind)) bad("kind", "kind must be work, idle or away.");
  const projectId = x.projectId ?? null;
  if (projectId !== null && (typeof projectId !== "string" || !UUID.test(projectId))) bad("projectId", "projectId must be a project’s id from /me, or null.");
  const confidence = x.confidence ?? null;
  if (confidence !== null && (typeof confidence !== "number" || !(confidence >= 0 && confidence <= 1))) bad("confidence", "confidence must be between 0 and 1, or null.");
  const evidence = x.evidence ?? null;
  if (evidence !== null && (!Array.isArray(evidence) || evidence.length > 50 || evidence.some((e) => typeof e !== "string" || e.length > 300))) {
    bad("evidence", "evidence must be a list of at most 50 short strings, or null.");
  }
  const deleted = x.deleted ?? false;
  if (typeof deleted !== "boolean") bad("deleted", "deleted must be true or false.");
  const block = {
    id,
    revision: revision as number,
    start,
    end,
    kind: kind as BlockIn["kind"],
    label: text("label", 300),
    summary: text("summary", 2000),
    app: text("app", 200),
    title: text("title", 1000),
    siteDomain: text("siteDomain", 253),
    projectId: projectId as string | null,
    confidence: confidence as number | null,
    evidence: evidence as string[] | null,
    deleted: deleted as boolean,
  };
  return Object.keys(fields).some((k) => k.startsWith(`${at}.`)) ? null : block;
}

/** Recounts a person's daily_rollups for these local dates from their stored blocks. */
async function rebuildDays(tx: Tx, c: Caller, dates: string[]) {
  const { policy } = c.org;
  const from = Math.min(...dates.map((d) => dayStart(d, policy.timeZone)));
  const to = Math.max(...dates.map((d) => dayStart(addDays(d, 1), policy.timeZone)));
  const rows = await tx
    .select({ start: s.blocks.start, end: s.blocks.end, kind: s.blocks.kind, projectId: s.blocks.projectId, billable: s.projects.billable })
    .from(s.blocks)
    .leftJoin(s.projects, eq(s.projects.id, s.blocks.projectId))
    .where(and(eq(s.blocks.orgId, c.org.id), eq(s.blocks.memberId, c.member.id), eq(s.blocks.deleted, false), lt(s.blocks.start, new Date(to)), gt(s.blocks.end, new Date(from))));
  const billable = new Map(rows.map((r) => [r.projectId, !!r.billable]));
  const blocks = rows.map((r) => ({ start: r.start.getTime(), end: r.end.getTime(), kind: r.kind, projectId: r.projectId ?? undefined }));
  await tx.delete(s.dailyRollups).where(and(eq(s.dailyRollups.orgId, c.org.id), eq(s.dailyRollups.memberId, c.member.id), inArray(s.dailyRollups.date, dates)));
  const rollups = dates.flatMap((date) =>
    rollupDay(blocks, date, policy, (id) => billable.get(id) ?? false).map((r) => ({ ...r, orgId: c.org.id, memberId: c.member.id, date, projectId: r.projectId ?? null })),
  );
  if (rollups.length) await tx.insert(s.dailyRollups).values(rollups);
}


/** PUT /blocks: upserts by id within the person, keeping only higher revisions, and recounts every day it touched in the same transaction. */
export function putBlocks(db: Db, authorization: string | null, body: unknown) {
  return asDevice(db, authorization, async (tx, c) => {
    if (!isObject(body) || !Array.isArray(body.blocks)) throw invalid({ blocks: "Send the blocks as a list." });
    if (body.blocks.length > MAX_BLOCKS) throw new OrgError(413, "too_many", `Send at most ${MAX_BLOCKS} blocks at a time.`);
    const fields: Fields = {};
    const parsed = body.blocks.map((b, i) => parseBlock(b, i, c.org.policy.timeZone, fields));
    const seen = new Set<string>();
    parsed.forEach((b, i) => {
      if (b && seen.has(b.id)) fields[`blocks.${i}.id`] = `Two blocks in this upload have the id ${b.id}.`;
      if (b) seen.add(b.id);
    });
    failIf(fields);
    const blocks = parsed as BlockIn[];
    const wanted = [...new Set(blocks.flatMap((b) => (!b.deleted && b.projectId ? [b.projectId] : [])))];
    const projects = wanted.length
      ? await tx.select({ id: s.projects.id, clientId: s.projects.clientId }).from(s.projects).where(and(eq(s.projects.orgId, c.org.id), inArray(s.projects.id, wanted)))
      : [];
    const clientOf = new Map(projects.map((p) => [p.id, p.clientId]));
    blocks.forEach((b, i) => {
      if (!b.deleted && b.projectId && !clientOf.has(b.projectId)) fields[`blocks.${i}.projectId`] = "That project isn’t one you can log time to. Refresh the projects from /me and match again.";
    });
    failIf(fields);

    // Uploads from two computers, or a retry beside a slow call, would otherwise recount the same day from different snapshots.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${c.member.id}, 0))`);
    const stored = blocks.length
      ? await tx
          .select({ id: s.blocks.id, revision: s.blocks.revision, start: s.blocks.start, end: s.blocks.end })
          .from(s.blocks)
          .where(and(eq(s.blocks.memberId, c.member.id), inArray(s.blocks.id, blocks.map((b) => b.id))))
      : [];
    const old = new Map(stored.map((r) => [r.id, r]));
    const fresh = blocks.filter((b) => (old.get(b.id)?.revision ?? -1) < b.revision);
    if (fresh.length) {
      const titles = c.org.titleSharing === "full";
      await tx
        .insert(s.blocks)
        .values(
          fresh.map((b) => ({
            id: b.id,
            orgId: c.org.id,
            memberId: c.member.id,
            deviceId: c.deviceId,
            revision: b.revision,
            start: new Date(b.start),
            end: new Date(b.end),
            kind: b.kind,
            deleted: b.deleted,
            ...(b.deleted
              ? { label: null, summary: null, app: null, title: null, siteDomain: null, projectId: null, clientId: null, confidence: null, evidence: null }
              : {
                  label: b.label,
                  summary: b.summary,
                  app: b.app,
                  title: titles ? b.title : null,
                  siteDomain: b.siteDomain,
                  projectId: b.projectId,
                  clientId: b.projectId ? clientOf.get(b.projectId)! : null,
                  confidence: b.confidence,
                  evidence: b.evidence,
                }),
          })),
        )
        .onConflictDoUpdate({
          target: [s.blocks.memberId, s.blocks.id],
          set: {
            deviceId: sql.raw('excluded."device_id"'),
            revision: sql.raw('excluded."revision"'),
            start: sql.raw('excluded."start"'),
            end: sql.raw('excluded."end"'),
            kind: sql.raw('excluded."kind"'),
            label: sql.raw('excluded."label"'),
            summary: sql.raw('excluded."summary"'),
            app: sql.raw('excluded."app"'),
            title: sql.raw('excluded."title"'),
            siteDomain: sql.raw('excluded."site_domain"'),
            clientId: sql.raw('excluded."client_id"'),
            projectId: sql.raw('excluded."project_id"'),
            confidence: sql.raw('excluded."confidence"'),
            evidence: sql.raw('excluded."evidence"'),
            deleted: sql.raw('excluded."deleted"'),
          },
        });
      const spans = [...fresh, ...fresh.flatMap((b) => (old.has(b.id) ? [{ start: old.get(b.id)!.start.getTime(), end: old.get(b.id)!.end.getTime() }] : []))];
      const tz = c.org.policy.timeZone;
      await rebuildDays(tx, c, [...new Set(spans.flatMap((b) => [localDate(b.start, tz), localDate(Math.max(b.start, b.end - 1), tz)]))]);
    }
    const stale = blocks.length - fresh.length;
    await audit(tx, c, "blocks.uploaded", `device:${c.deviceId}`, `${fresh.length} accepted, ${stale} stale`);
    return { accepted: fresh.length, stale };
  });
}

// Timesheets

function weekOf(weekStart: string): string {
  if (!validDate(weekStart) || isoWeekday(weekStart) !== 1) throw invalid({ weekStart: "Name the week by its Monday, as YYYY-MM-DD." });
  return weekStart;
}

async function sheet(tx: Tx, memberId: string, weekStart: string) {
  const [row] = await tx.select().from(s.timesheets).where(and(eq(s.timesheets.memberId, memberId), eq(s.timesheets.weekStart, weekStart)));
  if (!row) return { row: null, view: { status: "missing" as const, version: 0, reviewNote: null, submittedAt: null, lines: [] } };
  const lines = await tx
    .select({ date: s.timesheetLines.date, projectId: s.timesheetLines.projectId, hours: s.timesheetLines.hours, description: s.timesheetLines.description })
    .from(s.timesheetLines)
    .where(eq(s.timesheetLines.timesheetId, row.id))
    .orderBy(asc(s.timesheetLines.date), asc(s.timesheetLines.projectId));
  return { row, view: { status: row.status, version: row.version, reviewNote: row.reviewNote, submittedAt: row.submittedAt?.toISOString() ?? null, lines } };
}

export function getTimesheet(db: Db, authorization: string | null, weekStart: string) {
  return asDevice(db, authorization, async (tx, c) => (await sheet(tx, c.member.id, weekOf(weekStart))).view);
}

function version(b: Record<string, unknown>, fields: Fields): number {
  const v = b.version;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) fields.version = "version must be the version Daylens last read, or 0 for a week with no timesheet.";
  return v as number;
}

type LineIn = { date: string; projectId: string; hours: number; description: string; i: number };

function parseLines(x: unknown, weekStart: string, fields: Fields): LineIn[] {
  if (!Array.isArray(x)) {
    fields.lines = "Send the lines as a list.";
    return [];
  }
  if (x.length > MAX_LINES) {
    fields.lines = `A timesheet can have at most ${MAX_LINES} lines.`;
    return [];
  }
  const weekEnd = addDays(weekStart, 6);
  const seen = new Set<string>();
  const perDay = new Map<string, number>();
  return x.flatMap((l, i): LineIn[] => {
    const at = `lines.${i}`;
    if (!isObject(l)) {
      fields[at] = `Line ${i + 1} isn’t an object.`;
      return [];
    }
    const date = str(l.date);
    const projectId = str(l.projectId);
    const hours = l.hours;
    const description = l.description ?? "";
    const before = Object.keys(fields).length;
    if (!validDate(date) || date < weekStart || date > weekEnd) fields[`${at}.date`] = "Each line’s date has to be a day in this week.";
    if (!UUID.test(projectId)) fields[`${at}.projectId`] = "Each line needs a project from /me.";
    if (typeof hours !== "number" || !(hours > 0 && hours <= 24) || !Number.isInteger(hours * 4)) fields[`${at}.hours`] = "Hours go in quarter hours, more than 0 and at most 24.";
    if (typeof description !== "string" || description.length > 2000) fields[`${at}.description`] = "Keep the description under 2,000 characters.";
    if (Object.keys(fields).length > before) return [];
    const key = `${date} ${projectId.toLowerCase()}`;
    if (seen.has(key)) fields[`${at}.projectId`] = "There’s already a line for that project on that day.";
    seen.add(key);
    const day = (perDay.get(date) ?? 0) + (hours as number);
    perDay.set(date, day);
    if (day > 24) fields[`${at}.hours`] ??= "That day adds up to more than 24 hours.";
    return [{ date, projectId, hours: hours as number, description: (description as string).trim(), i }];
  });
}

/** PUT /timesheets/{weekStart}: saves the week as a draft, and sends it when asked. Refused when it changed since that version, or is sent or approved. */
export function putTimesheet(db: Db, authorization: string | null, weekParam: string, body: unknown, now = Date.now()) {
  return asDevice(db, authorization, async (tx, c) => {
    const weekStart = weekOf(weekParam);
    const b = isObject(body) ? body : {};
    const fields: Fields = {};
    const seen = version(b, fields);
    const submit = b.submit ?? false;
    if (typeof submit !== "boolean") fields.submit = "submit must be true or false.";
    const parsed = parseLines(b.lines, weekStart, fields);
    const wanted = [...new Set(parsed.map((l) => l.projectId))];
    const usable = new Set(
      wanted.length ? (await tx.select({ id: s.projects.id }).from(s.projects).where(and(eq(s.projects.orgId, c.org.id), inArray(s.projects.id, wanted)))).map((p) => p.id) : [],
    );
    parsed.forEach((l) => {
      if (!usable.has(l.projectId)) fields[`lines.${l.i}.projectId`] ??= "That project isn’t one you can log time to.";
    });
    const lines = parsed.map(({ i, ...l }) => l);
    if (submit === true && !lines.length && !fields.lines) fields.lines = "Add your hours before you send the timesheet.";
    failIf(fields);

    const { row } = await sheet(tx, c.member.id, weekStart);
    let id: string;
    if (!row) {
      if (seen !== 0) throw conflict(CHANGED);
      try {
        [{ id }] = (await tx.insert(s.timesheets).values({ orgId: c.org.id, memberId: c.member.id, weekStart, status: "draft" }).returning({ id: s.timesheets.id })) as [{ id: string }];
      } catch (e) {
        if (((e as { cause?: { code?: string } }).cause ?? (e as { code?: string })).code === "23505") throw conflict(CHANGED);
        throw e;
      }
    } else {
      if (row.status === "approved") throw conflict("This week’s timesheet is approved and locked. Ask your admin to reopen it if something needs to change.");
      if (row.status === "submitted") throw conflict("This week’s timesheet is sent. Take it back first to change it.");
      if (row.version !== seen) throw conflict(CHANGED);
      const claimed = await tx
        .update(s.timesheets)
        .set({ status: "draft" })
        .where(and(eq(s.timesheets.id, row.id), eq(s.timesheets.version, seen)))
        .returning({ id: s.timesheets.id });
      if (!claimed.length) throw conflict(CHANGED);
      id = row.id;
    }
    await tx.delete(s.timesheetLines).where(eq(s.timesheetLines.timesheetId, id));
    if (lines.length) await tx.insert(s.timesheetLines).values(lines.map((l) => ({ ...l, timesheetId: id })));
    if (submit) {
      await tx.update(s.timesheets).set({ status: "submitted", submittedAt: new Date(now), reviewNote: null }).where(eq(s.timesheets.id, id));
      await audit(tx, c, "timesheet.submitted", `timesheet:${id}`);
    }
    return (await sheet(tx, c.member.id, weekStart)).view;
  });
}

/** POST /timesheets/{weekStart}/take-back: a sent timesheet goes back to draft while nobody has approved it. */
export function takeBack(db: Db, authorization: string | null, weekParam: string, body: unknown) {
  return asDevice(db, authorization, async (tx, c) => {
    const weekStart = weekOf(weekParam);
    const fields: Fields = {};
    const seen = version(isObject(body) ? body : {}, fields);
    failIf(fields);
    const { row } = await sheet(tx, c.member.id, weekStart);
    if (row?.status === "approved") throw conflict("This week’s timesheet is already approved. Ask your admin to reopen it if something needs to change.");
    if (row?.status !== "submitted") throw conflict("This week’s timesheet isn’t sent, so there’s nothing to take back.");
    if (row.version !== seen) throw conflict(CHANGED);
    const done = await tx
      .update(s.timesheets)
      .set({ status: "draft", submittedAt: null })
      .where(and(eq(s.timesheets.id, row.id), eq(s.timesheets.version, seen), eq(s.timesheets.status, "submitted")))
      .returning({ id: s.timesheets.id });
    if (!done.length) throw conflict(CHANGED);
    await audit(tx, c, "timesheet.taken_back", `timesheet:${row.id}`);
    return (await sheet(tx, c.member.id, weekStart)).view;
  });
}
