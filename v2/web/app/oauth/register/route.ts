import { readBody } from "@/lib/body";
import { CLIENT_ID, isClaude } from "@/lib/data/claude";

const headers = { "Cache-Control": "no-store" };

/** Claude introduces itself (RFC 7591). Every Claude is the same client, so nothing is kept. */
export async function POST(request: Request) {
  let asked: { redirect_uris?: unknown } | null = null;
  try {
    asked = JSON.parse((await readBody(request, 16 * 1024)) ?? "");
  } catch {}
  const uris = Array.isArray(asked?.redirect_uris) ? asked.redirect_uris.filter(isClaude) : [];
  if (!uris.length) return Response.json({ error: "invalid_redirect_uri", error_description: "Only Claude can connect to Daylens." }, { status: 400, headers });
  return Response.json({
    client_id: CLIENT_ID,
    client_name: "Claude",
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, { status: 201, headers });
}
