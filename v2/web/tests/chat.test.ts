import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/desktop/chat/v1/messages/route";
import { chatOn, chatUse, LARGEST_CHAT, setChatCap } from "@/lib/chat";
import { setFirmAi } from "@/lib/data/settings";
import { pruneOrgs } from "@/lib/data/retention";
import { appDb, asAdmin } from "@/lib/db/client";
import { getFirm } from "@/lib/desktop-firm";
import { authenticateDesktop } from "@/lib/work-email";
import { sql } from "drizzle-orm";
import { NOW, seededDatabase } from "./db";

vi.mock("@/lib/work-email", () => ({ authenticateDesktop: vi.fn() }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

const KEY = "sk-test-do-not-leak";
const QUESTION = "What did I do on the pricing memo?";
let env: Awaited<ReturnType<typeof seededDatabase>>;
let ai: Server;
let asked: { headers: Record<string, unknown>; body: Record<string, unknown> }[];
let reply: (res: ServerResponse) => unknown;
let headers: Record<string, string>;

const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const START = event("message_start", { message: { usage: { input_tokens: 100, cache_creation_input_tokens: 1000, cache_read_input_tokens: 2000, output_tokens: 1 } } });
const WORDS = event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "You worked on it until lunch." } });
const END = event("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 50 } }) + event("message_stop", {});
/** (100 + 1000 × 1.25 + 2000 × 0.05) × $4 + 50 × $20, per million. */
const COST = 6_800;
const whole = (res: ServerResponse) => res.writeHead(200, { "content-type": "text/event-stream" }).end(START + WORDS + END);

const firm = () => env.tables.orgs[0]!;
const owner = () => ({ memberId: env.tables.members.find((m) => m.orgId === firm().id && m.role === "owner")!.id });
const calls = async () => (await env.pool.query("select member_id, input_tokens, output_tokens, cost, at from chat_calls order by at, cost")).rows;
const body = (more: object = {}) => ({ system: "Answer the person.", messages: [{ role: "user", content: QUESTION }], tools: [{ name: "get_day", description: "A day", input_schema: { type: "object" } }], ...more });
const ask = (input: unknown = body()) => POST(new Request("https://work.example.com/api/desktop/chat/v1/messages", { method: "POST", headers, body: typeof input === "string" ? input : JSON.stringify(input) }));
const cap = (firmDollars: number, person: number) => setChatCap(env.db, { name: firm().name, firm: firmDollars, person });
function signIn(name: string) {
  const { id: memberId, orgId, email, role } = env.tables.members.find((m) => m.name === name)!;
  vi.mocked(authenticateDesktop).mockResolvedValue({ status: 200, member: { memberId, orgId, name, email, role, orgName: firm().name } });
  headers = { "X-Daylens-Org": orgId, "X-Daylens-Member": memberId };
  return { memberId };
}

beforeAll(async () => {
  env = await seededDatabase();
  ai = createServer((req, res) => {
    let text = "";
    req.on("data", (part) => { text += part; }).on("end", () => {
      asked.push({ headers: req.headers, body: JSON.parse(text) });
      void reply(res);
    });
  });
  await new Promise<void>((done) => ai.listen(0, "127.0.0.1", done));
});
beforeEach(async () => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  vi.mocked(appDb).mockReturnValue(env.db);
  vi.stubEnv("DAYLENS_CHAT_API_KEY", KEY);
  vi.stubEnv("DAYLENS_CHAT_BASE_URL", `http://127.0.0.1:${(ai.address() as AddressInfo).port}`);
  asked = [];
  reply = whole;
  signIn("Grace Mukamana");
  await env.pool.query("delete from chat_calls");
  await setFirmAi(owner(), "hosted", env.db);
  await cap(50, 5);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  vi.restoreAllMocks();
  ai.closeAllConnections();
  await new Promise((done) => ai.close(done));
  await env.pool.end();
  await env.drop();
});

it("stays off without a key, without a cap, and with either cap at zero", async () => {
  const grace = signIn("Grace Mukamana");
  expect(await chatOn(grace)).toBe(true);
  expect((await getFirm(grace)).chat).toBe(true);
  const off = async () => {
    expect(await chatOn(grace)).toBe(false);
    expect((await getFirm(grace)).chat).toBe(false);
    const res = await ask();
    expect([res.status, await res.json()]).toEqual([403, { error: "off" }]);
  };
  for (const [firmDollars, person] of [[0, 0], [50, 0], [0, 5]] as const) {
    await cap(firmDollars, person);
    await off();
  }
  await env.pool.query("delete from chat_caps");
  await off();
  await cap(50, 5);
  vi.stubEnv("DAYLENS_CHAT_API_KEY", " ");
  await off();
  vi.stubEnv("DAYLENS_CHAT_API_KEY", KEY);
  vi.stubEnv("DAYLENS_CHAT_BASE_URL", "http://ai.example.com");
  await off();
  expect(asked).toEqual([]);
  expect(await calls()).toEqual([]);
});

it("stops a stale desktop after the owner switches provider or turns Chat off", async () => {
  for (const choice of ["claude", "codex", null] as const) {
    await setFirmAi(owner(), choice, env.db);
    expect((await ask()).status).toBe(403);
  }
  expect(asked).toEqual([]);
  expect(await calls()).toEqual([]);
});

it("settles the revised cumulative input and cache counts", async () => {
  const usage = { input_tokens: 200, cache_creation_input_tokens: 2000, cache_read_input_tokens: 1000, output_tokens: 50 };
  reply = (res) => res.writeHead(200, { "content-type": "text/event-stream" }).end(START + event("message_delta", { usage }) + event("message_stop", {}));
  await (await ask()).text();
  expect(await calls()).toMatchObject([{ input_tokens: 3200, output_tokens: 50, cost: 12000 }]);
});

it("streams the answer unchanged and keeps only who, when and what it cost", async () => {
  const res = await ask();
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.text()).toBe(START + WORDS + END);
  expect(asked[0]!.headers["x-api-key"]).toBe(KEY);
  expect(await calls()).toEqual([{ member_id: headers["X-Daylens-Member"], input_tokens: 3100, output_tokens: 50, cost: COST, at: new Date(NOW) }]);
  const { rows } = await env.pool.query("select c::text as row from chat_calls c");
  expect(rows[0].row).not.toContain("pricing");
  expect(await chatUse(env.db)).toEqual([{ org: firm().name, firmCents: 5000, personCents: 500, spentCents: 1, calls: 1 }]);
});

it("chooses the model and its limits itself, and passes on only words, its thinking and Daylens's lookups", async () => {
  const messages = [
    { role: "user", content: QUESTION },
    { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "abc" }, { type: "tool_use", id: "t1", name: "get_day", input: { date: "2026-11-26" }, caller: "x" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "09:00 Pricing memo" }] },
  ];
  await (await ask(body({ messages, model: "claude-fable-5-1", max_tokens: 64_000, stream: false, output_config: { effort: "max" }, mcp_servers: [{ url: "https://example.com" }], metadata: { user_id: "x" } }))).text();
  const sent = asked[0]!.body;
  expect(sent).toMatchObject({ model: "claude-opus-5-6", max_tokens: 8000, stream: true, output_config: { effort: "low" } });
  expect(Object.keys(sent).sort()).toEqual(["max_tokens", "messages", "model", "output_config", "stream", "system", "tools"]);
  expect((sent.messages as { content: unknown }[])[1]!.content).toEqual([messages[1]!.content[0], { type: "tool_use", id: "t1", name: "get_day", input: { date: "2026-11-26" } }]);

  asked = [];
  const refused = [
    body({ messages: [] }), body({ system: undefined }), body({ messages: [{ role: "assistant", content: "Hi" }] }), body({ messages: [{ role: "user", content: [] }] }),
    body({ messages: [{ role: "user", content: [{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }] }] }),
    body({ messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "document" }] }] }] }),
    body({ tools: [{ type: "web_search_20260209", name: "web_search" }] }), body({ tools: [{ name: "a b", description: "", input_schema: {} }] }),
    body({ tools: Array.from({ length: 33 }, (_, i) => ({ name: `t${i}`, description: "", input_schema: {} })) }), [], "{",
  ];
  for (const input of refused) expect((await ask(input)).status, JSON.stringify(input)).toBe(400);
  expect((await ask(body({ system: "x".repeat(LARGEST_CHAT) }))).status).toBe(413);
  expect(asked).toEqual([]);
  expect(await calls()).toHaveLength(1);
});

it("stops a person at their cap and everyone at the firm's, until the firm's next month", async () => {
  const spend = (name: string, dollars: number, at: number) => env.pool.query("insert into chat_calls (org_id, member_id, at, model, cost) values ($1, $2, $3, 'm', $4)",
    [firm().id, env.tables.members.find((m) => m.name === name)!.id, new Date(at), dollars * 1_000_000]);
  // Midnight on 1 November in Kigali is 22:00 the day before in UTC.
  const month = Date.parse("2026-10-31T22:00:00Z");
  await spend("Grace Mukamana", 5, month - 1);
  expect((await ask()).status).toBe(200);
  await spend("Grace Mukamana", 5, month);
  const over = await ask();
  expect(over.status).toBe(402);
  expect(await over.json()).toEqual({ error: "cap", scope: "person", resets_ms: Date.parse("2026-11-30T22:00:00Z"), message: "You’ve used your Chat for this month. It starts again next month." });

  signIn("Paul Mwangi");
  expect((await ask()).status).toBe(200);
  await cap(5, 5);
  expect(await (await ask()).json()).toMatchObject({ error: "cap", scope: "firm", message: "Your firm has used its Chat for this month. It starts again next month." });
  expect(asked).toHaveLength(2);
});

it("never lets calls made together pass the cap", async () => {
  // Each sets aside about 17 cents, so 50 cents has room for two.
  await cap(0.5, 0.5);
  const held: ServerResponse[] = [];
  // Return the headers, but keep every reservation open until all six requests have a decision.
  reply = (res) => {
    held.push(res);
    res.writeHead(200, { "content-type": "text/event-stream" }).write(START);
  };
  const answers = await Promise.all(Array.from({ length: 6 }, () => ask()));
  held.forEach((res) => res.end(WORDS + END));
  expect(answers.map((r) => r.status).sort()).toEqual([200, 200, 402, 402, 402, 402]);
  await Promise.all(answers.map((r) => r.text()));
  expect((await calls()).map((c) => c.cost)).toEqual([COST, COST]);
});

it("counts one person’s outstanding reservation against the firm while another asks", async () => {
  await cap(0.30, 0.30);
  let finish!: () => void;
  reply = (res) => {
    res.writeHead(200, { "content-type": "text/event-stream" }).write(START);
    finish = () => res.end(END);
  };
  const first = await ask();
  try {
    signIn("Paul Mwangi");
    reply = whole;
    const second = await ask();
    expect(second.status).toBe(402);
    expect(await second.json()).toMatchObject({ scope: "firm" });
    expect(asked).toHaveLength(1);
  } finally {
    finish();
    await first.text();
  }
  await (await ask()).text();
  expect(asked).toHaveLength(2);
});

it("holds a possibly billed call against the cap after a proxy lost the connection", async () => {
  await cap(0.30, 0.30);
  reply = (res) => res.writeHead(499).end();
  expect((await ask()).status).toBe(502);
  expect((await ask()).status).toBe(402);
  expect(asked).toHaveLength(1);
});

it("charges nothing only when the AI certainly did nothing, and says nothing it was told", async () => {
  const refuse = async (status: number, expected: number, error: string) => {
    reply = (res) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `${KEY} ${QUESTION}` } }));
    const res = await ask();
    expect([res.status, await res.json()]).toEqual([expected, { error }]);
  };
  await refuse(429, 503, "busy");
  await refuse(529, 503, "busy");
  await refuse(400, 502, "failed");
  await refuse(401, 502, "failed");
  const closed = createServer();
  await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
  const { port } = closed.address() as AddressInfo;
  await new Promise((done) => closed.close(done));
  const open = process.env.DAYLENS_CHAT_BASE_URL!;
  vi.stubEnv("DAYLENS_CHAT_BASE_URL", `http://127.0.0.1:${port}`);
  expect((await ask()).status).toBe(502);
  expect(await calls()).toEqual([]);

  vi.stubEnv("DAYLENS_CHAT_BASE_URL", open);
  await refuse(500, 502, "failed");
  reply = (res) => res.destroy();
  expect((await ask()).status).toBe(502);
  const kept = await calls();
  expect(kept).toHaveLength(2);
  for (const call of kept) {
    expect(call).toMatchObject({ input_tokens: null, output_tokens: null });
    expect(call.cost).toBeGreaterThan(160_000);
  }
});

it("keeps an answer that broke off, or didn't say what it used, at the most it could cost", async () => {
  const most = async (send: (res: ServerResponse) => unknown, whole: boolean) => {
    await env.pool.query("delete from chat_calls");
    reply = send;
    const reading = (await ask()).text();
    if (whole) await reading;
    else await expect(reading).rejects.toThrow("The answer broke off");
    const [call] = await calls();
    expect(call).toMatchObject({ input_tokens: null, output_tokens: null });
    expect(call.cost).toBeGreaterThan(160_000);
  };
  const stream = (text: string) => (res: ServerResponse) => res.writeHead(200, { "content-type": "text/event-stream" }).end(text);
  await most((res) => {
    res.writeHead(200, { "content-type": "text/event-stream" }).write(START + WORDS + event("message_delta", { usage: { output_tokens: 50 } }));
    setTimeout(() => res.destroy(), 50);
  }, false);
  await most(stream(START + WORDS), true);
  await most(stream(START + START + END), true);
  await most(stream(START + END + event("message_delta", { usage: { output_tokens: 0 } })), true);
  await most(stream(event("message_delta", { usage: { output_tokens: 1 } }) + START + END), true);
  await most(stream(event("message_start", { message: { usage: { output_tokens: 1 } } }) + WORDS + END), true);
  await most(stream(START + WORDS + event("message_stop", {})), true);
  await most(stream(START + event("message_delta", { usage: { input_tokens: null, output_tokens: 50 } }) + event("message_stop", {})), true);
});

it("keeps the reservation when a usage correction cannot be read", async () => {
  await cap(0.30, 0.30);
  const partial = event("message_delta", { usage: { output_tokens: 2 } });
  const broken = 'event: message_delta\ndata: {"usage":{"output_tokens":\n\n';
  const answer = START + WORDS + partial + broken + event("message_stop", {});
  reply = (res) => res.writeHead(200, { "content-type": "text/event-stream" }).end(answer);
  expect(await (await ask()).text()).toBe(answer);
  expect((await ask()).status).toBe(402);
  expect(asked).toHaveLength(1);
});

it("counts an answer the person stopped as what it was", async () => {
  reply = (res) => {
    res.writeHead(200, { "content-type": "text/event-stream" }).write(START + WORDS);
    setTimeout(() => res.end(END), 50);
  };
  const reader = (await ask()).body!.getReader();
  await reader.read();
  await reader.cancel();
  await vi.waitFor(async () => expect(await calls()).toMatchObject([{ output_tokens: 50, cost: COST }]));
});

it("counts a call that waited past the end of the month in the new one", async () => {
  const midnight = Date.parse("2026-11-30T22:00:00Z");
  vi.mocked(Date.now).mockReturnValue(midnight - 1);
  const holder = await env.pool.connect();
  await holder.query("begin");
  await holder.query("select 1 from chat_caps for update");
  const waiting = ask();
  await vi.waitFor(async () => expect((await env.pool.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount).toBe(1));
  vi.mocked(Date.now).mockReturnValue(midnight);
  await holder.query("commit");
  holder.release();
  await (await waiting).text();
  expect((await calls())[0].at).toEqual(new Date(midnight));
});

it("shows the caps and costs to nobody signed in, and clears old calls with old activity", async () => {
  await (await ask()).text();
  for (const table of ["chat_caps", "chat_calls"]) {
    await expect(asAdmin(env.db, signIn("Paul Mwangi").memberId, (tx) => tx.execute(sql`select * from ${sql.identifier(table)}`))).rejects.toThrow();
  }
  await env.pool.query("insert into chat_calls (org_id, member_id, at, model, cost) select org_id, member_id, '2025-01-01', model, cost from chat_calls");
  await pruneOrgs(env.db, { now: NOW, apply: true });
  expect(await calls()).toHaveLength(1);
});

it("sets a cap only for a firm that exists, and never a person's above the firm's", async () => {
  await expect(setChatCap(env.db, { name: "Nobody", firm: 5, person: 1 })).rejects.toThrow("No firm is named");
  for (const [firmDollars, person] of [[5, 6], [-1, -1], [Number.NaN, 1], [20_000, 1]] as const) await expect(cap(firmDollars, person)).rejects.toThrow();
  expect(await chatUse(env.db)).toMatchObject([{ firmCents: 5000, personCents: 500 }]);
});

it("requires owner opt-in, a provider and both caps to offer firm Claude alongside Claude Code", async () => {
  const me = signIn("Grace Mukamana");
  const offer = () => setFirmAi(owner(), "claude-first", env.db);
  await setFirmAi(owner(), "claude", env.db);
  await expect(setFirmAi(me, "claude-first", env.db)).rejects.toThrow();
  for (const [firm, person] of [[0, 5], [50, 0]] as const) {
    await cap(firm, person);
    await expect(offer()).rejects.toThrow(/monthly caps/);
  }
  await cap(50, 5);
  vi.stubEnv("DAYLENS_CHAT_API_KEY", "");
  await expect(offer()).rejects.toThrow(/monthly caps/);
  vi.stubEnv("DAYLENS_CHAT_API_KEY", KEY);
  expect(await getFirm(me)).toMatchObject({ ai: "claude", chat: false });
  const fallback = () => ask(body({ model: "claude-first" }));
  expect((await fallback()).status).toBe(403);
  await offer();
  const desktop = await getFirm(me);
  expect(desktop).toMatchObject({ ai: "claude", chat: true, claudeFirst: true });
  expect(JSON.stringify(desktop)).not.toContain(KEY);
  expect((await ask()).status).toBe(403);
  expect(asked).toEqual([]);
  expect(await (await fallback()).text()).toContain(WORDS);
  expect(asked[0]!.body.model).toBe("claude-opus-5-6");
  expect(await calls()).toMatchObject([{ cost: COST }]);
  await cap(50, 0);
  expect((await fallback()).status).toBe(403);
  expect(await getFirm(me)).toMatchObject({ ai: "claude", chat: false });
  await cap(50, 5);
  await setFirmAi(owner(), "hosted", env.db);
  expect((await fallback()).status).toBe(403);
  expect(asked).toHaveLength(1);
});
