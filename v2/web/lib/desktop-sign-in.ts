import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { appDb } from "./db/client";
import { desktopCodes, members } from "./db/schema";
import { membership, type SignedIn } from "./work-email";

const hash = (text: string) => createHash("sha256").update(text).digest("base64url");
const valid = (text: unknown): text is string => typeof text === "string" && /^[\w-]{43}$/.test(text);

export function desktopRequest(params: Record<string, unknown>) {
  const { port, state, challenge } = params;
  if (typeof port !== "string" || !/^[1-9]\d{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) return null;
  return valid(state) && valid(challenge) ? { port, state, challenge } : null;
}

/** The account confirmed in this tab must still be the one signed in when Continue is pressed. */
export async function confirmDesktop(user: SignedIn, shown: string, params: Record<string, unknown>) {
  const request = desktopRequest(params);
  if (!request) return null;
  const identity = await membership(user);
  if (identity.status !== 200 || identity.member.memberId !== shown) return null;
  const code = randomBytes(32).toString("base64url");
  const { memberId, orgId } = identity.member;
  await appDb().insert(desktopCodes).values({
    codeHash: hash(code), memberId, orgId, subject: user.subject, challenge: request.challenge, expiresAt: new Date(Date.now() + 60_000),
  });
  return `http://127.0.0.1:${request.port}/sign-in?state=${request.state}&code=${code}`;
}

/** Claim once, even when two requests arrive together. Never follow a reassigned account into a new firm. */
export async function claimDesktop(code: string | null, verifier: string | null) {
  if (!valid(code) || !valid(verifier)) return null;
  const [claim] = await appDb().delete(desktopCodes).where(and(
    eq(desktopCodes.codeHash, hash(code)), eq(desktopCodes.challenge, hash(verifier)), gt(desktopCodes.expiresAt, new Date()),
  )).returning();
  if (!claim) return null;
  const [active] = await appDb().select({ memberId: members.id, orgId: members.orgId }).from(members).where(and(
    eq(members.id, claim.memberId), eq(members.orgId, claim.orgId), eq(members.status, "active"),
    eq(members.support, false), eq(members.clerkSubject, claim.subject),
  ));
  return active && { ...active, subject: claim.subject };
}
