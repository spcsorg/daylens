import { readBody } from "@/lib/body";
import { answerChat, LARGEST_CHAT } from "@/lib/chat";
import { answerDesktop } from "@/lib/desktop-route";
import { RequestError } from "@/lib/desktop-firm";

/** Laid out like Anthropic's Messages API, so the app can use the same client with this server's address. */
export function POST(request: Request) {
  return answerDesktop(request, async (session) => {
    const text = await readBody(request, LARGEST_CHAT);
    if (text === null) return Response.json({ error: "too_long" }, { status: 413, headers: { "Cache-Control": "no-store" } });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new RequestError("body");
    }
    return answerChat(session, body);
  });
}
