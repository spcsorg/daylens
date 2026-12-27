import { newest } from "@/lib/installer";
import { authenticateDesktop } from "@/lib/work-email";

const headers = { "Cache-Control": "no-store" };

/** What Daylens Enterprise updates to. An empty answer means nothing is published for that system. */
export async function GET(request: Request) {
  const auth = await authenticateDesktop(request);
  if (auth.status !== 200) return Response.json({ error: "denied" }, { status: auth.status, headers });
  const platform = new URL(request.url).searchParams.get("platform");
  if (platform !== "win32" && platform !== "darwin") return Response.json({}, { headers });
  try {
    return Response.json((await newest(platform)) ?? {}, { headers });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503, headers });
  }
}
