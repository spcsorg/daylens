import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import { loadOrg } from "../db/store";
import { AccessError, dashboardAccess, requirePower, type Session } from "./access";
import { asWriter, audit } from "./catalog";

/**
 * How Claude connects: OAuth 2.1 with PKCE, as the MCP standard asks. A person signs in as usual and allows it once, and
 * the connection then acts as that person and nobody else. Only Claude's own return addresses are accepted, so there is one
 * client, and registering keeps nothing. Codes and tokens are looked up on the server's own connection, because a request
 * from Claude has no signed-in person until its token is found.
 */

export const CLIENT_ID = "claude";
const HOSTED = "https://claude.ai/api/mcp/auth_callback";
// Claude Code listens on this computer, on a port that changes each time.
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/callback$/;

const CODE_MS = 5 * 60_000;
const ACCESS_MS = 3_600_000;
const REFRESH_MS = 30 * 86_400_000;
/** Renewing never carries a connection past this; the person allows it again. */
const LONGEST_MS = 90 * 86_400_000;
/** How long after a renewal its old refresh token can come back, as when two renewals cross, without ending the connection. */
const GRACE_MS = 60_000;

const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
const secret = () => randomBytes(32).toString("base64url");

export const isClaude = (uri: unknown): uri is string => typeof uri === "string" && (uri === HOSTED || LOCAL.test(uri));
export const onThisComputer = (uri: string) => uri !== HOSTED;

/** Whether a token is being asked for this server. Leaving it out, or naming the site alone, means the same (RFC 8707). */
const forUs = (resource: string | undefined, origin: string) => !resource || [origin, `${origin}/`, `${origin}/mcp`].includes(resource);

export type Asked = { redirectUri: string; challenge: string; state?: string };

/** What Claude asked for, or null when it isn't a request Daylens can answer. Nothing is sent back to an address that isn't Claude's. */
export function readRequest(params: Record<string, string | undefined>, origin: string): Asked | null {
  const { redirect_uri: redirectUri, code_challenge: challenge = "", state } = params;
  if (params.client_id !== CLIENT_ID || !isClaude(redirectUri) || params.response_type !== "code" || params.code_challenge_method !== "S256") return null;
  if (!/^[\w-]{43}$/.test(challenge) || (state?.length ?? 0) > 2000 || !forUs(params.resource, origin)) return null;
  return { redirectUri, challenge, state };
}

/** The address that takes the person back to Claude. */
export function backToClaude(asked: Asked, origin: string, answer: { code: string } | { error: string }) {
  const url = new URL(asked.redirectUri);
  for (const [key, value] of Object.entries({ ...answer, state: asked.state, iss: origin })) if (value) url.searchParams.set(key, value);
  return url.toString();
}

/** This person and their firm, if they may add clients. */
async function adder(tx: Tx, session: Session) {
  const access = dashboardAccess(await loadOrg(tx, session.memberId, "people"), session);
  requirePower(access, "add");
  // A connection lasts longer than a visit, and would answer in the next one whoever opened it.
  if (access.member.support) throw new AccessError("Daylens support can’t connect Claude to a firm");
  return access;
}

/** The firm Claude would connect to, and whether this person's Claude is connected. Refuses anyone who can't add clients. */
export function getClaude(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const { org, member } = await adder(tx, session);
    const connections = await tx.select({ id: s.claudeConnections.id }).from(s.claudeConnections)
      .where(and(eq(s.claudeConnections.memberId, member.id), eq(s.claudeConnections.changesOnly, false), gt(s.claudeConnections.refreshExpires, new Date())));
    return { firm: org.shortName, email: member.email, connected: connections.length > 0 };
  });
}

const active = and(eq(s.members.status, "active"), eq(s.members.support, false));

/** An employee connection can only ask the reviewer to return that person's own week. */
export async function changeAccount(session: Session, db: Db = appDb()) {
  if (session.visit) throw new AccessError("Daylens support has no week here.");
  const [account] = await db.select({ orgId: s.orgs.id, firm: s.orgs.shortName, email: s.members.email }).from(s.members)
    .innerJoin(s.orgs, eq(s.orgs.id, s.members.orgId))
    .where(and(eq(s.members.id, session.memberId), active));
  if (!account) throw new AccessError("Sign in again to connect Claude.");
  return account;
}

/** A one-time code for a person who pressed Allow. `work` answers about work at their level; the two before it stay as limited as they were. */
export async function allowClaude(session: Session, asked: Asked, db: Db = appDb(), changesOnly = false, work = false) {
  const orgId = changesOnly || work ? (await changeAccount(session, db)).orgId
    : (await asAdmin(db, session.memberId, (tx) => adder(tx, session))).org.id;
  const code = secret();
  await db.insert(s.claudeCodes).values({
    codeHash: hash(code), orgId, memberId: session.memberId, changesOnly, work, redirectUri: asked.redirectUri, challenge: asked.challenge, expiresAt: new Date(Date.now() + CODE_MS),
  });
  return code;
}

/** Ends this person’s client list connections. The next request with one of its tokens is refused. */
export function disconnectClaude(session: Session, db: Db = appDb()) {
  return asWriter(session, db, async (tx, _t, access) => {
    await tx.delete(s.claudeCodes).where(and(eq(s.claudeCodes.memberId, access.member.id), eq(s.claudeCodes.changesOnly, false)));
    const ended = await tx.delete(s.claudeConnections).where(and(eq(s.claudeConnections.memberId, access.member.id), eq(s.claudeConnections.changesOnly, false))).returning({ id: s.claudeConnections.id });
    if (ended.length) await audit(tx, access, "claude.disconnected", `member:${access.member.id}`);
  });
}

export async function changeConnection(session: Session, disconnect = false, db: Db = appDb()) {
  const { memberId } = session;
  const { orgId } = await changeAccount(session, db);
  const c = s.claudeConnections;
  const own = and(eq(c.memberId, memberId), eq(c.orgId, orgId), or(eq(c.changesOnly, true), eq(c.work, true)));
  if (!disconnect) {
    const [connection] = await db.select({ id: c.id }).from(c).where(and(own, gt(c.refreshExpires, new Date()))).limit(1);
    return !!connection;
  }
  await db.transaction(async (tx) => {
    await tx.delete(s.claudeCodes).where(and(eq(s.claudeCodes.memberId, memberId), or(eq(s.claudeCodes.changesOnly, true), eq(s.claudeCodes.work, true))));
    const ended = await tx.delete(c).where(own).returning({ id: c.id });
    if (ended.length) await logConnection(tx, { orgId, memberId }, "claude.disconnected");
  });
  return false;
}

const mayAdd = or(eq(s.members.role, "owner"), and(eq(s.members.role, "admin"), eq(s.members.canAdd, true)));
const mayConnect = and(active, or(eq(s.claudeConnections.changesOnly, true), eq(s.claudeConnections.work, true), mayAdd));

/** The person and purpose approved in the browser, checked again on every request. */
export async function claudeSession(authorization: string | null, db: Db = appDb()) {
  const token = /^Bearer ([\w-]{43})$/i.exec(authorization ?? "")?.[1];
  if (!token) return null;
  const [row] = await db.select({ memberId: s.members.id, orgId: s.members.orgId, changesOnly: s.claudeConnections.changesOnly, work: s.claudeConnections.work }).from(s.claudeConnections)
    .innerJoin(s.members, eq(s.members.id, s.claudeConnections.memberId))
    .where(and(eq(s.claudeConnections.accessHash, hash(token)), gt(s.claudeConnections.accessExpires, new Date()), mayConnect));
  return row ?? null;
}

type Form = Record<string, string | undefined>;
export type Tokens = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string };

/** The tokens for a code or a refresh token, or the standard's name for what was wrong. */
export async function issueTokens(form: Form, origin: string, db: Db = appDb()): Promise<Tokens | { error: string }> {
  if (!forUs(form.resource, origin)) return { error: "invalid_target" };
  if (form.client_id !== CLIENT_ID) return { error: "invalid_client" };
  const access = secret();
  const refresh = secret();
  const now = Date.now();
  const hashes = { accessHash: hash(access), accessExpires: new Date(now + ACCESS_MS), refreshHash: hash(refresh) };
  const granted = form.grant_type === "authorization_code" ? await connect(form, hashes, now, db)
    : form.grant_type === "refresh_token" ? await renew(form.refresh_token ?? "", hashes, now, db)
    : null;
  if (granted === null) return { error: "unsupported_grant_type" };
  return granted ? { access_token: access, token_type: "Bearer", expires_in: Math.floor((granted.getTime() - now) / 1000), refresh_token: refresh } : { error: "invalid_grant" };
}

type Hashes = { accessHash: string; accessExpires: Date; refreshHash: string };

/** When the new access token ends, or false. */
function connect(form: Form, hashes: Hashes, now: number, db: Db): Promise<Date | false> {
  // One transaction, so Disconnect, which deletes codes and then connections, waits for the code and then finds the connection.
  return db.transaction(async (tx) => {
    // A code works once. It is gone even when the rest of the request is wrong.
    const [code] = await tx.delete(s.claudeCodes).where(eq(s.claudeCodes.codeHash, hash(form.code ?? ""))).returning();
    if (!code || code.expiresAt.getTime() < now || code.redirectUri !== form.redirect_uri || code.challenge !== hash(form.code_verifier ?? "")) return false;
    const [member] = await tx.select({ id: s.members.id }).from(s.members).where(and(eq(s.members.id, code.memberId), active, code.changesOnly || code.work ? undefined : mayAdd));
    if (!member) return false;
    const who = { orgId: code.orgId, memberId: code.memberId };
    await tx.insert(s.claudeConnections).values({ ...who, changesOnly: code.changesOnly, work: code.work, ...hashes, refreshExpires: new Date(now + REFRESH_MS), connectedAt: new Date(now) });
    await logConnection(tx, who, "claude.connected");
    return hashes.accessExpires;
  });
}

async function renew(presented: string, hashes: Hashes, now: number, db: Db): Promise<Date | false> {
  const c = s.claudeConnections;
  const old = hash(presented);
  const within = (end: Date) => sql`least(${end.toISOString()}::timestamptz, ${c.connectedAt} + ${`${LONGEST_MS} milliseconds`}::interval)`;
  // One statement, so of two renewals that cross only one gets new tokens.
  const renewed = await db.update(c)
    .set({
      ...hashes, previousHash: old, rotatedAt: new Date(now), accessExpires: within(hashes.accessExpires), refreshExpires: within(new Date(now + REFRESH_MS)),
    })
    .where(and(eq(c.refreshHash, old), gt(c.refreshExpires, new Date(now)), inArray(c.memberId, db.select({ id: s.members.id }).from(s.members).where(mayConnect))))
    .returning({ accessExpires: c.accessExpires });
  if (renewed[0]) return renewed[0].accessExpires;
  // A refresh token that was already used has been copied, so whoever holds the newer one loses it too.
  await end(and(eq(c.previousHash, old), lt(c.rotatedAt, new Date(now - GRACE_MS))), db);
  return false;
}

/** Claude's own goodbye, when someone removes Daylens there (RFC 7009). */
export async function revokeToken(token: string, db: Db = appDb()) {
  await end(or(eq(s.claudeConnections.accessHash, hash(token)), eq(s.claudeConnections.refreshHash, hash(token))), db);
}

function end(which: ReturnType<typeof and>, db: Db) {
  return db.transaction(async (tx) => {
    const ended = await tx.delete(s.claudeConnections).where(which).returning({ orgId: s.claudeConnections.orgId, memberId: s.claudeConnections.memberId });
    for (const who of ended) await logConnection(tx, who, "claude.disconnected");
  });
}

function logConnection(tx: Tx, who: { orgId: string; memberId: string }, action: string) {
  return audit(tx, { org: { id: who.orgId }, member: { id: who.memberId } }, action, `member:${who.memberId}`);
}

