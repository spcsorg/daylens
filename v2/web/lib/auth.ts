import { randomBytes } from "node:crypto";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { and, asc, eq, gt } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { appDb } from "./db/client";
import { members, orgs, sessions } from "./db/schema";
import type { Session } from "./data/access";
import { findOperator, findVisit, type Operator } from "./data/firms";
import { devSignInEnabled, webSignIn } from "./web-config";
import { membership, verifiedUser, type SignedIn } from "./work-email";

const COOKIE = "daylens_session";
const LIFETIME_MS = 12 * 3_600_000;

export { devSignInEnabled };

type Web = NonNullable<ReturnType<typeof webSignIn>>;

export async function webUser(web: Web) {
  try {
    const state = await auth();
    if (!state.isAuthenticated) return null;
    if (state.actor || state.userId !== state.sessionClaims.sub || state.sessionId !== state.sessionClaims.sid) return { status: 401 } as const;
    return await verifiedUser(await clerkClient(), state.sessionClaims, web);
  } catch {
    return { status: 503 } as const;
  }
}

export async function webIdentity(web: Web) {
  const found = await webUser(web);
  return found?.status === 200 ? membership(found.user) : found;
}

/** Whoever is signed in, and the firm member they are, if any. */
async function signedIn(): Promise<{ user: SignedIn; memberId: () => Promise<string | null> } | null> {
  const web = webSignIn();
  if (web) {
    const found = await webUser(web);
    if (found?.status !== 200) return null;
    const { user } = found;
    return { user, memberId: async () => {
      const identity = await membership(user);
      return identity.status === 200 ? identity.member.memberId : null;
    } };
  }
  if (!devSignInEnabled()) return null;
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const [row] = await appDb()
    .select({ memberId: sessions.memberId, email: members.email, expires: sessions.expires })
    .from(sessions)
    .innerJoin(members, eq(members.id, sessions.memberId))
    .where(and(eq(sessions.sessionToken, token), gt(sessions.expires, new Date())));
  if (!row) return null;
  return { user: { subject: `dev:${row.memberId}`, email: row.email.trim().toLowerCase(), sessionId: token, signedInAt: row.expires.getTime() - LIFETIME_MS }, memberId: async () => row.memberId };
}

/** The one place that decides whose view a request gets: an operator's open visit to a firm, or else the person's own membership. */
export async function currentSession(): Promise<Session | null> {
  const found = await signedIn();
  if (!found) return null;
  let visit, memberId;
  try {
    [visit, memberId] = await Promise.all([findVisit(appDb(), found.user), found.memberId()]);
  } catch {
    return null;
  }
  // The browser says which visit its page shows (instrumentation-client.ts), except when it loads a whole page. A tab left open on one
  // firm must not read or change the one opened since, in another tab.
  const sent = await headers();
  const shown = sent.get("x-daylens-visit") ?? (sent.has("next-action") ? "none" : null);
  if (shown !== null && shown !== (visit?.id ?? "none")) redirect("/firms");
  // Not straight back to their own firm: they'd think they were still in the other one.
  const msLeft = visit ? visit.endsAt - Date.now() : 0;
  if (visit && msLeft <= 0) redirect("/firms");
  if (visit) return { memberId: visit.memberId, visit: { id: visit.id, canChange: visit.canChange, endsAt: visit.endsAt, msLeft } };
  return memberId ? { memberId } : null;
}

/** The signed-in person as an operator, or null. The page over every firm and everything on it asks this first. */
export async function currentOperator(): Promise<Operator | null> {
  const found = await signedIn();
  return found && findOperator(appDb(), found.user);
}

export async function startSession(memberId: string) {
  if (!devSignInEnabled()) throw new Error("The dev sign-in is off");
  const sessionToken = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + LIFETIME_MS);
  await appDb().insert(sessions).values({ sessionToken, memberId, expires });
  (await cookies()).set(COOKIE, sessionToken, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", expires, path: "/" });
}

export async function endSession() {
  if (!devSignInEnabled()) return;
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await appDb().delete(sessions).where(eq(sessions.sessionToken, token));
  jar.delete(COOKIE);
}

export async function signInChoices() {
  if (!devSignInEnabled()) return [];
  return appDb()
    .select({ id: members.id, name: members.name, title: members.title, role: members.role, org: orgs.shortName })
    .from(members)
    .innerJoin(orgs, eq(orgs.id, members.orgId))
    .where(eq(members.support, false))
    .orderBy(asc(members.role), asc(members.name));
}
