import "server-only";
import { messagesUrl } from "./summary-provider";

/**
 * An AI that can answer Chat. The app always speaks Anthropic's Messages API, so one that speaks another turns the call into its
 * own words and its answer back.
 */
export type ChatProvider = {
  model: string;
  /** One call as this AI takes it, with the most it can cost in millionths of a US dollar. Null when the body can't be read. */
  call(body: unknown): { most: number; send(signal: AbortSignal): Promise<Response>; answer(): ChatAnswer } | null;
};

export type ChatAnswer = {
  /** Takes each part as it arrives and gives back what goes on to the app. */
  add(part: Uint8Array): Uint8Array;
  /** Null unless the answer ended and said everything it used. The call then stays at the most it could cost. */
  used(): { inputTokens: number; outputTokens: number; cost: number } | null;
};

/** Claude on Anthropic's API. Null without a key. */
export function claude(): ChatProvider | null {
  const key = process.env.DAYLENS_CHAT_API_KEY?.trim();
  const url = messagesUrl(process.env.DAYLENS_CHAT_BASE_URL?.trim() || undefined);
  if (!key || !url) return null;
  return {
    model: MODEL.id,
    call(body) {
      const request = chatRequest(body);
      if (!request) return null;
      const sent = JSON.stringify(request);
      return {
        most: mostFor(request, sent),
        send: (signal) => fetch(url, {
          method: "POST", redirect: "error", signal, body: sent,
          headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": key },
        }),
        answer: counter,
      };
    },
  };
}

/** US dollars per million tokens, which is also millionths of a dollar per token: Anthropic's prices on 27 December 2026. */
const MODEL = { id: "claude-opus-5-6", input: 4, output: 20 };
const CACHE_WRITE = 1.25;
const CACHE_READ = 0.05;
const MAX_OUTPUT = 8_000;
/** What Anthropic can add around a call, each lookup and each piece of the conversation, in tokens, rounded well up. */
const ADDED = { call: 2_000, tool: 200, piece: 50 };
const MOST_TOOLS = 32;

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
function chatRequest(body: unknown) {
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

type Usage = Partial<Record<"input_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens" | "output_tokens", unknown>>;
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/** Reads what a call used from its events as they pass. */
function counter(): ChatAnswer {
  const decoder = new TextDecoder();
  let line = "";
  let started: Usage | null = null;
  let output: unknown;
  let ended = false;
  let unreadable = false;
  return {
    add(part) {
      line += decoder.decode(part, { stream: true });
      const lines = line.split("\n");
      line = lines.pop()!;
      for (const l of lines) {
        if (!l.startsWith("data:")) continue;
        try {
          const e = JSON.parse(l.slice(5)) as { type?: string; message?: { usage?: Usage }; usage?: Usage };
          if (typeof e.type !== "string" || ended) throw new Unreadable();
          if (e.type === "message_start" && (started || !object(e.message?.usage))) throw new Unreadable();
          if ((e.type === "message_delta" || e.type === "message_stop") && !started) throw new Unreadable();
          if (e.type === "message_start") started = e.message?.usage ?? null;
          else if (e.type === "message_delta" && e.usage !== undefined) {
            if (!object(e.usage)) throw new Unreadable();
            if ("output_tokens" in e.usage) output = e.usage.output_tokens;
            if (started) for (const field of ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"] as const) {
              if (field in e.usage) started[field] = e.usage[field];
            }
          } else if (e.type === "message_stop") ended = true;
        } catch {
          // A lost correction makes earlier cumulative counts unreliable.
          unreadable = true;
        }
      }
      return part;
    },
    used() {
      const { input_tokens: plain, cache_creation_input_tokens: written, cache_read_input_tokens: read } = started ?? {};
      if (unreadable || line.trim() || !ended || !isCount(plain) || !isCount(written) || !isCount(read) || !isCount(output)) return null;
      const cost = Math.ceil((plain + written * CACHE_WRITE + read * CACHE_READ) * MODEL.input + output * MODEL.output);
      return { inputTokens: plain + written + read, outputTokens: output, cost };
    },
  };
}
