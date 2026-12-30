import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET as authServer } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as resource } from "@/app/.well-known/oauth-protected-resource/mcp/route";
import { CheckScreen } from "@/app/(admin)/clients/check/CheckScreen";
import { ClaudeTab } from "@/app/(admin)/settings/ClaudeTab";
import { POST as mcp } from "@/app/mcp/route";
import { POST as register } from "@/app/oauth/register/route";
import { POST as revoke } from "@/app/oauth/revoke/route";
import { POST as token } from "@/app/oauth/token/route";
import { approveTimesheets, getTimesheetReview, getTimesheets, rejectTimesheet, reopenTimesheet, getAudit, setAccess, setClientArchived, setMemberActive, updateMember } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { getMyWeek } from "@/lib/data/my-week";
import { writeFirm } from "@/lib/desktop-firm";
import { allowClaude, changeConnection, backToClaude, disconnectClaude, getClaude, readRequest } from "@/lib/data/claude";
import { pruneOrgs } from "@/lib/data/retention";
import { approveWaiting, discardWaiting, getWaiting } from "@/lib/data/waiting";
import { appDb, asAdmin } from "@/lib/db/client";
import { config } from "@/proxy";
import { NOW, seededDatabase } from "./db";

vi.mock("@clerk/nextjs/server", () => ({ clerkMiddleware: vi.fn() }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

const ORIGIN = "https://work.example";
const BACK = "https://claude.ai/api/mcp/auth_callback";
let env: Awaited<ReturnType<typeof seededDatabase>>;
const zebra = { org: randomUUID(), owner: randomUUID(), client: randomUUID(), team: randomUUID() };
const as = (name: string) => ({ memberId: env.tables.members.find((m) => m.name === name)!.id });
const q = async <T extends object>(text: string, values: unknown[] = []) => (await env.pool.query<T>(text, values)).rows;
const audited = (action: string) => q<{ actor_id: string; target: string; detail: string | null }>("select actor_id, target, detail from audit_log where action = $1 order by at", [action]);

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
  vi.stubEnv("DAYLENS_WEB_URL", ORIGIN);
  await q("insert into orgs (id, name, short_name, domains, policy, retention) select $1, 'Zebra Partners', 'Zebra', '{zebra.example}', policy, retention from orgs limit 1", [zebra.org]);
  await q("insert into members (id, org_id, email, name, title, role, status) values ($1, $2, 'owner@zebra.example', 'Zebra Owner', '', 'owner', 'active')", [zebra.owner, zebra.org]);
  await q("insert into teams (id, org_id, name) values ($1, $2, 'Zebra team')", [zebra.team, zebra.org]);
  await q("insert into clients (id, org_id, name, code, aliases, domains, billable) values ($1, $2, 'Zebra client', 'ZEB', '{}', '{}', true)", [zebra.client, zebra.org]);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await env.pool.end();
  await env.drop();
});
beforeEach(async () => { await q("delete from audit_log where action like 'claude.%' or action like 'client_list.%'"); });
afterEach(async () => { await q("delete from claude_connections"); await q("delete from claude_codes"); await q("delete from waiting_clients"); });

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
const post = (path: string, body: string, headers: Record<string, string> = {}) => new Request(ORIGIN + path, { method: "POST", body, headers });
const exchange = async (form: Record<string, string>) => {
  const response = await token(post("/oauth/token", new URLSearchParams(form).toString()));
  return { status: response.status, body: await response.json() };
};
const ask = (challenge: string, over: Record<string, string> = {}) =>
  readRequest({ client_id: "claude", redirect_uri: BACK, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s1", resource: `${ORIGIN}/mcp`, ...over }, ORIGIN);

/** Signs a person's Claude in the way Claude does it, from registering to tokens. */
async function connect(session: { memberId: string }, changesOnly = false) {
  const { client_id } = await (await register(post("/oauth/register", JSON.stringify({ client_name: "Claude", redirect_uris: [BACK] })))).json();
  const { verifier, challenge } = pkce();
  const code = await allowClaude(session, ask(challenge)!, env.db, changesOnly);
  const { status, body } = await exchange({ grant_type: "authorization_code", client_id, code, redirect_uri: BACK, code_verifier: verifier, resource: `${ORIGIN}/mcp` });
  expect(status).toBe(200);
  return body as { access_token: string; refresh_token: string };
}
const renew = (refresh_token: string) => exchange({ grant_type: "refresh_token", client_id: "claude", refresh_token });

async function send(access: string | null, method: string, params: object = {}, headers: Record<string, string> = {}) {
  const response = await mcp(post("/mcp", JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), { ...(access && { Authorization: `Bearer ${access}` }), ...headers }));
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}
const tool = async (access: string, name: string, args: object = {}) => (await send(access, "tools/call", { name, arguments: args })).body.result;
const list = async (access: string, clients: unknown) => tool(access, "send_clients", { clients });

it("lets Claude find the sign-in, connect once as the person who allowed it, and see only team and client names", async () => {
  const refused = await send(null, "initialize");
  expect(refused.status).toBe(401);
  expect(refused.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  expect(await resource().json()).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
  expect(await authServer().json()).toMatchObject({ issuer: ORIGIN, code_challenge_methods_supported: ["S256"], registration_endpoint: `${ORIGIN}/oauth/register` });

  const { access_token, refresh_token } = await connect(as("Paul Mwangi"));
  expect(await getClaude(as("Paul Mwangi"), env.db)).toMatchObject({ connected: true });
  expect(await getClaude(as("Diane Ingabire"), env.db)).toMatchObject({ connected: false });
  expect(await audited("claude.connected")).toEqual([{ actor_id: as("Paul Mwangi").memberId, target: `member:${as("Paul Mwangi").memberId}`, detail: null }]);
  const stored = JSON.stringify(await q("select * from claude_connections"));
  expect(stored).not.toContain(access_token);
  expect(stored).not.toContain(refresh_token);

  const { tools } = (await send(access_token, "tools/list")).body.result;
  expect(tools.map((x: { name: string }) => x.name)).toEqual(["list_teams", "list_clients", "send_clients"]);
  expect((await tool(access_token, "list_teams")).structuredContent).toEqual({ teams: env.tables.teams.map((x) => x.name).sort() });
  const names = env.tables.clients.filter((c) => !c.archivedAt).map((c) => c.name).sort((a, b) => a.localeCompare(b));
  expect((await tool(access_token, "list_clients")).structuredContent).toEqual({ clients: names, total: names.length });
});

it("accepts only Claude's own return addresses, with PKCE, for this server", async () => {
  const { challenge } = pkce();
  expect(ask(challenge)).toEqual({ redirectUri: BACK, challenge, state: "s1" });
  expect(ask(challenge, { redirect_uri: "http://localhost:3118/callback" })).not.toBeNull();
  for (const redirect_uri of ["https://claude.ai.evil.example/api/mcp/auth_callback", "https://evil.example/callback", "http://localhost:3118/callback@evil.example", "http://localhost.evil.example/callback", `${BACK}?next=https://evil.example`, `${BACK}\n`, "javascript:alert(1)"]) {
    expect(ask(challenge, { redirect_uri }), redirect_uri).toBeNull();
    expect((await register(post("/oauth/register", JSON.stringify({ redirect_uris: [redirect_uri] })))).status, redirect_uri).toBe(400);
  }
  for (const [name, value] of [["code_challenge_method", "plain"], ["code_challenge", "short"], ["response_type", "token"], ["client_id", "other"], ["resource", "https://other.example/mcp"]] as const) expect(ask(challenge, { [name]: value }), name).toBeNull();
  expect((await register(post("/oauth/register", "not json"))).status).toBe(400);
  expect(backToClaude(ask(challenge)!, ORIGIN, { code: "c" })).toBe(`${BACK}?code=c&state=s1&iss=${encodeURIComponent(ORIGIN)}`);
});

it("uses a code once, for five minutes, with the verifier it was asked with", async () => {
  const good = async (over: Record<string, string> = {}) => {
    const { verifier, challenge } = pkce();
    const code = await allowClaude(as("Paul Mwangi"), ask(challenge)!);
    return { grant_type: "authorization_code", client_id: "claude", code, redirect_uri: BACK, code_verifier: verifier, ...over };
  };
  const form = await good();
  expect((await exchange(form)).status).toBe(200);
  expect(await exchange(form)).toEqual({ status: 400, body: { error: "invalid_grant" } });
  for (const [name, value] of [["code_verifier", "x".repeat(43)], ["redirect_uri", "http://localhost:1/callback"]] as const) expect((await exchange(await good({ [name]: value }))).body, name).toEqual({ error: "invalid_grant" });
  expect((await exchange(await good({ resource: "https://other.example/mcp" }))).body).toEqual({ error: "invalid_target" });
  const late = await good();
  await q("update claude_codes set expires_at = now() - interval '1 second'");
  expect((await exchange(late)).body).toEqual({ error: "invalid_grant" });
  const left = await good();
  await setMemberActive(as("Paul Mwangi"), as("Diane Ingabire").memberId, false, env.db);
  await q("update claude_codes set member_id = $1", [as("Diane Ingabire").memberId]);
  expect((await exchange(left)).body).toEqual({ error: "invalid_grant" });
  await setMemberActive(as("Paul Mwangi"), as("Diane Ingabire").memberId, true, env.db);
});

it("renews without the person, and ends the connection when an old refresh token is used again", async () => {
  const first = await connect(as("Paul Mwangi"));
  const second = (await renew(first.refresh_token)).body;
  expect((await send(first.access_token, "ping")).status).toBe(401);
  expect((await send(second.access_token, "ping")).status).toBe(200);
  expect((await renew(first.refresh_token)).body).toEqual({ error: "invalid_grant" });
  expect((await send(second.access_token, "ping")).status).toBe(200);
  await q("update claude_connections set rotated_at = now() - interval '2 minutes'");
  expect((await renew(first.refresh_token)).body).toEqual({ error: "invalid_grant" });
  expect((await send(second.access_token, "ping")).status).toBe(401);
  expect(await audited("claude.disconnected")).toHaveLength(1);

  const old = await connect(as("Paul Mwangi"));
  await q("update claude_connections set access_expires = now() - interval '1 second', connected_at = now() - interval '89 days'");
  expect((await send(old.access_token, "ping")).status).toBe(401);
  const renewed = await renew(old.refresh_token);
  expect(renewed.status).toBe(200);
  expect(await q("select refresh_expires <= connected_at + interval '90 days' as within from claude_connections")).toEqual([{ within: true }]);

  // The last renewal before 90 days gives an access token that ends with the connection, and says so.
  await q("update claude_connections set refresh_expires = now() + interval '10 minutes', connected_at = now() - interval '90 days' + interval '10 minutes'");
  const last = (await renew(renewed.body.refresh_token)).body;
  expect(last.expires_in).toBeGreaterThan(590);
  expect(last.expires_in).toBeLessThanOrEqual(600);
  expect(await q("select access_expires <= connected_at + interval '90 days' as within, refresh_expires <= connected_at + interval '90 days' as renewable from claude_connections")).toEqual([{ within: true, renewable: true }]);
  await q("update claude_connections set refresh_expires = now() - interval '1 second'");
  expect(await getClaude(as("Paul Mwangi"), env.db)).toMatchObject({ connected: false });
});

it("stops at once when the person disconnects, is switched off, loses the role or the switch to add, and when Claude signs out", async () => {
  const [paul, diane] = [as("Paul Mwangi"), as("Diane Ingabire")];
  const works = async (t: { access_token: string }) => (await send(t.access_token, "tools/call", { name: "list_clients" })).status === 200;

  const [mine, hers] = [await connect(paul), await connect(diane)];
  const { challenge } = pkce();
  await allowClaude(paul, ask(challenge)!);
  await disconnectClaude(paul, env.db);
  expect([await works(mine), await works(hers)]).toEqual([false, true]);
  expect((await renew(mine.refresh_token)).body).toEqual({ error: "invalid_grant" });
  expect(await q("select 1 from claude_codes")).toEqual([]);
  expect((await audited("claude.disconnected")).map((r) => r.actor_id)).toEqual([paul.memberId]);

  await setMemberActive(paul, diane.memberId, false, env.db);
  expect(await works(hers)).toBe(false);
  expect((await renew(hers.refresh_token)).body).toEqual({ error: "invalid_grant" });
  await setMemberActive(paul, diane.memberId, true, env.db);
  expect(await works(hers)).toBe(true);

  const teams = env.tables.teamMembers.filter((r) => r.memberId === diane.memberId);
  const audit = env.tables.teams.find((t) => t.name === "Accounting")!.id;
  const give = (level: "statistics" | "everything", add: boolean) => setAccess(paul, diane.memberId, { firm: null, teams: { [audit]: level }, leave: true, approve: true, export: true, add }, env.db);
  const refused = async (why: string) => {
    expect(await works(hers), why).toBe(false);
    expect((await renew(hers.refresh_token)).body, why).toEqual({ error: "invalid_grant" });
    for (const read of [getClaude, getWaiting, (who: typeof diane) => allowClaude(who, ask(challenge)!, env.db), (who: typeof diane) => discardWaiting(who, [], env.db)]) await expect(read(diane, env.db), why).rejects.toThrow(AccessError);
  };
  await give("everything", false);
  await refused("no switch to add");
  await give("statistics", true);
  expect(await works(hers), "sees totals and may add clients").toBe(true);
  expect((await tool(hers.access_token, "list_teams")).structuredContent).toEqual({ teams: [] });
  for (const role of ["employee", "approver"] as const) {
    await updateMember(paul, diane.memberId, { role, teamIds: teams.map((r) => r.teamId) }, env.db);
    await refused(role);
  }
  await setAccess(paul, diane.memberId, {
    firm: null, teams: Object.fromEntries(env.tables.accessGrants.filter((g) => g.memberId === diane.memberId).map((g) => [g.teamId!, g.level])), leave: true, approve: true, export: true, add: true,
  }, env.db);

  await revoke(post("/oauth/revoke", new URLSearchParams({ token: hers.access_token }).toString()));
  expect(await works(hers)).toBe(false);
  expect((await revoke(post("/oauth/revoke", "token=unknown"))).status).toBe(200);
});

it("ends a connection Claude is still making when the person disconnects", async () => {
  const paul = as("Paul Mwangi");
  const { verifier, challenge } = pkce();
  const code = await allowClaude(paul, ask(challenge)!);
  const waiting = async (n: number) => {
    for (let i = 0; i < 200; i++) {
      if ((await q("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).length >= n) return true;
      await new Promise((done) => setTimeout(done, 10));
    }
    return false;
  };
  const hold = await env.pool.connect();
  try {
    // Holding the audit log stops the connection after it is written and before it is saved.
    await hold.query("begin; lock table audit_log in share mode");
    const connecting = exchange({ grant_type: "authorization_code", client_id: "claude", code, redirect_uri: BACK, code_verifier: verifier });
    expect(await waiting(1)).toBe(true);
    const disconnecting = disconnectClaude(paul, env.db);
    await Promise.race([disconnecting, waiting(2)]);
    await hold.query("commit");
    const [{ body }] = await Promise.all([connecting, disconnecting]);
    expect((await send(body.access_token, "ping")).status).toBe(401);
    expect(await getClaude(paul, env.db)).toMatchObject({ connected: false });
  } finally {
    await hold.query("rollback");
    hold.release();
  }
});

it("keeps every firm, and every person, to their own names, lists and connections", async () => {
  const [paul, other] = [as("Paul Mwangi"), { memberId: zebra.owner }];
  const [mine, theirs] = [await connect(paul), await connect(other)];
  expect((await tool(theirs.access_token, "list_clients")).structuredContent).toEqual({ clients: ["Zebra client"], total: 1 });
  expect((await tool(theirs.access_token, "list_teams")).structuredContent).toEqual({ teams: ["Zebra team"] });
  for (const name of ["list_clients", "list_teams"]) expect(JSON.stringify(await tool(mine.access_token, name))).not.toMatch(/zebra/i);
  // Asking about the other firm's names says nothing about whether they exist.
  for (const team of ["Zebra team", "No such team"]) {
    expect((await list(mine.access_token, [{ name: "Zebra client", team }])).content[0].text).toBe(`“${team}” isn’t a team this person can pick. Use a name from list_teams, or ask the person.`);
  }
  expect((await list(mine.access_token, [{ name: "Zebra client" }])).structuredContent).toMatchObject({ waiting: 1, already_in_daylens: [] });

  await list(theirs.access_token, [{ name: "Zebra secret" }]);
  const [secret] = await getWaiting(other, env.db);
  for (const session of [paul, as("Diane Ingabire")]) {
    expect(JSON.stringify(await getWaiting(session, env.db))).not.toContain("secret");
    await expect(approveWaiting(session, [secret!], env.db)).rejects.toThrow("That list has changed");
    await expect(discardWaiting(session, [secret!.id], env.db)).rejects.toThrow("That list has changed");
  }
  expect(await getWaiting(as("Diane Ingabire"), env.db)).toEqual([]);

  // Row-level security says the same to SQL that skips the module.
  const raw = (query: ReturnType<typeof sql>, member = paul.memberId) => asAdmin(env.db, member, (tx) => tx.execute(query));
  expect((await raw(sql`select member_id from waiting_clients union select member_id from claude_connections`)).rows).toEqual([{ member_id: paul.memberId }]);
  await raw(sql`delete from waiting_clients where id = ${secret!.id}`);
  await raw(sql`delete from claude_connections where member_id = ${other.memberId}`);
  expect((await send(theirs.access_token, "ping")).status).toBe(200);
  expect(await getWaiting(other, env.db)).toHaveLength(1);
  const denied = (query: ReturnType<typeof sql>, member?: string) => raw(query, member).then(() => "allowed", (e: Error & { cause?: Error }) => e.cause?.message);
  expect(await denied(sql`select access_hash from claude_connections`)).toMatch(/permission denied/);
  expect(await denied(sql`select code_hash from claude_codes`)).toMatch(/permission denied/);
  const add = (org: string, member: string, team: string | null) => sql`insert into waiting_clients (org_id, member_id, name, project, team_id) values (${org}, ${member}, 'X', '', ${team})`;
  const own = env.tables.orgs[0]!.id;
  expect(await denied(add(zebra.org, other.memberId, null))).toMatch(/row-level security/);
  expect(await denied(add(own, as("Diane Ingabire").memberId, null))).toMatch(/row-level security/);
  expect(await denied(add(own, paul.memberId, zebra.team))).toMatch(/row-level security/);
  expect(await denied(add(own, as("Brian Otieno").memberId, null), as("Brian Otieno").memberId)).toMatch(/row-level security/);
  await disconnectClaude(paul, env.db);
  expect((await send(theirs.access_token, "ping")).status).toBe(200);
});

it("keeps a sent list waiting, never adds it, and doesn't double it", async () => {
  const { access_token } = await connect(as("Paul Mwangi"));
  const before = await q("select id from clients");
  const clients = [{ name: "Marlow Bakery", project: "2026 audit", team: "accounting" }, { name: "  Sorrel \n Insurance\u202e " }, { name: "sorrel insurance" }, { name: "Lakeside" }, { name: "Hollin Estates" }];
  expect((await list(access_token, [...clients, { name: "Hollin Hotels", team: "Nobody" }])).isError).toBe(true);
  expect(await getWaiting(as("Paul Mwangi"), env.db)).toEqual([]);
  const first = (await list(access_token, clients)).structuredContent;
  expect(first).toEqual({ waiting: 3, already_in_daylens: ["Lakeside"], next: `Nothing is added yet. The person checks and adds the list at ${ORIGIN}/clients/check` });
  expect((await list(access_token, clients)).structuredContent).toEqual(first);
  await list(access_token, [{ name: "MARLOW BAKERY", project: "2026 Audit", team: "Tax" }]);
  expect((await getWaiting(as("Paul Mwangi"), env.db)).map(({ name, project, team, isNew }) => [name, project, team, isNew])).toEqual([
    ["Hollin Estates", "Client work", "Everyone", true], ["MARLOW BAKERY", "2026 Audit", "Tax", true], ["sorrel insurance", "Client work", "Everyone", true],
  ]);
  expect(await q("select id from clients")).toEqual(before);
  expect((await audited("client_list.sent")).map((r) => r.detail)).toEqual(["4 clients, 1 already in Daylens", "4 clients, 1 already in Daylens", "1 client"]);
});

it("refuses lists that are too long, unnamed or not a list, and says why without keeping any of it", async () => {
  const { access_token } = await connect(as("Paul Mwangi"));
  const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ name: `Client ${from + i}` }));
  for (const [clients, why] of [
    [many(101), "Send up to 100 clients at a time."], [[], "Send at least one client."], ["Marlow", "Send at least one client."], [undefined, "Send at least one client."],
    [[{ name: "Marlow" }, { name: " \u200b " }], "Client 2 has no name."], [[null], "Client 1 has no name."], [[{ name: "x".repeat(121) }], "The name of client 1 is longer than 120 characters."],
    [[{ name: "Marlow", project: { a: 1 } }], "The project of client 1 has to be text."],
  ] as const) expect(await list(access_token, clients), why).toEqual({ content: [{ type: "text", text: why }], isError: true });
  expect(await getWaiting(as("Paul Mwangi"), env.db)).toEqual([]);
  await list(access_token, many(100));
  await list(access_token, many(100, 100));
  expect((await list(access_token, many(1, 200))).content[0].text).toMatch(/^Up to 200 clients can wait at once/);
  expect(await getWaiting(as("Paul Mwangi"), env.db)).toHaveLength(200);
  const huge = await mcp(post("/mcp", "x".repeat(300_000), { Authorization: `Bearer ${access_token}` }));
  expect(huge.status).toBe(413);
});

it("adds only what the person picks, with codes, projects and teams, all or nothing", async () => {
  const paul = as("Paul Mwangi");
  const { access_token } = await connect(paul);
  await list(access_token, [
    { name: "Marlow Bakery", project: "2026 audit", team: "Accounting" }, { name: "Marlow Bakery", project: "Payroll" }, { name: "Marsh & Co", team: "Tax" }, { name: "Sorrel Insurance" },
    { name: "Lakeside", project: "Stock count" }, { name: "Not this one" },
  ]);
  const rows = await getWaiting(paul, env.db);
  expect(rows.find((r) => r.name === "Marsh & Co")).toMatchObject({ project: "Client work", team: "Tax" });
  expect(rows.find((r) => r.name === "Sorrel Insurance")).toMatchObject({ project: "Client work", team: "Everyone" });
  expect(rows.find((r) => r.name === "Lakeside")).toMatchObject({ isNew: false, team: "Accounting, Tax" });
  const picked = rows.filter((r) => r.name !== "Not this one");

  const lakeside = env.tables.clients.find((c) => c.code === "LKB")!.id;
  await setClientArchived(paul, lakeside, true, env.db);
  await expect(approveWaiting(paul, picked, env.db)).rejects.toThrow("Lakeside Breweries is archived. Restore it first.");
  expect(await q("select 1 from clients where name like 'Mar%'")).toEqual([]);
  expect(await getWaiting(paul, env.db)).toHaveLength(6);
  await setClientArchived(paul, lakeside, false, env.db);

  // Two windows press Add together: one adds them, the other is told the list changed.
  const both = await Promise.allSettled([approveWaiting(paul, picked, env.db), approveWaiting(paul, picked, env.db)]);
  expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(both.find((r) => r.status === "fulfilled")).toMatchObject({ value: { clients: 3, projects: 5 } });
  const everyone = env.tables.teams.map((t) => t.name).sort();
  expect(await q(`select c.name, c.code, p.name as project, p.code as project_code, array_agg(t.name order by t.name) as teams from clients c
    left join projects p on p.client_id = c.id left join assignments a on a.project_id = p.id left join teams t on t.id = a.team_id
    where c.name in ('Marlow Bakery', 'Marsh & Co', 'Sorrel Insurance') or p.name = 'Stock count' group by c.name, c.code, p.name, p.code order by c.name, p.name`)).toEqual([
    { name: "Lakeside Breweries", code: "LKB", project: "Stock count", project_code: "LKB-1", teams: ["Accounting", "Tax"] },
    { name: "Marlow Bakery", code: "MAR", project: "2026 audit", project_code: "MAR-1", teams: ["Accounting"] },
    { name: "Marlow Bakery", code: "MAR", project: "Payroll", project_code: "MAR-2", teams: everyone },
    { name: "Marsh & Co", code: "MAR2", project: "Client work", project_code: "MAR2-1", teams: ["Tax"] },
    { name: "Sorrel Insurance", code: "SOR", project: "Client work", project_code: "SOR-1", teams: everyone },
  ]);
  expect(await q("select c.name, t.name as team from client_teams x join clients c on c.id = x.client_id join teams t on t.id = x.team_id where c.name in ('Marlow Bakery', 'Marsh & Co', 'Sorrel Insurance') order by c.name"))
    .toEqual([{ name: "Marlow Bakery", team: "Accounting" }, { name: "Marsh & Co", team: "Tax" }]);
  expect((await audited("client.created")).map((r) => [r.actor_id, r.detail])).toEqual(Array(3).fill([paul.memberId, "From Claude’s list"]));

  const [left] = await getWaiting(paul, env.db);
  await discardWaiting(paul, [left!.id, "not-an-id"], env.db);
  expect(await getWaiting(paul, env.db)).toEqual([]);
  await expect(discardWaiting(paul, [], env.db)).rejects.toThrow("That list has changed");
  const log = await getAudit(paul, { from: "2020-01-01", to: "2030-12-31" }, 500, env.db);
  const said = (what: string) => log.rows.filter((r) => r.what === what).map((r) => [r.who, r.target, r.detail]);
  expect(said("Client list added")).toEqual([["Paul Mwangi", "Paul Mwangi", "3 clients, 5 projects"]]);
  expect(said("Client list discarded")).toEqual([["Paul Mwangi", "Paul Mwangi", "1 client"]]);
  expect(said("Claude connected")).toEqual([["Paul Mwangi", "Paul Mwangi", ""]]);
});

it("adds exactly what the list shows, whatever order its rows are in and whatever was added since", async () => {
  const paul = as("Paul Mwangi");
  const { access_token } = await connect(paul);
  const everyone = env.tables.teams.map((t) => t.name).sort().join(", ");
  const made = async (client: string) => (await q<{ project: string; team: string | null }>(`select p.name as project, string_agg(t.name, ', ' order by t.name) as team from clients c join projects p on p.client_id = c.id
    left join assignments a on a.project_id = p.id left join teams t on t.id = a.team_id where c.name = $1 group by p.name order by p.name`, [client]))
    .map((r) => ({ ...r, team: r.team === everyone ? "Everyone" : r.team }));
  const shown = async () => (await getWaiting(paul, env.db)).map((r) => ({ project: r.project, team: r.team })).sort((a, b) => a.project!.localeCompare(b.project!));
  const orders = (name: string) => [[{ name, project: "Audit 2026" }, { name, team: "Tax" }], [{ name, team: "Tax" }, { name, project: "Audit 2026" }]];
  for (const [client, rows] of [["Pella Mills", orders("Pella Mills")[0]!], ["Quill Press", orders("Quill Press")[1]!]] as const) {
    await list(access_token, rows);
    const before = await shown();
    expect(before).toEqual([{ project: "Audit 2026", team: "Everyone" }, { project: "Client work", team: "Tax" }]);
    await approveWaiting(paul, await getWaiting(paul, env.db), env.db);
    expect(await made(client), client).toEqual(before);
  }

  // The client, its project and the team on it can all have been added while the list waited.
  await list(access_token, [{ name: "Rowan Dairy", team: "Tax" }, { name: "Rowan Dairy", project: "client work", team: "Accounting" }]);
  const [one, two] = await getWaiting(paul, env.db);
  await approveWaiting(paul, [one!], env.db);
  await approveWaiting(paul, [two!], env.db);
  await list(access_token, [{ name: "Umber Tools", team: "Tax" }, { name: "Umber Tools", project: "Client work", team: "Tax" }]);
  await approveWaiting(paul, await getWaiting(paul, env.db), env.db);
  expect(await made("Umber Tools")).toEqual([{ project: "Client work", team: "Tax" }]);
  expect(await made("Rowan Dairy")).toEqual([{ project: "Client work", team: "Accounting, Tax" }]);
});

it("puts nobody on a private client, or on a project someone is on, and adds no project to a client that has one", async () => {
  const paul = as("Paul Mwangi");
  const { access_token } = await connect(paul);
  await list(access_token, [{ name: "Heron Holdings", project: "Share sale" }, { name: "Wren Foods", project: "Payroll" }, { name: "Yarrow Farm" }]);
  const client = async (name: string, isPrivate: boolean) => (await q<{ id: string }>("insert into clients (org_id, name, code, private, aliases, domains, billable) values ($1, $2, $3, $4, '{}', '{}', true) returning id", [env.tables.orgs[0]!.id, name, name.slice(0, 3).toUpperCase(), isPrivate]))[0]!.id;
  const project = async (clientId: string, name: string, code: string) => (await q<{ id: string }>("insert into projects (org_id, client_id, name, code, keywords, billable) values ($1, $2, $3, $4, '{}', true) returning id", [env.tables.orgs[0]!.id, clientId, name, code]))[0]!.id;
  await client("Heron Holdings", true);
  const payroll = await project(await client("Wren Foods", false), "Payroll", "WRE-9");
  await q("insert into assignments (org_id, project_id, member_id) values ($1, $2, $3)", [env.tables.orgs[0]!.id, payroll, paul.memberId]);
  await project(await client("Yarrow Farm", false), "Harvest", "YAR-9");
  const rows = await getWaiting(paul, env.db);
  expect(rows.map((r) => [r.name, r.project, r.team])).toEqual([["Heron Holdings", "Share sale", null], ["Wren Foods", "Payroll", null], ["Yarrow Farm", null, null]]);
  expect(await approveWaiting(paul, rows, env.db)).toEqual({ clients: 0, projects: 1 });
  expect(await q("select 1 from assignments a join projects p on p.id = a.project_id join clients c on c.id = p.client_id where a.team_id is not null and c.name in ('Heron Holdings', 'Wren Foods', 'Yarrow Farm')")).toEqual([]);
});

it("adds or discards nothing when any picked row has gone", async () => {
  const paul = as("Paul Mwangi");
  const { access_token } = await connect(paul);
  await list(access_token, [{ name: "Sable Freight" }, { name: "Teal Optics" }]);
  const [gone, stays] = await getWaiting(paul, env.db);
  await discardWaiting(paul, [gone!.id], env.db);
  await expect(approveWaiting(paul, [gone!, stays!], env.db)).rejects.toThrow("That list has changed");
  await expect(discardWaiting(paul, [gone!.id, stays!.id], env.db)).rejects.toThrow("That list has changed");
  expect(await q("select 1 from clients where name = 'Teal Optics'")).toEqual([]);
  expect((await getWaiting(paul, env.db)).map((r) => r.id)).toEqual([stays!.id]);
  expect(await approveWaiting(paul, [stays!, stays!], env.db)).toEqual({ clients: 1, projects: 1 });
});

it("adds nothing when a row would no longer make what the person saw", async () => {
  const paul = as("Paul Mwangi");
  const { access_token } = await connect(paul);
  const org = env.tables.orgs[0]!.id;
  const [payroll] = await q<{ id: string }>("insert into teams (org_id, name) values ($1, 'Payroll') returning id", [org]);
  await list(access_token, [{ name: "Alder Clinic", team: "Payroll" }, { name: "Briar Motors" }]);
  const seen = await getWaiting(paul, env.db);
  expect(seen.map((r) => r.team)).toEqual(["Payroll", "Everyone"]);
  // Without its team, the first client would go to everyone.
  await q("delete from teams where id = $1", [payroll!.id]);
  await expect(approveWaiting(paul, [seen[0]!], env.db)).rejects.toThrow("That list has changed");
  // The second no longer goes to the team that's gone.
  await expect(approveWaiting(paul, [seen[1]!], env.db)).rejects.toThrow("That list has changed");
  expect(await q("select 1 from clients where name in ('Alder Clinic', 'Briar Motors')")).toEqual([]);
  const now = await getWaiting(paul, env.db);
  expect(now.map((r) => [r.name, r.team])).toEqual([["Alder Clinic", "Everyone"], ["Briar Motors", "Everyone"]]);
  await expect(approveWaiting(paul, now.map((r) => ({ ...r, project: "Something else" })), env.db)).rejects.toThrow("That list has changed");
  expect(await approveWaiting(paul, now, env.db)).toEqual({ clients: 2, projects: 2 });
});

it("gives a team admin's Claude their own teams, and refuses a team they have lost since", async () => {
  const diane = as("Diane Ingabire");
  const { access_token } = await connect(diane);
  expect((await tool(access_token, "list_teams")).structuredContent).toEqual({ teams: ["Accounting", "Tax"] });
  expect((await list(access_token, [{ name: "Tamsin Foods", team: "Advisory" }, { name: "Fern Books", team: "Tax" }])).content[0].text).toMatch(/^“Advisory” isn’t a team this person can pick/);
  await list(access_token, [{ name: "Tamsin Foods" }, { name: "Fern Books", team: "Tax" }]);
  const before = await getWaiting(diane, env.db);
  expect(before.map((r) => [r.name, r.team])).toEqual([["Fern Books", "Tax"], ["Tamsin Foods", "Accounting, Tax"]]);
  const tax = env.tables.teams.find((t) => t.name === "Tax")!.id;
  await q("delete from access_grants where member_id = $1 and team_id = $2", [diane.memberId, tax]);
  const fewer = await getWaiting(diane, env.db);
  expect(fewer.map((r) => [r.name, r.team])).toEqual([["Fern Books", null], ["Tamsin Foods", "Accounting"]]);
  for (const rows of [before, fewer, [fewer[0]!]]) await expect(approveWaiting(diane, rows, env.db)).rejects.toThrow(AccessError);
  await expect(approveWaiting(diane, [before[1]!], env.db)).rejects.toThrow("That list has changed");
  expect(await q("select 1 from clients where name in ('Tamsin Foods', 'Fern Books')")).toEqual([]);
  await q("insert into access_grants (org_id, member_id, team_id, level) values ($1, $2, $3, 'everything')", [env.tables.orgs[0]!.id, diane.memberId, tax]);
  // Getting the team back widens what Add would do, so neither row can be added as it was shown without it.
  for (const row of fewer) await expect(approveWaiting(diane, [row], env.db)).rejects.toThrow("That list has changed");
  expect(await q("select 1 from clients where name in ('Tamsin Foods', 'Fern Books')")).toEqual([]);
  expect(await approveWaiting(diane, await getWaiting(diane, env.db), env.db)).toEqual({ clients: 2, projects: 2 });
  expect(await q("select t.name from assignments a join projects p on p.id = a.project_id join clients c on c.id = p.client_id join teams t on t.id = a.team_id where c.name = 'Tamsin Foods' order by t.name"))
    .toEqual([{ name: "Accounting" }, { name: "Tax" }]);
});

it("speaks the July 2026 version of MCP and the ones that open with initialize", async () => {
  const { access_token } = await connect(as("Paul Mwangi"));
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  const now = (method: string, params: object = {}, headers: Record<string, string> = {}) => send(access_token, method, { ...params, _meta: meta }, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...headers });

  expect((await now("server/discover")).body.result).toMatchObject({ resultType: "complete", supportedVersions: expect.arrayContaining(["2026-07-28", "2025-11-25"]), capabilities: { tools: {} } });
  expect((await now("server/discover")).body.result.cacheScope).not.toBe("public");
  expect((await now("tools/list")).body.result.tools).toHaveLength(3);
  expect((await now("tools/call", { name: "list_teams" }, { "Mcp-Name": "list_teams" })).body.result).toMatchObject({ resultType: "complete", isError: false });
  for (const headers of [{ "Mcp-Name": "send_clients" }, {}, { "Mcp-Name": "list_teams", "Mcp-Method": "tools/list" }, { "Mcp-Name": "list_teams", "MCP-Protocol-Version": "2025-11-25" }] as Record<string, string>[]) {
    expect(await now("tools/call", { name: "list_teams" }, headers)).toMatchObject({ status: 400, body: { error: { code: -32020 } } });
  }
  expect(await now("resources/list")).toMatchObject({ status: 404, body: { error: { code: -32601 } } });
  expect(await send(access_token, "tools/list", {}, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" })).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
  expect(await send(access_token, "tools/list", {}, { "MCP-Protocol-Version": "1900-01-01" })).toMatchObject({ status: 400, body: { error: { code: -32022, data: { requested: "1900-01-01" } } } });

  expect((await send(access_token, "initialize", { protocolVersion: "2025-06-18" })).body.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "daylens" } });
  expect((await send(access_token, "initialize", { protocolVersion: "1900-01-01" })).body.result.protocolVersion).toBe("2025-11-25");
  expect((await mcp(post("/mcp", JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), { Authorization: `Bearer ${access_token}` }))).status).toBe(202);
  expect((await send(access_token, "tools/call", { name: "approve_clients" })).body.error).toMatchObject({ code: -32602 });
  for (const [body, status] of [["{", 400], ["[]", 400], ["null", 400]] as const) expect((await mcp(post("/mcp", body, { Authorization: `Bearer ${access_token}` }))).status).toBe(status);
  expect((await send(access_token, "ping", {}, { Origin: "https://evil.example" })).status).toBe(403);
});

it("is off until the site has its own address", async () => {
  vi.stubEnv("DAYLENS_WEB_URL", "");
  expect([(await send(null, "ping")).status, resource().status, authServer().status, (await token(post("/oauth/token", ""))).status]).toEqual([404, 404, 404, 404]);
  vi.stubEnv("DAYLENS_WEB_URL", ORIGIN);
});

it("leaves Claude's requests out of the web sign-in, and keeps the page where a person allows it in", () => {
  for (const url of ["/mcp", "/oauth/register", "/oauth/token", "/oauth/revoke", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server"]) expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(false);
  for (const url of ["/oauth/authorize", "/clients/check", "/settings"]) expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(true);
});

it("clears lists nobody used after 30 days, and connections and codes past their end", async () => {
  await list((await connect(as("Paul Mwangi"))).access_token, [{ name: "Old" }, { name: "New" }]);
  await allowClaude(as("Paul Mwangi"), ask(pkce().challenge)!);
  await q("update waiting_clients set sent_at = $1 where name = 'Old'", [new Date(NOW - 31 * 86_400_000)]);
  await q("update waiting_clients set sent_at = $1 where name = 'New'", [new Date(NOW - 29 * 86_400_000)]);
  await q("update claude_connections set refresh_expires = $1", [new Date(NOW - 1000)]);
  await q("update claude_codes set expires_at = $1", [new Date(NOW - 1000)]);
  await pruneOrgs(env.db, { now: NOW, apply: true });
  expect((await getWaiting(as("Paul Mwangi"), env.db)).map((r) => r.name)).toEqual(["New"]);
  expect(await q("select id::text from claude_connections union select code_hash from claude_codes")).toEqual([]);
});

it("shows names from Claude as plain text, and one way in and out of the connection", () => {
  const html = renderToStaticMarkup(createElement(CheckScreen, { rows: [{ id: "1", name: "<img src=x onerror=alert(1)>", isNew: true, project: null, teamIds: [], team: "Accounting" }] }));
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  expect(html).toContain(">Add 1<");
  const off = renderToStaticMarkup(createElement(ClaudeTab, { connected: false, address: `${ORIGIN}/mcp`, waiting: 0 }));
  expect(off).toContain(`connectorUrl=${encodeURIComponent(`${ORIGIN}/mcp`)}`);
  expect(off).not.toContain("Disconnect");
  expect(renderToStaticMarkup(createElement(ClaudeTab, { connected: true, address: `${ORIGIN}/mcp`, waiting: 2 }))).toMatch(/Disconnect.*2 from Claude to check/);
});

it("limits a timesheet connection to requesting the signer's own changes and keeps consent separate across renewals", async () => {
  const [week] = await q<{ id: string; memberId: string; weekStart: string; version: number }>(
    `select t.id, t.member_id as "memberId", t.week_start::text as "weekStart", t.version from timesheets t
     join members m on m.id = t.member_id where t.status = 'submitted' and m.status = 'active' and m.role = 'employee' limit 1`);
  const person = { memberId: week!.memberId };
  const owner = { memberId: env.tables.members.find((m) => m.role === "owner")!.id };
  const { access_token, refresh_token } = await connect(person, true);
  expect(await changeConnection(person)).toBe(true);
  expect((await send(access_token, "tools/list")).body.result.tools.map((t: { name: string }) => t.name)).toEqual(["request_week_change"]);
  expect((await send(access_token, "tools/call", { name: "list_clients" })).body.error.code).toBe(-32602);
  const renewed = await renew(refresh_token);
  expect(renewed.status).toBe(200);
  const token = renewed.body.access_token;
  const name = "request_week_change";
  const args = { weekStart: week!.weekStart, reason: "Move a meeting to the right task" };
  const clientConnection = await connect(owner);
  expect((await send(clientConnection.access_token, "tools/call", { name, arguments: args })).body.error.code).toBe(-32602);
  for (const fields of [{ memberId: owner.memberId }, { version: 3 }, { weekStart: "today" }, { reason: " " }, { reason: "a".repeat(1001) }]) {
    expect(await tool(token, name, { ...args, ...fields })).toMatchObject({ isError: true });
  }
  await expect(writeFirm(person, "request-change", { ...args, version: -1 })).rejects.toThrow();
  expect(await tool(token, name, args)).toMatchObject({ isError: false, structuredContent: { requested: true } });
  expect(await writeFirm(person, "request-change", { ...args, version: week!.version })).toMatchObject({ data: { status: "submitted", changeRequest: args.reason } });
  expect(await tool(token, name, { ...args, reason: "Another request" })).toMatchObject({ isError: true });
  expect(await audited("timesheet.change_requested")).toEqual([{ actor_id: person.memberId, target: `timesheet:${week!.id}`, detail: null }]);
  const visible = (id: string) => asAdmin(env.db, id, async (tx) => (await tx.execute(sql`select reason from week_changes`)).rows);
  expect(await visible(person.memberId)).toEqual([{ reason: args.reason }]);
  expect(await visible(zebra.owner)).toEqual([]);
  expect(await visible(env.tables.members.find((m) => m.role === "employee" && m.id !== person.memberId)!.id)).toEqual([]);
  expect((await getTimesheets(owner, { weekStart: args.weekStart }, env.db)).people.some((p) => p.changeRequested)).toBe(true);
  expect(await getTimesheetReview(owner, week!.id, env.db)).toMatchObject({ changeRequest: args.reason });
  await expect(approveTimesheets(owner, [week!], env.db)).rejects.toThrow("A change was requested");
  await rejectTimesheet(owner, week!, "Please update the task", env.db);
  expect((await getMyWeek(person, args.weekStart, env.db)).changeRequest).toBeUndefined();
  expect(await tool(token, name, args)).toMatchObject({ isError: true });
  await changeConnection(person, true);
  expect((await send(token, "tools/list")).status).toBe(401);
  expect((await renew(renewed.body.refresh_token)).status).toBe(400);
  expect((await send(clientConnection.access_token, "tools/list")).status).toBe(200);
});

it("keeps a request visible when an approved week is reopened until the employee can edit again", async () => {
  const [week] = await q<{ id: string; memberId: string; weekStart: string; version: number }>(
    `select t.id, t.member_id as "memberId", t.week_start::text as "weekStart", t.version from timesheets t
     join members m on m.id = t.member_id where t.status = 'approved' and m.status = 'active' and m.role = 'employee' limit 1`);
  const person = { memberId: week!.memberId };
  const owner = { memberId: env.tables.members.find((m) => m.role === "owner")!.id };
  const reason = "Fix a duplicate entry";
  await writeFirm(person, "request-change", { weekStart: week!.weekStart, reason, version: week!.version });
  const pending = (id: string) => asAdmin(env.db, id, async (tx) =>
    (await tx.execute(sql`select app_week_change_pending(${week!.id}) as pending`)).rows[0]!.pending);
  expect(await pending(owner.memberId)).toBe(true);
  expect(await pending(zebra.owner)).toBe(false);
  expect(await pending(person.memberId)).toBe(false);
  await reopenTimesheet(owner, week!, "Requested correction", env.db);
  const review = await getTimesheetReview(owner, week!.id, env.db);
  expect(review).toMatchObject({ status: "submitted", changeRequest: reason });
  await rejectTimesheet(owner, { id: week!.id, version: review.version }, "Please correct the entry", env.db);
  expect((await getMyWeek(person, week!.weekStart, env.db)).changeRequest).toBeUndefined();
});
