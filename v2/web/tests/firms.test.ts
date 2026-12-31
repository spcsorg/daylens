import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { currentOperator, currentSession } from "@/lib/auth";
import { createClient, getDirectory, getMe, getOverview, getSettings, logExport, sendToOdoo, setMemberActive, syncLeaveNow, updateMember } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { getAudit } from "@/lib/data/audit";
import { allowClaude, claudeSession, getClaude } from "@/lib/data/claude";
import { allowChanges, closeOverdue, leaveFirm, listFirms, openFirm, setOperator, type Operator } from "@/lib/data/firms";
import { appDb, asAdmin } from "@/lib/db/client";
import { members } from "@/lib/db/schema";
import { sealKey } from "@/lib/odoo-key";
import { pages } from "@/lib/pages";
import { seededDatabase } from "./db";

const jar = vi.hoisted(() => ({ token: "", sent: {} as Record<string, string> }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: jar.token }) }), headers: async () => new Headers(jar.sent) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`to ${to}`); } }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

const LOOKING = "You’re only looking";
const HOUR = 3_600_000;
const client = { name: "Fern Books", code: "FERN", billable: true, aliases: [], domains: [], emailDomains: [] };
let env: Awaited<ReturnType<typeof seededDatabase>>;
let operator: Operator;
let other: { org: string; owner: string };
const q = async <T>(text: string, values: unknown[] = []) => (await env.pool.query(text, values)).rows as T[];
const org = () => env.tables.orgs[0]!;
const person = (name: string) => env.tables.members.find((m) => m.name === name)!;
const owner = () => ({ memberId: person("Paul Mwangi").id });
const support = async (id = org().id) => ({ memberId: (await q<{ id: string }>("select id from members where org_id = $1 and support", [id]))[0]!.id });
const enter = (reason = "Check why Odoo stopped", orgId = org().id) => openFirm(env.db, operator, { orgId, reason });
const visitId = async () => (await q<{ id: string }>("select id from visits where ended_at is null"))[0]!.id;
const connectOdoo = (login: string, problem: string | null = null) => q(
  "insert into odoo_connections (org_id, url, database, login, api_key, leave_sync, leave_problem) values ($1, $2, 'sample', $3, $4, true, $5)",
  [org().id, "https://odoo.example", login, sealKey("sample-key", org().id, "https://odoo.example"), problem]);
const log = () => q<{ action: string; detail: string | null; name: string; at: Date }>(
  "select a.action, a.detail, m.name, a.at from audit_log a join members m on m.id = a.actor_id where m.support and a.org_id = $1 order by a.at, a.action", [org().id]);
const signIn = async (name: string) => {
  jar.token = randomUUID();
  await q("insert into sessions (session_token, member_id, expires) values ($1, $2, $3)", [jar.token, person(name).id, new Date(Date.now() + 12 * HOUR)]);
  return jar.token;
};

beforeAll(async () => {
  process.env.ODOO_KEY_SECRET = randomBytes(32).toString("base64");
  env = await seededDatabase();
  const [second] = await q<{ id: string }>("insert into orgs (name, short_name, domains, policy, retention) select 'Alder Partners', 'Alder', '{alder.example}', policy, retention from orgs limit 1 returning id");
  const [boss] = await q<{ id: string }>("insert into members (org_id, email, name, title, role, status) values ($1, 'ada@alder.example', 'Ada Alder', '', 'owner', 'active') returning id", [second!.id]);
  other = { org: second!.id, owner: boss!.id };
}, 600_000);

afterAll(async () => {
  delete process.env.ODOO_KEY_SECRET;
  await env.pool.end();
  await env.drop();
});

beforeEach(async () => {
  vi.stubEnv("DAYLENS_DEV_SIGN_IN", "1");
  vi.mocked(appDb).mockReturnValue(env.db);
  await q("delete from operators");
  await q("delete from audit_log");
  jar.sent = {};
  // Tonny's place is taken by someone in a firm of their own, as he is.
  const token = await signIn("Grace Mukamana");
  const [row] = await q<{ id: string }>("insert into operators (clerk_subject, email) values ($1, $2) returning id", [`dev:${person("Grace Mukamana").id}`, person("Grace Mukamana").email.toLowerCase()]);
  operator = { id: row!.id, sessionId: token, signedInAt: Date.now() };
});
afterEach(() => vi.unstubAllEnvs());

describe("opening a firm", () => {
  it("takes a reason, a recent sign-in and an operator, and writes the reason in that firm's log", async () => {
    await expect(async () => enter("  ")).rejects.toThrow("Say why");
    const stale = { ...operator, signedInAt: Date.now() - 11 * 60_000 };
    await expect(async () => openFirm(env.db, stale, { orgId: org().id, reason: "Help" })).rejects.toThrow("Sign out and in again");
    await expect(async () => openFirm(env.db, { ...operator, signedInAt: NaN }, { orgId: org().id, reason: "Help" })).rejects.toThrow("Sign out and in again");
    expect(await q("select 1 from visits")).toEqual([]);
    await enter();
    expect(await log()).toEqual([expect.objectContaining({ action: "support.opened", name: "Daylens support", detail: expect.stringMatching(/^“Check why Odoo stopped”. Only looking, until \d+:\d\d [AP]M at the latest$/) })]);
    const view = await getAudit(owner(), { from: "2026-01-01", to: "2099-01-01" }, 500, env.db);
    expect(view.rows[0]).toMatchObject({ who: "Daylens support", what: "Opened the firm" });
    expect(view.people.map((p) => p.name)).not.toContain("Daylens support");
    await signIn("Paul Mwangi");
    expect(await currentOperator()).toBeNull();
  });

  it("holds only for the sign-in that opened it, and gives everyone else their own firm", async () => {
    await enter();
    expect(await currentSession()).toEqual({ ...(await support()), visit: { id: await visitId(), canChange: false, endsAt: expect.any(Number), msLeft: expect.any(Number) } });
    await signIn("Grace Mukamana");
    expect(await currentSession()).toEqual({ memberId: person("Grace Mukamana").id });
    await signIn("Paul Mwangi");
    expect(await currentSession()).toEqual(owner());
    await q("update operators set email = 'changed@example.test'");
    jar.token = operator.sessionId;
    expect(await currentSession()).toEqual({ memberId: person("Grace Mukamana").id });
  });

  it("leaves the last firm before the next, and keeps the two apart", async () => {
    await enter();
    await enter("Second", other.org);
    expect((await log()).map((r) => r.action)).toEqual(["support.opened", "support.left"]);
    const me = await getMe(await support(other.org), env.db);
    expect(me.org.name).toBe("Alder Partners");
    expect(me.clients).toEqual([]);
    expect((await getSettings(await support(other.org), env.db)).members.map((m) => m.name)).toEqual(["Ada Alder"]);
    await expect(getMe(await support(), env.db)).rejects.toThrow(AccessError);
  });
});

describe("while in a firm", () => {
  it("shows what the owner sees, without counting support as one of the firm's people", async () => {
    const [mine, before] = [await getMe(owner(), env.db), await getSettings(owner(), env.db)];
    await enter();
    const me = await getMe(await support(), env.db);
    expect(me).toEqual({ ...mine, support: true, member: { name: "Daylens support", title: "", role: "owner", scope: null } });
    expect(pages(me)).toEqual(pages(mine).filter((p) => p !== "/my-week" && p !== "/roster"));
    const week = { from: "2026-11-23", to: "2026-11-29" };
    expect(await getOverview(await support(), week, undefined, env.db)).toEqual(await getOverview(owner(), week, undefined, env.db));
    expect((await getSettings(owner(), env.db)).members).toEqual(before.members);
    expect((await getDirectory(owner(), env.db)).people.map((p) => p.name)).not.toContain("Daylens support");
  });

  it("changes nothing until changes are turned on, in the app or straight in the database", async () => {
    await connectOdoo("api@example.com");
    await enter();
    const me = await support();
    await expect(createClient(me, client, env.db)).rejects.toThrow(LOOKING);
    await expect(logExport(me, "People, csv", env.db)).rejects.toThrow(LOOKING);
    await expect(sendToOdoo(me, { weekStart: "2026-11-16" }, env.db)).rejects.toThrow(LOOKING);
    await expect(syncLeaveNow(me, env.db)).rejects.toThrow(LOOKING);
    for (const write of [
      sql`insert into clients (org_id, name, code, aliases, domains, billable) values (${org().id}, 'x', 'X', '{}', '{}', true)`,
      sql`update orgs set policy = policy`,
      sql`select app_save_my_week('2026-11-23'::date, 0, false, '[]'::jsonb)`,
    ]) await expect(asAdmin(env.db, me.memberId, (tx) => tx.execute(write))).rejects.toThrow(LOOKING);
    await expect(asAdmin(env.db, me.memberId, async (tx) => {
      await tx.execute(sql`select 1 from orgs`);
      await tx.execute(sql`set transaction read write`);
    })).rejects.toThrow();
    expect((await log()).map((r) => r.action)).toEqual(["support.opened"]);

    await allowChanges(env.db, operator, await visitId());
    await createClient(me, client, env.db);
    await logExport(me, "People, csv", env.db);
    expect((await log()).map((r) => [r.name, r.action])).toEqual(["support.opened", "support.changes_on", "client.created", "table.exported"].map((a) => ["Daylens support", a]));
    await q("delete from clients where code = 'FERN'");
    await q("delete from odoo_connections");
  });

  it("can't connect Claude, which would outlast the visit", async () => {
    await enter();
    await allowChanges(env.db, operator, await visitId());
    const me = await support();
    await expect(getClaude(me, env.db)).rejects.toThrow("can’t connect Claude");
    await expect(allowClaude(me, { redirectUri: "https://claude.ai/api/mcp/auth_callback", challenge: "x" }, env.db)).rejects.toThrow("can’t connect Claude");
    expect(await q("select 1 from claude_codes")).toEqual([]);
    const token = randomBytes(32).toString("base64url");
    const connection = (memberId: string) => q("insert into claude_connections (org_id, member_id, access_hash, access_expires, refresh_hash, refresh_expires, connected_at) values ($1, $2, $3, now() + interval '1 hour', $3, now() + interval '1 day', now())",
      [org().id, memberId, createHash("sha256").update(token).digest("base64url")]);
    await connection(me.memberId);
    expect(await claudeSession("Bearer " + token, env.db)).toBeNull();
    await q("delete from claude_connections");
    await connection(owner().memberId);
    expect(await claudeSession("Bearer " + token, env.db)).toEqual({ ...owner(), orgId: org().id, changesOnly: false, work: false });
    await q("delete from claude_connections");
  });

  it("ends on Leave or after the hour, and the log says which", async () => {
    await enter();
    const [me, first] = [await support(), await visitId()];
    await leaveFirm(env.db, operator, first);
    await expect(getMe(me, env.db)).rejects.toThrow(AccessError);
    await expect(allowChanges(env.db, operator, first)).rejects.toThrow("This visit is over");
    expect(await currentSession()).toEqual({ memberId: person("Grace Mukamana").id });

    const start = Date.now() - 2 * HOUR;
    await openFirm(env.db, { ...operator, signedInAt: start }, { orgId: org().id, reason: "Earlier" }, start);
    await expect(getMe(me, env.db)).rejects.toThrow(AccessError);
    await expect(allowChanges(env.db, operator, await visitId())).rejects.toThrow("This visit is over");
    await expect(currentSession()).rejects.toThrow("to /firms");
    await closeOverdue(env.db, operator);
    expect(await currentSession()).toEqual({ memberId: person("Grace Mukamana").id });
    const left = (await log()).filter((r) => r.action === "support.left");
    expect(left.map((r) => r.detail)).toEqual(["The hour was up", null]);
    expect(left[0]!.at.getTime()).toBe(start + HOUR);
  });

  it("refuses a tab that still shows another firm, or the operator's own", async () => {
    await enter();
    const [first, me] = [await visitId(), await support()];
    jar.sent = { "x-daylens-visit": first, "next-action": "a" };
    expect(await currentSession()).toMatchObject(me);
    await enter("Second", other.org);
    const second = await visitId();
    await expect(allowChanges(env.db, operator, first)).rejects.toThrow("This visit is over");
    await leaveFirm(env.db, operator, first);
    expect(await q("select id, can_change from visits where ended_at is null")).toEqual([{ id: second, can_change: false }]);
    for (const sent of [{ "x-daylens-visit": first }, { "x-daylens-visit": "none" }, { "next-action": "a" }] as Record<string, string>[]) {
      jar.sent = sent;
      await expect(currentSession()).rejects.toThrow("to /firms");
    }
    for (const sent of [{ "x-daylens-visit": second, "next-action": "a" }, {}] as Record<string, string>[]) {
      jar.sent = sent;
      expect(await currentSession()).toMatchObject(await support(other.org));
    }
    await leaveFirm(env.db, operator, second);
    jar.sent = { "x-daylens-visit": second };
    await expect(currentSession()).rejects.toThrow("to /firms");
    jar.sent = { "x-daylens-visit": "none", "next-action": "a" };
    expect(await currentSession()).toEqual({ memberId: person("Grace Mukamana").id });
  });

  it("shows the firm when the hour ran out, even if nobody from Daylens comes back", async () => {
    const start = Date.now() - 2 * HOUR;
    const read = async (who: { memberId: string }) => (await getAudit(who, { from: "2026-01-01", to: "2099-01-01" }, 500, env.db)).rows.map((r) => [r.what, r.detail, r.at]);
    await openFirm(env.db, { ...operator, signedInAt: start }, { orgId: org().id, reason: "Earlier" }, start);
    await getAudit({ memberId: other.owner }, { from: "2026-01-01", to: "2099-01-01" }, 500, env.db);
    expect((await log()).map((r) => r.action)).toEqual(["support.opened"]);
    const [once, again] = [await read(owner()), await read(owner())];
    expect(once).toEqual([["Left the firm", "The hour was up", start + HOUR], ["Opened the firm", expect.any(String), start]]);
    expect(again).toEqual(once);
    await enter("Now");
    expect((await read(owner())).filter(([what]) => what === "Left the firm")).toHaveLength(1);
    expect((await read(await support()))[0]![0]).toBe("Opened the firm");
  });

  it("is never the owner a firm has to keep, and an owner can't change or remove it", async () => {
    await enter();
    const me = await support();
    await expect(setMemberActive(owner(), me.memberId, false, env.db)).rejects.toThrow("isn’t in the firm");
    await expect(updateMember(owner(), me.memberId, { role: "employee", teamIds: [] } as never, env.db)).rejects.toThrow("isn’t in the firm");
    const { rowCount } = await asAdmin(env.db, owner().memberId, (tx) => tx.update(members).set({ status: "deactivated" }).where(sql`support`));
    expect(rowCount).toBe(0);
    await expect(q("update members set status = 'deactivated' where id = $1", [other.owner])).rejects.toThrow("at least one active owner");
    await enter("Second", other.org);
    await expect(q("update members set status = 'deactivated' where id = $1", [other.owner])).rejects.toThrow("at least one active owner");
  });
});

it("lists every firm in counts, without a name, an hour or what a firm's Odoo said", async () => {
  await enter();
  await connectOdoo("private-login@example.com", "private-login@example.com can’t see everyone’s time off");
  const firms = await listFirms(env.db, operator, Date.parse("2026-11-27T08:40:00Z"));
  expect(firms.map((f) => f.name)).toEqual(["Alder Partners", org().name].sort());
  const row = firms.find((f) => f.id === org().id)!;
  const sent = env.tables.timesheets.filter((t) => t.weekStart === "2026-11-16" && (t.status === "submitted" || t.status === "approved"));
  expect(row).toMatchObject({
    people: env.tables.members.filter((m) => m.status === "active").length, signedIn: null, computers: env.tables.devices.length,
    lastReceived: Math.max(...env.tables.devices.map((d) => d.lastSeenAt)), weeksIn: sent.length, odoo: true, leaveSync: true, leaveFailing: true, open: true,
  });
  expect(firms.find((f) => f.id === other.org)).toMatchObject({ people: 1, computers: 0, versions: [], lastReceived: null, weeksIn: 0, odoo: false, open: false });
  const shown = JSON.stringify(firms);
  for (const m of env.tables.members) expect(shown).not.toContain(m.name);
  expect(shown).not.toContain("private-login");
  await q("delete from odoo_connections");
});

it("adds and removes an operator only with --apply, and removing one ends their visit", async () => {
  await enter();
  const email = person("Grace Mukamana").email;
  expect(await setOperator(env.db, { email })).toEqual({ email: email.toLowerCase(), changed: false });
  expect(await setOperator(env.db, { email, remove: true })).toMatchObject({ changed: true });
  expect(await currentOperator()).toMatchObject({ id: operator.id });
  await setOperator(env.db, { email, remove: true, apply: true });
  expect(await currentOperator()).toBeNull();
  await expect(getMe(await support(), env.db)).rejects.toThrow(AccessError);
  expect((await log()).at(-1)!.action).toBe("support.left");
  await setOperator(env.db, { email: "new@operator.example", apply: true });
  expect(await q("select email from operators")).toEqual([{ email: "new@operator.example" }]);
});
