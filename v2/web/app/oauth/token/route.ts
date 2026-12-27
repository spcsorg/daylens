import { readBody } from "@/lib/body";
import { issueTokens } from "@/lib/data/claude";
import { serverFailure } from "@/lib/serverFailures";
import { webOrigin } from "@/lib/web-config";

const headers = { "Cache-Control": "no-store" };

/** Gives Claude its tokens, for a code or for a refresh token. */
export async function POST(request: Request) {
  const origin = webOrigin();
  if (!origin) return Response.json({ error: "Claude isn’t set up here." }, { status: 404, headers });
  try {
    const body = await readBody(request, 16 * 1024);
    if (body === null) return Response.json({ error: "invalid_request" }, { status: 413, headers });
    const tokens = await issueTokens(Object.fromEntries(new URLSearchParams(body)), origin);
    return Response.json(tokens, { status: "error" in tokens ? 400 : 200, headers });
  } catch {
    serverFailure("NextRoute");
    return Response.json({ error: "temporarily_unavailable" }, { status: 503, headers });
  }
}
