import { createClerkClient } from "@clerk/backend";
import { readBody } from "@/lib/body";
import { claimDesktop } from "@/lib/desktop-sign-in";
import { webSignIn } from "@/lib/web-config";

const headers = { "Cache-Control": "no-store" };
const denied = () => Response.json({ error: "denied" }, { status: 403, headers });

export async function POST(request: Request) {
  if (!webSignIn() || request.headers.get("origin") !== "daylens://app") return denied();
  try {
    const body = await readBody(request, 1024);
    if (!body) return denied();
    const fields = new URLSearchParams(body);
    const claim = await claimDesktop(fields.get("code"), fields.get("verifier"));
    if (!claim) return denied();
    const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY, telemetry: { disabled: true } });
    const { token } = await clerk.signInTokens.createSignInToken({ userId: claim.subject, expiresInSeconds: 60 });
    return Response.json({ ticket: token, memberId: claim.memberId, orgId: claim.orgId }, { headers });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503, headers });
  }
}
