import { createClerkClient, type ClerkClient } from "@clerk/backend";
import { isClerkAPIResponseError, TokenVerificationErrorReason as Reason } from "@clerk/backend/errors";
import { parsePublishableKey } from "@clerk/shared/keys";
import type { JwtPayload } from "@clerk/shared/types";
import { and, eq, sql } from "drizzle-orm";
import { appDb } from "./db/client";
import { members, orgs } from "./db/schema";
import type { Role } from "./domain/model";
import { devSignInEnabled } from "./web-config";

const origin = "daylens://app";
const unavailable = new Set(["unexpected-error", Reason.InvalidSecretKey, Reason.JWKFailedToResolve, Reason.RemoteJWKFailedToLoad, Reason.RemoteJWKInvalid, Reason.RemoteJWKMissing]);

type WorkMember = { memberId: string; orgId: string; name: string; email: string; orgName: string; role: Role };
type WorkIdentity = { status: 200; member: WorkMember } | { status: 401 | 403 | 503 };
/** Someone whose sign-in checked out, whether or not they're in a firm. */
export type SignedIn = { subject: string; email: string; sessionId: string; signedInAt: number };

/** Desktop requests use only the signed-in person's token. A matching email never links a new identity. */
export async function authenticateDesktop(request: Request): Promise<WorkIdentity> {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token || request.headers.get("origin") !== origin) return { status: 401 };

  if (devSignInEnabled()) {
    const address = Buffer.from(token.split(".")[1]!, "base64url").toString();
    const [member] = await appDb()
      .select({ memberId: members.id, orgId: members.orgId, name: members.name, email: members.email, orgName: orgs.name, role: members.role })
      .from(members).innerJoin(orgs, eq(orgs.id, members.orgId))
      .where(and(eq(members.status, "active"), eq(sql`lower(btrim(${members.email}))`, address)));
    return member ? { status: 200, member } : { status: 403 };
  }

  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const secretKey = process.env.CLERK_SECRET_KEY;
  const instance = parsePublishableKey(publishableKey);
  if (!instance || !secretKey) return { status: 503 };
  const issuer = `https://${instance.frontendApi}`;
  try {
    const clerk = createClerkClient({ publishableKey, secretKey, telemetry: { disabled: true } });
    // Keep cookies, refresh tokens and handshake parameters out of Clerk's browser authentication flow.
    const bearer = new Request(new URL("/", request.url), { headers: { Authorization: `Bearer ${token}` } });
    const state = await clerk.authenticateRequest(bearer, { acceptsToken: "session_token", issuer, authorizedParties: [origin] });
    if (!state.isAuthenticated) return { status: unavailable.has(state.reason) ? 503 : 401 };
    return verifiedMember(clerk, state.toAuth().sessionClaims, { issuer, origin });
  } catch {
    return { status: 503 };
  }
}

/** An active session and a verified primary address. */
export async function verifiedUser(clerk: ClerkClient, claims: JwtPayload | null, expected: { issuer: string; origin: string }): Promise<{ status: 200; user: SignedIn } | { status: 401 | 503 }> {
  if (!claims?.sid || !claims.sub || claims.iss !== expected.issuer || claims.azp !== expected.origin || claims.sts === "pending" || claims.act) return { status: 401 };
  try {
    // Both IDs are signed. Keep session failures first even when the user lookup fails sooner.
    const [sessionRead, userRead] = await Promise.allSettled([
      clerk.sessions.getSession(claims.sid),
      clerk.users.getUser(claims.sub),
    ]);
    if (sessionRead.status === "rejected") throw sessionRead.reason;
    const session = sessionRead.value;
    if (session.status !== "active" || session.id !== claims.sid || session.userId !== claims.sub || session.actor) return { status: 401 };
    if (userRead.status === "rejected") throw userRead.reason;
    const user = userRead.value;
    if (user.id !== claims.sub || user.banned || user.locked || user.deprovisioned) return { status: 401 };
    const primary = user.primaryEmailAddress;
    if (primary?.verification?.status !== "verified" || !primary.emailAddress.trim()) return { status: 401 };
    return { status: 200, user: { subject: user.id, email: primary.emailAddress.trim().toLowerCase(), sessionId: session.id, signedInAt: session.createdAt } };
  } catch (error) {
    return { status: isClerkAPIResponseError(error) && error.status === 404 ? 401 : 503 };
  }
}

/** Both clients require an existing membership matching the verified primary address and subject. */
export async function verifiedMember(...args: Parameters<typeof verifiedUser>): Promise<WorkIdentity> {
  const signedIn = await verifiedUser(...args);
  return signedIn.status === 200 ? membership(signedIn.user) : signedIn;
}

export async function membership(user: SignedIn): Promise<WorkIdentity> {
  try {
    const email = sql<string>`lower(btrim(${members.email}))`;
    const [member] = await appDb()
      .select({ memberId: members.id, orgId: members.orgId, name: members.name, email, orgName: orgs.name, role: members.role })
      .from(members)
      .innerJoin(orgs, eq(orgs.id, members.orgId))
      .where(and(eq(members.clerkSubject, user.subject), eq(members.status, "active"), eq(email, sql`lower(btrim(${user.email}))`)));
    return member ? { status: 200, member } : { status: 403 };
  } catch {
    return { status: 503 };
  }
}
