import { readBody } from "@/lib/body";
import { revokeToken } from "@/lib/data/claude";
import { serverFailure } from "@/lib/serverFailures";

const headers = { "Cache-Control": "no-store" };

/** Ends a connection when Claude gives its token back. A token that isn't known is not an error (RFC 7009). */
export async function POST(request: Request) {
  try {
    const token = new URLSearchParams((await readBody(request, 16 * 1024)) ?? "").get("token");
    if (token) await revokeToken(token);
    return new Response(null, { headers });
  } catch {
    serverFailure("NextRoute");
    return Response.json({ error: "temporarily_unavailable" }, { status: 503, headers });
  }
}
