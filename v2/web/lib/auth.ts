import { randomBytes } from "node:crypto";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { and, asc, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import { appDb } from "./db/client";
import { members, orgs, sessions } from "./db/schema";
import type { Session } from "./data/access";
import { webSignIn } from "./web-config";
import { verifiedMember } from "./work-email";

const COOKIE = "daylens_session";
const LIFETIME_MS = 12 * 3_600_000;

/** The dev sign-in, which picks a seeded member. Off unless DAYLENS_DEV_SIGN_IN=1, and never on in production. */
export function devSignInEnabled(): boolean {
  return process.env.DAYLENS_DEV_SIGN_IN === "1" && process.env.NODE_ENV !== "production" &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && !process.env.CLERK_SECRET_KEY;
}

export async function webIdentity(web: NonNullable<ReturnType<typeof webSignIn>>) {
  try {
    const state = await auth();
    if (!state.isAuthenticated) return null;
    if (state.actor || state.userId !== state.sessionClaims.sub || state.sessionId !== state.sessionClaims.sid) return { status: 401 } as const;
    return await verifiedMember(await clerkClient(), state.sessionClaims, web);
  } catch {
    return { status: 503 } as const;
  }
}

export async function currentSession(): Promise<Session | null> {
  const web = webSignIn();
  if (web) {
    const identity = await webIdentity(web);
    return identity?.status === 200 ? { memberId: identity.member.memberId } : null;
  }
  if (!devSignInEnabled()) return null;
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const [row] = await appDb()
    .select({ memberId: sessions.memberId })
    .from(sessions)
    .where(and(eq(sessions.sessionToken, token), gt(sessions.expires, new Date())));
  return row ?? null;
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
    .orderBy(asc(members.role), asc(members.name));
}
