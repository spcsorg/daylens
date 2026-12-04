import { answerAsk, type Earlier } from "@/lib/ask/ask";
import { askKey, claude } from "@/lib/ask/claude";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** One question, answered as a stream of newline-delimited JSON: text as it arrives, then the done line. */
export async function POST(req: Request) {
  const session = await requireSession();
  const key = askKey();
  if (!key) return Response.json({ kind: "failed", message: "Ask isn’t set up for this firm." }, { status: 503 });
  let body: { question?: unknown; earlier?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ kind: "failed", message: "The question didn’t come through." }, { status: 400 });
  }
  const question = typeof body.question === "string" ? body.question.trim().slice(0, 1000) : "";
  if (!question) return Response.json({ kind: "failed", message: "Ask something first." }, { status: 400 });
  const earlier: Earlier[] = (Array.isArray(body.earlier) ? body.earlier : [])
    .flatMap((e) => {
      const x = e as { question?: unknown; answer?: unknown };
      return typeof x?.question === "string" && typeof x?.answer === "string" ? [{ question: x.question.slice(0, 500), answer: x.answer.slice(0, 2000) }] : [];
    })
    .slice(-4);

  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const send = (line: object) => writer.write(encoder.encode(`${JSON.stringify(line)}\n`)).catch(() => {});
  void (async () => {
    try {
      const out = await answerAsk({ session, question, earlier, model: claude(key), onText: (text) => void send({ type: "text", text }) });
      await send({ type: "done", ...out });
    } catch (e) {
      console.error(e);
      await send({ type: "done", kind: "failed", message: "Couldn’t answer: Daylens didn’t answer. Try again." });
    } finally {
      await writer.close().catch(() => {});
    }
  })();
  return new Response(readable, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
