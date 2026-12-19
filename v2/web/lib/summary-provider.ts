import { createHash } from "node:crypto";

/**
 * Rewrites a summary's facts as a short paragraph through a model provider, server side only. Off unless
 * DAYLENS_SUMMARY_PROVIDER and DAYLENS_SUMMARY_API_KEY are both set. The provider gets the fact sheet and nothing else,
 * and every rewrite is checked against it (FR-46); anything that fails, for any reason, gives the facts text instead.
 */

/** The facts as the reader would see them written: names and numbers in strings, nested in plain objects and arrays. */
export type FactSheet = { [key: string]: unknown };
export type Written = { text: string; byAI: boolean };
type Provider = { key: string; model: string; url: string };

const ANTHROPIC = "https://api.anthropic.com";
const DEFAULT_MODEL = "claude-haiku-5-5";
const TIMEOUT_MS = 8_000;
const MAX_CHARS = 600;
const CACHE_SIZE = 500;

const SYSTEM = [
  "You rewrite the facts about one person's working day or week, given as JSON, as one short paragraph for their firm's time dashboard.",
  "Use only these facts. Copy every number, duration, date and name exactly as the JSON writes it: never round, convert, add up, compare or estimate, and mention nothing the facts don't say.",
  "Say what the work was by client and project, plainly, the way a colleague would tell it. Where person is \"you\", write to them as \"you\"; otherwise use the name given.",
  "At most three sentences and 80 words. Plain text only: no lists, headings, quotes or formatting.",
].join(" ");

export function summaryProvider(): Provider | null {
  const env = (name: string) => process.env[name]?.trim() || undefined;
  const key = env("DAYLENS_SUMMARY_API_KEY");
  if (env("DAYLENS_SUMMARY_PROVIDER") !== "anthropic" || !key) return null;
  const base = env("DAYLENS_SUMMARY_BASE_URL") ?? ANTHROPIC;
  return { key, model: env("DAYLENS_SUMMARY_MODEL") ?? DEFAULT_MODEL, url: `${base.replace(/\/+$/, "")}/v1/messages` };
}

class ProviderError extends Error {}

async function rewrite(provider: Provider, facts: string, timeoutMs: number): Promise<string> {
  const res = await fetch(provider.url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": provider.key },
    body: JSON.stringify({ model: provider.model, max_tokens: 400, system: SYSTEM, messages: [{ role: "user", content: facts }] }),
  });
  if (!res.ok) throw new ProviderError(`the provider answered ${res.status}`);
  const data = (await res.json().catch(() => null)) as { content?: { type: string; text?: string }[]; stop_reason?: string } | null;
  if (!Array.isArray(data?.content)) throw new ProviderError("the provider's answer couldn't be read");
  if (data.stop_reason === "max_tokens") throw new ProviderError("the provider's answer was cut off");
  return data.content.map((c) => (c.type === "text" && typeof c.text === "string" ? c.text : "")).join("");
}

/** Error text can carry the request back (a key echoed in a message, say), so only a fixed reason is ever logged. */
function reason(e: unknown) {
  if (e instanceof ProviderError) return e.message;
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) return "the provider took too long";
  return "the provider couldn't be reached";
}

const STARTERS = new Set(`A About Across After Again All Almost Along Also Altogether Among An And Another Apart Around As At Before Besides
  Both But By Each Earlier Either Every For From Her His However In It Its Just Later Less Mainly More Most Mostly Much Nearly Neither No
  None Not Nothing Of On Only Or Other Others Over Overall Plus Rather Roughly Several She He Since So Some Still That The Their Them Then
  There These They This Those Through Time Together Under Until Up What When Where Which While With Within Without Work You Your`.split(/\s+/));
const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, hundred: 100,
  dozen: 12, twice: 2, double: 2, triple: 3, thrice: 3,
};
const numbers = (s: string) => [...s.matchAll(/\d+(?:,\d{3})*(?:\.\d+)?/g)].map((m) => Number(m[0].replaceAll(",", "")));
const words = (s: string) => s.match(/\p{L}[\p{L}\p{M}\d]*/gu) ?? [];

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "number") return [String(value)];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

/**
 * Why a rewrite doesn't hold up against its facts, or null when it does. Every number (in digits or words, percentages and
 * dates included) must be one the facts hold, and every capitalised word (names of people, clients, projects, days and
 * months) must be one they use, beyond the plain words that start a sentence. The reason never quotes the text or the facts.
 */
export function ungrounded(text: string, sheet: FactSheet): string | null {
  const tidy = text.replace(/\s+/g, " ").trim();
  if (!tidy) return "it was empty";
  if (tidy.length > MAX_CHARS) return "it was too long";
  const facts = strings(sheet).join("\n");
  const allowed = new Set(numbers(facts));
  const said = [...numbers(tidy), ...words(tidy).flatMap((w) => NUMBER_WORDS[w.toLowerCase()] ?? [])];
  if (said.some((n) => !allowed.has(n))) return "it had a number that isn't in the facts";
  const known = new Set(words(facts).map((w) => w.toLowerCase()));
  if (words(tidy).some((w) => /^\p{Lu}/u.test(w) && !STARTERS.has(w) && !known.has(w.toLowerCase()))) return "it had a name or date that isn't in the facts";
  return null;
}

const cache = new Map<string, Promise<Written>>();

/**
 * The summary for one fact sheet. Rewrites are kept in memory per key and fact sheet, so a page shown again doesn't call the
 * provider again and new facts get a new rewrite; failed calls aren't kept, so the next view tries again.
 */
export function writeSummary(req: { key: string; sheet: FactSheet; fallback: string }, opts: { timeoutMs?: number } = {}): Promise<Written> {
  const facts: Written = { text: req.fallback, byAI: false };
  const provider = summaryProvider();
  if (!provider) return Promise.resolve(facts);
  const body = JSON.stringify(req.sheet);
  const id = `${req.key}:${createHash("sha256").update(provider.model).update("\0").update(body).digest("base64url")}`;
  const hit = cache.get(id);
  if (hit) return hit;
  const run = rewrite(provider, body, opts.timeoutMs ?? TIMEOUT_MS).then(
    (text): Written => {
      const why = ungrounded(text, req.sheet);
      if (why) {
        console.warn(`Summary rewrite refused: ${why}. Showing the facts instead.`);
        return facts;
      }
      return { text: text.replace(/\s+/g, " ").trim(), byAI: true };
    },
    (e: unknown): Written => {
      cache.delete(id);
      console.warn(`Summary rewrite failed: ${reason(e)}. Showing the facts instead.`);
      return facts;
    },
  );
  cache.set(id, run);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return run;
}
