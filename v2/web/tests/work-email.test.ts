import { randomUUID } from "node:crypto";
import { ClerkAPIResponseError, TokenVerificationErrorReason } from "@clerk/backend/errors";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/desktop/me/route";
import { appDb } from "@/lib/db/client";
import { seededDatabase } from "./db";

const clerk = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  sessions: { getSession: vi.fn() },
  users: { getUser: vi.fn() },
}));
vi.mock("@clerk/backend", () => ({ createClerkClient: () => clerk }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

const origin = "daylens://app";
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
});

it("rejects revoked, mismatched and deleted Clerk identities and requires a verified primary address", async () => {
  for (const change of [{ status: "revoked" }, { userId: "user_other" }]) {
    clerk.sessions.getSession.mockResolvedValueOnce({ id: claims.sid, userId: claims.sub, status: "active", ...change });
    await me(401);
  }
  clerk.users.getUser.mockRejectedValueOnce(new ClerkAPIResponseError("Deleted", { status: 404, data: [] }));
  await me(401);
  const secondary = { emailAddress: employee().email, verification: { status: "verified" } };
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
