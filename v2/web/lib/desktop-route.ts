import type { Session } from "./data/access";
import { refusal } from "./desktop-firm";
import { serverFailure } from "./serverFailures";
import { authenticateDesktop } from "./work-email";

const headers = { "Cache-Control": "no-store" };

/** Answers a signed-in desktop as the person whose app it is. "denied" means the account itself; "refused" is about one page or change. */
export async function answerDesktop(request: Request, answer: (session: Session) => Promise<object | null>) {
  const auth = await authenticateDesktop(request);
  if (auth.status !== 200) return Response.json({ error: "denied" }, { status: auth.status, headers });
  // A refreshed token can resolve to a different membership than the one the app is showing.
  if (request.headers.get("X-Daylens-Org") !== auth.member.orgId || request.headers.get("X-Daylens-Member") !== auth.member.memberId) {
    return Response.json({ error: "denied" }, { status: 403, headers });
  }
  try {
    const body = await answer({ memberId: auth.member.memberId });
    if (body instanceof Response) return body;
    return body ? Response.json(body, { headers }) : Response.json({ error: "missing" }, { status: 404, headers });
  } catch (e) {
    const refused = refusal(e);
    if (refused) return Response.json(refused.body, { status: refused.status, headers });
    serverFailure("NextRoute");
    return Response.json({ error: "unavailable" }, { status: 503, headers });
  }
}
