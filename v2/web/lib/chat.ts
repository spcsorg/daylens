import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import type { Session } from "./data/access";
import { ValidationError } from "./data/catalog";
import { appDb, type Db, type Tx } from "./db/client";
import { chatCalls, chatCaps, members, orgs } from "./db/schema";
import { addDays, dayStart, localDate } from "./domain/time";
import { period } from "./period";
import { serverFailure } from "./serverFailures";
import { messagesUrl } from "./summary-provider";

/**
 * Chat in Daylens Enterprise: one call to the AI, on Daylens's key. The app runs the lookups on the person's own computer and
 * sends what they found; this passes it on and streams the answer back. Off unless the server has a key and the firm has a cap
 * (db:chat-cap). Nothing that was asked or answered is stored or logged, only who, when and the cost.
 */

/** US dollars per million tokens, which is also millionths of a dollar per token: Anthropic's prices on 27 December 2026. */
const MODEL = { id: "claude-opus-5-6", input: 4, output: 20 };
const CACHE_WRITE = 1.25;
const CACHE_READ = 0.05;
const MAX_OUTPUT = 8_000;
/** What Anthropic can add around a call, each lookup and each piece of the conversation, in tokens, rounded well up. */
const ADDED = { call: 2_000, tool: 200, piece: 50 };
const MOST_TOOLS = 32;
const TIMEOUT_MS = 180_000;
/** The largest request, in bytes. */
export const LARGEST_CHAT = 400_000;

function provider() {
  const key = process.env.DAYLENS_CHAT_API_KEY?.trim();
  const url = messagesUrl(process.env.DAYLENS_CHAT_BASE_URL?.trim() || undefined);
  return key && url ? { key, url } : null;
}

type Json = Record<string, unknown>;
const object = (x: unknown): x is Json => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => { if (!Array.isArray(x)) throw new Unreadable(); return x; };
const text = (x: unknown): string => { if (typeof x !== "string") throw new Unreadable(); return x; };

class Unreadable extends Error {}

/**
 * One piece of the conversation, rebuilt from the fields it may have, so nothing else reaches the AI: no files, addresses to fetch
 * or tools of its own. Its own thinking goes back as it came, since Anthropic refuses the next lookup without it.
 */
function block(x: unknown): Json {
  if (!object(x)) throw new Unreadable();
  switch (x.type) {
    case "text": return { type: "text", text: text(x.text) };
    case "thinking": return { type: "thinking", thinking: text(x.thinking), signature: text(x.signature) };
    case "redacted_thinking": return { type: "redacted_thinking", data: text(x.data) };
    case "tool_use":
      if (!object(x.input)) throw new Unreadable();
      return { type: "tool_use", id: text(x.id), name: text(x.name), input: x.input };
    case "tool_result": return { type: "tool_result", tool_use_id: text(x.tool_use_id), content: text(x.content), ...(x.is_error === true ? { is_error: true } : {}) };
    default: throw new Unreadable();
  }
}

const KEEP = { cache_control: { type: "ephemeral" } };

/** What is sent on: the app's instructions, lookups and conversation, with the model and its limits set here. Null when it can't be read. */
export function chatRequest(body: unknown) {
  try {
    if (!object(body)) return null;
    const messages = list(body.messages).map((m) => {
      if (!object(m) || (m.role !== "user" && m.role !== "assistant")) throw new Unreadable();
      const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : list(m.content).map(block);
      if (!content.length) throw new Unreadable();
      return { role: m.role, content };
    });
    const last = messages.at(-1);
    if (last?.role !== "user") return null;
    // The AI rereads the same start on every lookup, so it is kept for a twentieth of the price.
    Object.assign(last.content.at(-1)!, KEEP);
    const tools = body.tools === undefined ? [] : list(body.tools).map((t) => {
      if (!object(t) || !object(t.input_schema) || !/^[\w-]{1,64}$/.test(text(t.name))) throw new Unreadable();
      return { name: text(t.name), description: text(t.description), input_schema: t.input_schema };
    });
    if (tools.length > MOST_TOOLS) return null;
    return {
      model: MODEL.id, max_tokens: MAX_OUTPUT, stream: true, output_config: { effort: "low" },
      system: [{ type: "text", text: text(body.system), ...KEEP }],
      ...(tools.length ? { tools } : {}),
      messages,
    };
  } catch (e) {
    if (e instanceof Unreadable) return null;
    throw e;
  }
}

/** The most a call can cost, in millionths of a dollar. A token is at least a byte, so there are never more tokens than bytes. */
function mostFor(request: NonNullable<ReturnType<typeof chatRequest>>, sent: string) {
  const pieces = request.messages.reduce((n, m) => n + m.content.length, 0);
  const tokens = Buffer.byteLength(sent) + ADDED.call + (request.tools?.length ?? 0) * ADDED.tool + pieces * ADDED.piece;
  return Math.ceil(tokens * MODEL.input * CACHE_WRITE + MAX_OUTPUT * MODEL.output);
}

/** The month a cap covers, by the firm's own calendar. */
function month(now: number, timeZone: string) {
  const { from, to } = period("month", undefined, localDate(now, timeZone));
  return { from: new Date(dayStart(from, timeZone)), resets: new Date(dayStart(addDays(to, 1), timeZone)) };
}

const MICRO_PER_CENT = 10_000;
const spent = (tx: Tx | Db, orgId: string, from: Date, memberId?: string) =>
  tx.select({ n: sql<number>`coalesce(sum(${chatCalls.cost}), 0)::float8` }).from(chatCalls)
    .where(and(eq(chatCalls.orgId, orgId), gte(chatCalls.at, from), memberId ? eq(chatCalls.memberId, memberId) : undefined))
    .then((rows) => rows[0]!.n);

async function capOf(tx: Tx | Db, session: Session) {
  const [row] = await tx.select({ orgId: members.orgId, firmCents: chatCaps.firmCents, personCents: chatCaps.personCents, policy: orgs.policy })
    .from(members).innerJoin(orgs, eq(orgs.id, members.orgId)).innerJoin(chatCaps, eq(chatCaps.orgId, members.orgId))
    .where(and(eq(members.id, session.memberId), eq(members.status, "active")));
  return row && row.firmCents > 0 && row.personCents > 0 ? row : null;
}

/** Whether Chat can answer this person through Daylens at all, whatever is left of this month's cap. */
export async function chatOn(session: Session, db: Db = appDb()): Promise<boolean> {
  return !!provider() && !!(await capOf(db, session));
}

type Reserved = { id: string } | { over: "person" | "firm"; resets: Date } | null;

/** Sets aside the most a call can cost. One at a time for a firm, so calls made together can't pass a cap between them. */
function reserve(db: Db, session: Session, most: number): Promise<Reserved> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from chat_caps where org_id = (select org_id from members where id = ${session.memberId}) for update`);
    const cap = await capOf(tx, session);
    if (!cap) return null;
    // Read after the wait for the lock, so a call that waited past midnight counts in the month it goes out.
    const now = Date.now();
    const { from, resets } = month(now, cap.policy.timeZone);
    if (await spent(tx, cap.orgId, from, session.memberId) + most > cap.personCents * MICRO_PER_CENT) return { over: "person" as const, resets };
    if (await spent(tx, cap.orgId, from) + most > cap.firmCents * MICRO_PER_CENT) return { over: "firm" as const, resets };
    const [call] = await tx.insert(chatCalls).values({ orgId: cap.orgId, memberId: session.memberId, at: new Date(now), model: MODEL.id, cost: most }).returning({ id: chatCalls.id });
    return { id: call!.id };
  });
}

type Usage = Partial<Record<"input_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens" | "output_tokens", unknown>>;
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/** Reads what a call used from its events as they pass. */
function counter() {
  const decoder = new TextDecoder();
  let line = "";
  let started: Usage | null = null;
  let output: unknown;
  let ended = false;
  return {
    add(part: Uint8Array) {
      line += decoder.decode(part, { stream: true });
      const lines = line.split("\n");
      line = lines.pop()!;
      for (const l of lines) {
        if (!l.startsWith("data:") || !/"message_(?:start|delta|stop)"/.test(l)) continue;
        try {
          const e = JSON.parse(l.slice(5)) as { type?: string; message?: { usage?: Usage }; usage?: Usage };
          if (e.type === "message_start") started = e.message?.usage ?? null;
          else if (e.type === "message_delta") output = e.usage?.output_tokens ?? output;
          else if (e.type === "message_stop") ended = true;
        } catch {
          // A line that can't be read leaves the call at the most it could cost.
        }
      }
    },
    /** Null unless the answer ended and said everything it used. The call then stays at the most it could cost. */
    used() {
      const { input_tokens: plain, cache_creation_input_tokens: written, cache_read_input_tokens: read } = started ?? {};
      if (!ended || !isCount(plain) || !isCount(written) || !isCount(read) || !isCount(output)) return null;
      const cost = Math.ceil((plain + written * CACHE_WRITE + read * CACHE_READ) * MODEL.input + output * MODEL.output);
      return { inputTokens: plain + written + read, outputTokens: output, cost };
    },
  };
}

const headers = { "Cache-Control": "no-store" };
const no = (status: number, body: object) => Response.json(body, { status, headers });

/** The request provably never left: no name, no route or nobody listening. Any other failure may have been charged. */
const UNSENT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
const neverSent = (e: unknown) => UNSENT.has(((e as Error)?.cause as { code?: string } | undefined)?.code ?? "");

/** One call for one person, streamed as the AI sends it, or a refusal the app can show. */
export async function answerChat(session: Session, body: unknown, db: Db = appDb()): Promise<Response> {
  const to = provider();
  if (!to || !(await capOf(db, session))) return no(403, { error: "off" });
  const request = chatRequest(body);
  if (!request) return no(400, { error: "invalid" });
  const sent = JSON.stringify(request);
  const reserved = await reserve(db, session, mostFor(request, sent));
  if (!reserved) return no(403, { error: "off" });
  if ("over" in reserved) {
    const whose = reserved.over === "person" ? "You’ve used your Chat for this month" : "Your firm has used its Chat for this month";
    return no(402, { error: "cap", scope: reserved.over, resets_ms: reserved.resets.getTime(), message: `${whose}. It starts again next month.` });
  }
  const call = eq(chatCalls.id, reserved.id);
  // Only for a call that certainly wasn't charged. In doubt, it keeps what was set aside.
  const release = () => db.delete(chatCalls).where(call).catch(() => serverFailure("AiFailed"));

  let answer: Response;
  try {
    answer = await fetch(to.url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), body: sent,
      headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": to.key },
    });
  } catch (e) {
    serverFailure("AiFailed");
    if (neverSent(e)) await release();
    return no(502, { error: "failed" });
  }
  if (!answer.ok || !answer.body) {
    void answer.body?.cancel().catch(() => {});
    // Turned away, or too busy to start. Any other server error may have come after some work.
    if ((answer.status >= 400 && answer.status < 500) || answer.status === 529) await release();
    serverFailure("AiFailed");
    return answer.status === 429 || answer.status === 529 ? no(503, { error: "busy" }) : no(502, { error: "failed" });
  }

  const count = counter();
  const from = answer.body;
  let watching = true;
  const settle = async () => {
    const used = count.used();
    if (used) await db.update(chatCalls).set(used).where(call).catch(() => serverFailure("AiFailed"));
  };
  return new Response(new ReadableStream<Uint8Array>({
    async start(out) {
      // Read to the end even after the person stops it, since only the end says what the answer cost.
      try {
        for await (const part of from as unknown as AsyncIterable<Uint8Array>) {
          count.add(part);
          if (watching) out.enqueue(part);
        }
        await settle();
        if (watching) out.close();
      } catch {
        await settle();
        if (watching) out.error(new Error("The answer broke off"));
      }
    },
    cancel() {
      watching = false;
    },
  }), { headers: { ...headers, "Content-Type": "text/event-stream" } });
}

export type ChatUse = { org: string; firmCents: number; personCents: number; spentCents: number; calls: number };

/** Each firm's caps and what its Chat has cost this month, for the operator. */
export async function chatUse(db: Db, now = Date.now()): Promise<ChatUse[]> {
  const rows = await db.select({ id: orgs.id, org: orgs.name, policy: orgs.policy, firmCents: chatCaps.firmCents, personCents: chatCaps.personCents })
    .from(orgs).leftJoin(chatCaps, eq(chatCaps.orgId, orgs.id)).orderBy(orgs.name);
  return Promise.all(rows.map(async ({ id, org, policy, firmCents, personCents }) => {
    const { from } = month(now, policy.timeZone);
    const calls = await db.$count(chatCalls, and(eq(chatCalls.orgId, id), gte(chatCalls.at, from)));
    return { org, firmCents: firmCents ?? 0, personCents: personCents ?? 0, spentCents: Math.ceil(await spent(db, id, from) / MICRO_PER_CENT), calls };
  }));
}

/** Sets what a firm and each of its people may spend in a month. Zero for either turns Chat off. */
export async function setChatCap(db: Db, { name, firm, person }: { name: string; firm: number; person: number }) {
  const cents = [firm, person].map((dollars) => Math.round(dollars * 100));
  if (cents.some((n) => !Number.isSafeInteger(n) || n < 0 || n > 1_000_000)) throw new ValidationError({ cap: "Give each cap in US dollars, from 0 to 10000." });
  const [firmCents, personCents] = cents as [number, number];
  if (personCents > firmCents) throw new ValidationError({ cap: "One person’s cap can’t be more than the firm’s." });
  const found = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.name, name));
  if (found.length !== 1) throw new ValidationError({ name: found.length ? `${found.length} firms are named “${name}”. Rename one first.` : `No firm is named “${name}”.` });
  await db.insert(chatCaps).values({ orgId: found[0]!.id, firmCents, personCents }).onConflictDoUpdate({ target: chatCaps.orgId, set: { firmCents, personCents } });
}
