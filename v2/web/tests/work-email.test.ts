import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ClerkAPIResponseError, TokenVerificationErrorReason } from "@clerk/backend/errors";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { POST as exchange } from "@/app/api/desktop/sign-in/route";
import { confirmDesktop, desktopRequest } from "@/lib/desktop-sign-in";
import { GET } from "@/app/api/desktop/me/route";
import { currentSession, devSignInEnabled, endSession, startSession } from "@/lib/auth";
import { getMe } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { appDb } from "@/lib/db/client";
import { seededDatabase } from "./db";

const clerk = vi.hoisted(() => ({
  auth: vi.fn(),
  signInTokens: { createSignInToken: vi.fn() },
  cookies: vi.fn(),
  authenticateRequest: vi.fn(),
  sessions: { getSession: vi.fn() },
  users: { getUser: vi.fn() },
}));
vi.mock("@clerk/backend", () => ({ createClerkClient: () => clerk }));
vi.mock("@clerk/nextjs/server", () => ({ auth: clerk.auth, clerkClient: async () => clerk }));
vi.mock("next/headers", () => ({ cookies: clerk.cookies, headers: async () => new Headers() }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

const origin = "daylens://app";
const web = "https://work.example.test";
const issuer = "https://login.example.test";
const claims = { sid: "sess_example", sub: "user_example", iss: issuer, azp: origin };
const authorization = "Bearer sample.session.signature";
let env: Awaited<ReturnType<typeof seededDatabase>>;
const employee = () => env.tables.members.find((m) => m.role === "employee")!;

beforeAll(async () => {
  env = await seededDatabase();
  const person = employee();
  const other = randomUUID();
  await env.pool.query("update members set clerk_subject = $1, email = $2 where id = $3", [claims.sub, ` ${person.email.toUpperCase()} `, person.id]);
  await env.pool.query("insert into orgs (id, name, short_name, domains, policy, retention) values ($1, 'Other firm', 'Other', '{}', '{}', '{}')", [other]);
  await env.pool.query(`insert into members (org_id, email, name, title, role, status, clerk_subject) values
    ($1, $2, 'Other owner', 'Owner', 'owner', 'active', 'user_other'),
    ($1, 'former@example.test', 'Former employee', 'Staff', 'employee', 'deactivated', 'user_former')`, [other, person.email]);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

function signIn(sub: string, emailAddress: string) {
  clerk.authenticateRequest.mockResolvedValue({ isAuthenticated: true, toAuth: () => ({ sessionClaims: { ...claims, sub } }) });
  clerk.sessions.getSession.mockResolvedValue({ id: claims.sid, userId: sub, status: "active" });
  clerk.users.getUser.mockResolvedValue({ id: sub, primaryEmailAddress: { emailAddress, verification: { status: "verified" } } });
}

beforeEach(() => {
  vi.stubEnv("DAYLENS_WEB_URL", web);
  vi.stubEnv("DAYLENS_DEV_SIGN_IN", "1");
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_" + Buffer.from("login.example.test$").toString("base64"));
  vi.stubEnv("CLERK_SECRET_KEY", "test-only");
  vi.mocked(appDb).mockReturnValue(env.db);
  signIn(claims.sub, employee().email);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

async function me(status: number, headers: Record<string, string> = { authorization, origin }) {
  const response = await GET(new Request("https://example.test/api/desktop/me", { headers }));
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json();
  if (status !== 200) expect(body).toEqual({ error: "Sign-in failed." });
  return body;
}

it("returns only the provisioned member in the right firm, even when another firm uses the same email", async () => {
  const { id, orgId, name, email, role } = employee();
  expect(await me(200, { authorization, origin, cookie: "__session=ignored" })).toEqual({
    memberId: id, orgId, name, email: email.toLowerCase(), role, orgName: env.tables.orgs[0]!.name,
  });
  const [request, options] = clerk.authenticateRequest.mock.calls[0]!;
  expect(Object.fromEntries(request.headers)).toEqual({ authorization });
  expect(options).toEqual({ acceptsToken: "session_token", issuer, authorizedParties: [origin] });
  expect(clerk.sessions.getSession).toHaveBeenCalledWith(claims.sid);
  expect(clerk.users.getUser).toHaveBeenCalledWith(claims.sub);
  signIn("user_other", ` ${email.toUpperCase()} `);
  expect(await me(200)).toMatchObject({ orgName: "Other firm", role: "owner" });
});

it("rejects cookie fallback, malformed credentials and missing or foreign origins before calling Clerk", async () => {
  await me(401, { origin, cookie: "__session=sample.session.signature; daylens_session=example" });
  await me(401, { origin, authorization: "Basic sample.session.signature" });
  await me(401, { authorization });
  await me(401, { authorization, origin: "https://example.test" });
  expect(clerk.authenticateRequest).not.toHaveBeenCalled();
});

it("rejects failed verification, incorrect issuers, missing or wrong authorized parties and incomplete sessions", async () => {
  clerk.authenticateRequest.mockResolvedValueOnce({ isAuthenticated: false, reason: TokenVerificationErrorReason.TokenExpired });
  await me(401);
  for (const change of [{ azp: undefined }, { azp: "https://example.test" }, { iss: "https://other.example.test" }, { sid: undefined }, { sts: "pending" }]) {
    clerk.authenticateRequest.mockResolvedValueOnce({ isAuthenticated: true, toAuth: () => ({ sessionClaims: { ...claims, ...change } }) });
    await me(401);
  }
  expect(clerk.sessions.getSession).not.toHaveBeenCalled();
  expect(clerk.users.getUser).not.toHaveBeenCalled();
});

it("starts the user lookup while the verified token’s session lookup is pending", async () => {
  const gate = Promise.withResolvers<void>();
  clerk.sessions.getSession.mockImplementationOnce(async () => {
    await gate.promise;
    return { id: claims.sid, userId: claims.sub, status: "active" };
  });
  const request = me(200);
  await vi.waitFor(() => expect(clerk.sessions.getSession).toHaveBeenCalled());
  const started = clerk.users.getUser.mock.calls.length;
  gate.resolve();
  await request;
  expect(started).toBe(1);
});

it("preserves the session result when both identity reads fail", async () => {
  clerk.sessions.getSession.mockResolvedValueOnce({ id: claims.sid, userId: claims.sub, status: "revoked" });
  clerk.users.getUser.mockRejectedValueOnce(new Error("User unavailable"));
  await me(401);
  clerk.sessions.getSession.mockRejectedValueOnce(new Error("Session unavailable"));
  clerk.users.getUser.mockRejectedValueOnce(new ClerkAPIResponseError("Deleted", { status: 404, data: [] }));
  await me(503);
  expect(appDb).not.toHaveBeenCalled();
});

it("rejects revoked, mismatched and deleted Clerk identities and requires a verified primary address", async () => {
  for (const change of [{ status: "revoked" }, { userId: "user_other" }]) {
    clerk.sessions.getSession.mockResolvedValueOnce({ id: claims.sid, userId: claims.sub, status: "active", ...change });
    await me(401);
  }
  clerk.users.getUser.mockRejectedValueOnce(new ClerkAPIResponseError("Deleted", { status: 404, data: [] }));
  await me(401);
  const secondary = { emailAddress: employee().email, verification: { status: "verified" } };
  for (const flag of ["banned", "locked", "deprovisioned"]) {
    clerk.users.getUser.mockResolvedValueOnce({ id: claims.sub, [flag]: true, primaryEmailAddress: secondary });
    await me(401);
  }
  for (const verification of [null, { status: "unverified" }, { status: "skipped" }]) {
    clerk.users.getUser.mockResolvedValueOnce({ id: claims.sub, primaryEmailAddress: { ...secondary, verification }, emailAddresses: [secondary] });
    await me(401);
  }
  expect(appDb).not.toHaveBeenCalled();
});

it("denies people without an active membership matching both subject and address", async () => {
  signIn("user_unknown", employee().email);
  await me(403);
  signIn(claims.sub, "different@example.test");
  await me(403);
  signIn("user_former", "former@example.test");
  await me(403);
  const unlinked = env.tables.members.find((m) => m.role === "approver")!;
  signIn("user_new", unlinked.email);
  await me(403);
  const { rows } = await env.pool.query("select clerk_subject from members where id = $1", [unlinked.id]);
  expect(rows).toEqual([{ clerk_subject: null }]);
});

it.each(["CLERK_SECRET_KEY", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"])("fails closed without %s", async (key) => {
  vi.stubEnv(key, undefined);
  await me(503);
  expect(clerk.authenticateRequest).not.toHaveBeenCalled();
});

it("returns an opaque 503 for unavailable dependencies", async () => {
  clerk.authenticateRequest.mockResolvedValueOnce({ isAuthenticated: false, reason: TokenVerificationErrorReason.RemoteJWKFailedToLoad });
  await me(503);
  clerk.users.getUser.mockRejectedValueOnce(new Error("Clerk unavailable"));
  await me(503);
  vi.mocked(appDb).mockImplementationOnce(() => { throw new Error("Database unavailable"); });
  await me(503);
});

function webSession(sub: string, changes: Record<string, unknown> = {}) {
  clerk.auth.mockResolvedValue({
    isAuthenticated: true, userId: sub, sessionId: claims.sid,
    sessionClaims: { ...claims, sub, azp: web, ...changes },
  });
}

it("signs in provisioned staff but only gives dashboard access to admins and owners", async () => {
  for (const role of ["owner", "admin", "approver", "employee"]) {
    const member = env.tables.members.find((m) => m.role === role)!;
    const sub = role === "employee" ? claims.sub : "user_web_" + role;
    await env.pool.query("update members set clerk_subject = $1 where id = $2", [sub, member.id]);
    signIn(sub, member.email);
    webSession(sub);
    const session = await currentSession();
    expect(session).toEqual({ memberId: member.id });
    if (role === "owner" || role === "admin") await expect(getMe(session!, env.db)).resolves.toMatchObject({ member: { role } });
    else await expect(getMe(session!, env.db)).rejects.toThrow(AccessError);
  }
  expect(clerk.cookies).not.toHaveBeenCalled();
});

it("rejects wrong origins, impersonation, inactive sessions and mismatched or unverified primary addresses on web", async () => {
  for (const change of [{ azp: undefined }, { azp: origin }, { iss: "https://wrong.example" }, { act: { sub: "user_actor" } }, { sts: "pending" }]) {
    webSession(claims.sub, change);
    expect(await currentSession()).toBeNull();
  }
  expect(clerk.sessions.getSession).not.toHaveBeenCalled();
  webSession(claims.sub);
  for (const change of [{ actor: { sub: "user_actor" } }, { status: "revoked" }]) {
    clerk.sessions.getSession.mockResolvedValueOnce({ id: claims.sid, userId: claims.sub, status: "active", ...change });
    expect(await currentSession()).toBeNull();
  }
  clerk.users.getUser.mockResolvedValueOnce({ id: claims.sub, primaryEmailAddress: { emailAddress: employee().email, verification: { status: "skipped" } } });
  expect(await currentSession()).toBeNull();
  signIn(claims.sub, "changed@example.test");
  expect(await currentSession()).toBeNull();
  signIn("user_former", "former@example.test");
  webSession("user_former");
  expect(await currentSession()).toBeNull();
  expect(clerk.cookies).not.toHaveBeenCalled();
});

it("ignores dev cookies in live, partially configured and production environments", async () => {
  clerk.auth.mockResolvedValue({ isAuthenticated: false });
  expect(await currentSession()).toBeNull();
  clerk.auth.mockRejectedValueOnce(new Error("Unavailable"));
  expect(await currentSession()).toBeNull();
  await expect(startSession(employee().id)).rejects.toThrow("off");
  vi.stubEnv("CLERK_SECRET_KEY", undefined);
  expect(await currentSession()).toBeNull();
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("DAYLENS_WEB_URL", undefined);
  vi.stubEnv("NODE_ENV", "production");
  expect(await currentSession()).toBeNull();
  expect(clerk.cookies).not.toHaveBeenCalled();
});

it("still signs a fixture in and out only in explicitly enabled development mode", async () => {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("CLERK_SECRET_KEY", undefined);
  vi.stubEnv("DAYLENS_WEB_URL", undefined);
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("DAYLENS_DEV_SIGN_IN", undefined);
  expect(devSignInEnabled()).toBe(false);
  vi.stubEnv("DAYLENS_DEV_SIGN_IN", "1");
  const jar = { set: vi.fn(), get: vi.fn(), delete: vi.fn() };
  clerk.cookies.mockResolvedValue(jar);
  await startSession(employee().id);
  jar.get.mockReturnValue({ value: jar.set.mock.calls[0]![1] });
  expect(await currentSession()).toEqual({ memberId: employee().id });
  await endSession();
  expect(jar.delete).toHaveBeenCalledWith("daylens_session");
  expect(await currentSession()).toBeNull();
  expect(clerk.auth).not.toHaveBeenCalled();
});

const verifier = randomBytes(32).toString("base64url");
const desktop = { port: "51862", state: randomBytes(32).toString("base64url"), challenge: createHash("sha256").update(verifier).digest("base64url") };
const signedIn = () => ({ subject: claims.sub, sessionId: claims.sid, signedInAt: Date.now(), email: employee().email });
const redeem = (code: string, proof = verifier, from = origin) => exchange(new Request(web + "/api/desktop/sign-in", {
  method: "POST", headers: { origin: from }, body: new URLSearchParams({ code, verifier: proof }),
}));

it("limits the browser return to a loopback port and the verified member shown", async () => {
  for (const port of ["80", "65536", "01111", "1234@other.test", ["5432"]]) expect(desktopRequest({ ...desktop, port })).toBeNull();
  expect(desktopRequest({ ...desktop, state: "" })).toBeNull();
  expect(desktopRequest({ ...desktop, challenge: "plain" })).toBeNull();
  expect(await confirmDesktop(signedIn(), randomUUID(), desktop)).toBeNull();
  expect(await confirmDesktop({ ...signedIn(), subject: "user_other" }, employee().id, desktop)).toBeNull();
  expect(await confirmDesktop({ ...signedIn(), email: "other@example.test" }, employee().id, desktop)).toBeNull();
});

async function codeForMember() {
  const back = new URL((await confirmDesktop(signedIn(), employee().id, desktop))!);
  expect(back.origin + back.pathname).toBe("http://127.0.0.1:51862/sign-in");
  expect(back.searchParams.get("state")).toBe(desktop.state);
  expect([...back.searchParams.keys()]).toEqual(["state", "code"]);
  return back.searchParams.get("code")!;
}

it("returns a native ticket once to the original desktop and never puts the ticket in the browser", async () => {
  const code = await codeForMember();
  expect((await redeem(code, verifier, web)).status).toBe(403);
  expect((await redeem(code, randomBytes(32).toString("base64url"))).status).toBe(403);
  clerk.signInTokens.createSignInToken.mockResolvedValue({ token: "fixture-ticket" });
  const responses = await Promise.all([redeem(code), redeem(code)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 403]);
  const reply = responses.find((r) => r.ok)!;
  expect(reply.headers.get("cache-control")).toBe("no-store");
  expect(await reply.json()).toEqual({ ticket: "fixture-ticket", memberId: employee().id, orgId: employee().orgId });
  expect(clerk.signInTokens.createSignInToken).toHaveBeenCalledExactlyOnceWith({ userId: claims.sub, expiresInSeconds: 60 });
});

it("a timed-out code or a member deactivated before the app returns can’t obtain a ticket", async () => {
  const expired = await codeForMember();
  await env.pool.query("update desktop_codes set expires_at = now() - interval '1 second'");
  expect((await redeem(expired)).status).toBe(403);
  const removed = await codeForMember();
  try {
    await env.pool.query("update members set status = 'deactivated' where id = $1", [employee().id]);
    expect((await redeem(removed)).status).toBe(403);
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
  } finally {
    await env.pool.query("update members set status = 'active' where id = $1", [employee().id]);
  }
});
