import { readBody } from "@/lib/body";
import { claudeSession } from "@/lib/data/claude";
import { answer } from "@/lib/mcp";
import { serverFailure } from "@/lib/serverFailures";
import { webOrigin } from "@/lib/web-config";

const headers = { "Cache-Control": "no-store" };
/** Room for a full list in any alphabet. */
const LIMIT = 256 * 1024;

/** Where Claude reads names and sends lists. Every request carries the person's own token. */
export async function POST(request: Request) {
  const origin = webOrigin();
  if (!origin) return Response.json({ error: "Claude isn’t set up here." }, { status: 404, headers });
  const from = request.headers.get("origin");
  if (from && from !== origin) return Response.json({ error: "denied" }, { status: 403, headers });
  try {
    const session = await claudeSession(request.headers.get("authorization"));
    if (!session) {
      return Response.json({ error: "Connect Daylens again." }, {
        status: 401,
        headers: { ...headers, "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` },
      });
    }
    const body = await readBody(request, LIMIT);
    if (body === null) return Response.json({ error: "Too large." }, { status: 413, headers });
    let message: unknown;
    try {
      message = JSON.parse(body);
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers });
    }
    const reply = await answer(message, request.headers, session, origin);
    return reply.body ? Response.json(reply.body, { status: reply.status, headers }) : new Response(null, { status: reply.status, headers });
  } catch {
    serverFailure("NextRoute");
    return Response.json({ error: "unavailable" }, { status: 503, headers });
  }
}
