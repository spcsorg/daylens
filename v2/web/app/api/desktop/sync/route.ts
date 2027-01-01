import { desktopSync, SyncError } from "@/lib/desktop-sync";
import { serverFailure } from "@/lib/serverFailures";
import { authenticateDesktop } from "@/lib/work-email";

const headers = { "Cache-Control": "no-store" };

async function sync(request: Request) {
  const auth = await authenticateDesktop(request);
  if (auth.status !== 200) return Response.json({ error: "denied" }, { status: auth.status, headers });
  // A refreshed token can resolve to a different membership than the one that owns the desktop queue.
  if (request.headers.get("X-Daylens-Org") !== auth.member.orgId || request.headers.get("X-Daylens-Member") !== auth.member.memberId) {
    return Response.json({ error: "denied" }, { status: 403, headers });
  }
  try {
    const body = request.method === "POST" ? await request.json().catch(() => null) : undefined;
    return Response.json(await desktopSync(auth.member, body, request.headers.get("X-Daylens-Clean-Hours") === "1"), { headers });
  } catch (error) {
    if (error instanceof SyncError) return Response.json({ error: error.message }, { status: error.message === "denied" ? 403 : 400, headers });
    serverFailure("SyncFailed");
    return Response.json({ error: "unavailable" }, { status: 503, headers });
  }
}

export { sync as GET, sync as POST };
