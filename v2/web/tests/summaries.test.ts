import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessError } from "@/lib/data/access";
import { factSheet, factsText, getMySummary, getPersonSummary, summarise, type SummaryFacts } from "@/lib/data/summaries";
import { addDays } from "@/lib/domain/time";
import { hm } from "@/lib/format";
import { ungrounded, writeSummary } from "@/lib/summary-provider";
import { NOW, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const member = (name: string) => env.tables.members.find((m) => m.name === name)!;
const as = (name: string) => ({ memberId: member(name).id });
const owner = () => as("Paul Mwangi");
const DAY = "2026-11-26";
const WEEK = "2026-11-16";
const KEY = "sk-test-summary-key-0123456789";
const ENV = ["DAYLENS_SUMMARY_PROVIDER", "DAYLENS_SUMMARY_API_KEY", "DAYLENS_SUMMARY_MODEL", "DAYLENS_SUMMARY_BASE_URL"];

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
let variants = 0;
/** The same facts with a minute more work, so the provider's cache doesn't answer for it. */
const fresh = (f: SummaryFacts): SummaryFacts => ({ ...f, workedSeconds: f.workedSeconds + 60 * ++variants });
function stored(name: string, from: string, to: string) {
  const id = member(name).id;
  return env.tables.dailyRollups.filter((r) => r.memberId === id && r.date >= from && r.date <= to);
}
function byClient(name: string, from: string, to: string) {
  const out = new Map<string, number>();
  for (const r of stored(name, from, to)) {
    if (!r.projectId) continue;
    const client = env.tables.clients.find((c) => c.id === env.tables.projects.find((p) => p.id === r.projectId)!.clientId)!.name;
    out.set(client, (out.get(client) ?? 0) + r.seconds);
  }
  return [...out].sort((a, b) => b[1] - a[1]);
}

function answer(text: string) {
  return new Response(JSON.stringify({ content: [{ type: "text", text }] }), { status: 200, headers: { "content-type": "application/json" } });
}
function provider(reply: (init: RequestInit) => Promise<Response> | Response) {
  const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => reply(init ?? {}));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
function enable() {
  process.env.DAYLENS_SUMMARY_PROVIDER = "anthropic";
  process.env.DAYLENS_SUMMARY_API_KEY = KEY;
}
/** A paragraph that only repeats what the sheet says, the way a model asked to rewrite it should. */
function groundedRewrite(f: SummaryFacts) {
  const s = factSheet(f);
  const top = f.clients[0]!;
  return `Grace spent ${s.worked} on ${s.when}, mostly for ${top.name} (${hm(top.seconds)}), and ${s.billable} of it was billable.`;
}

beforeAll(async () => {
  env = await seededDatabase();
});
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});
beforeEach(() => {
  for (const k of ENV) delete process.env[k];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV) delete process.env[k];
});

describe("summary facts", () => {
  it("match the stored rollups for one employee's day", async () => {
    const f = await getPersonSummary(owner(), { memberId: member("Grace Mukamana").id, kind: "day", date: DAY }, NOW, env.db);
    const rows = stored("Grace Mukamana", DAY, DAY);
    expect(f).toMatchObject({ kind: "day", from: DAY, to: DAY, person: "Grace", current: false, timesheet: null, previousWorkedSeconds: null, leave: [] });
    expect(f.workedSeconds).toBe(8 * 3600 + 58 * 60);
    expect(f.workedSeconds).toBeCloseTo(sum(rows.map((r) => r.seconds)), 3);
    expect(f.billableSeconds).toBeCloseTo(sum(rows.map((r) => r.billableSeconds)), 3);
    expect(f.unattributedSeconds).toBeCloseTo(sum(rows.filter((r) => !r.projectId).map((r) => r.seconds)), 3);
    expect(f.idleSeconds).toBeCloseTo(sum(rows.map((r) => r.idleSeconds)), 3);
    expect(f.outsideCoreSeconds).toBeCloseTo(sum(rows.map((r) => r.seconds - r.coreSeconds)), 3);
    const clients = byClient("Grace Mukamana", DAY, DAY);
    expect(f.clients.map((c) => c.name)).toEqual(clients.slice(0, 3).map(([name]) => name));
    const shown = sum(f.clients.map((c) => c.seconds)) + (f.otherClients?.seconds ?? 0);
    expect(shown + f.unattributedSeconds).toBeCloseTo(f.workedSeconds, 3);
    for (const c of f.clients) expect(sum(c.projects.map((p) => p.seconds)) + (c.otherProjects?.seconds ?? 0)).toBeCloseTo(c.seconds, 3);
  });

  it("match the stored rollups, leave, timesheet and the week before for one employee's week", async () => {
    const to = addDays(WEEK, 6);
    const f = await getPersonSummary(owner(), { memberId: member("Grace Mukamana").id, kind: "week", date: WEEK }, NOW, env.db);
    expect(f).toMatchObject({ kind: "week", from: WEEK, to, current: false, timesheet: "approved", leave: [] });
    expect(f.workedSeconds).toBeCloseTo(sum(stored("Grace Mukamana", WEEK, to).map((r) => r.seconds)), 2);
    expect(f.billableSeconds).toBeCloseTo(sum(stored("Grace Mukamana", WEEK, to).map((r) => r.billableSeconds)), 2);
    expect(f.previousWorkedSeconds).toBeCloseTo(sum(stored("Grace Mukamana", addDays(WEEK, -7), addDays(WEEK, -1)).map((r) => r.seconds)), 2);
    const clients = byClient("Grace Mukamana", WEEK, to);
    expect(f.clients.length).toBe(Math.min(3, clients.length));
    expect(f.otherClients?.count ?? 0).toBe(Math.max(0, clients.length - 3));

    const moses = await getPersonSummary(owner(), { memberId: member("Moses Tumusiime").id, kind: "week", date: WEEK }, NOW, env.db);
    expect(moses.leave).toEqual([{ type: "Sick leave", days: 3 }]);
    const current = await getPersonSummary(owner(), { memberId: member("Grace Mukamana").id, kind: "week", date: "2026-11-25" }, NOW, env.db);
    expect(current).toMatchObject({ from: "2026-11-23", current: true, timesheet: "submitted", previousWorkedSeconds: null });
  });

  it("are written as plain text with the right numbers when there is no provider", async () => {
    const day = await getPersonSummary(owner(), { memberId: member("Grace Mukamana").id, kind: "day", date: DAY }, NOW, env.db);
    const text = factsText(day);
    expect(text).toMatch(/^Grace worked 8 h 58 min on Thursday 26 November, /);
    expect(text).toContain(`${hm(day.billableSeconds)} of it billable`);
    for (const c of day.clients) expect(text).toContain(`${c.name} took ${hm(c.seconds)}`);
    expect(ungrounded(text, factSheet(day))).toBeNull();

    const week = await getPersonSummary(owner(), { memberId: member("Moses Tumusiime").id, kind: "week", date: WEEK }, NOW, env.db);
    const weekText = factsText(week);
    expect(weekText).toContain(`Moses worked ${hm(week.workedSeconds)} in the week of 16–20 November`);
    expect(weekText).toContain("Moses took 3 days of sick leave.");
    expect(weekText).toContain("Moses’s timesheet is approved.");
    const change = week.workedSeconds - week.previousWorkedSeconds!;
    expect(weekText).toContain(`${hm(Math.abs(change))} ${change > 0 ? "more" : "less"} than the week before`);
    expect(ungrounded(weekText, factSheet(week))).toBeNull();

    const mine = await getMySummary(as("Grace Mukamana"), { kind: "week", date: WEEK }, NOW, env.db);
    expect(factsText(mine)).toMatch(/^You worked .* in the week of 16–20 November/);
    expect(factsText(mine)).toContain("and you were idle or away for");
    expect(factsText(mine)).toContain("Your timesheet is approved.");
  });
});

describe("summary scope", () => {
  it("lets an admin summarise only people in their scope", async () => {
    const diane = as("Diane Ingabire");
    await expect(getPersonSummary(diane, { memberId: member("Tomás Herrera").id, kind: "day", date: DAY }, NOW, env.db)).rejects.toThrow(AccessError);
    await expect(getPersonSummary(diane, { memberId: member("Tomás Herrera").id, kind: "week", date: WEEK }, NOW, env.db)).rejects.toThrow("outside your admin scope");
    const grace = await getPersonSummary(diane, { memberId: member("Grace Mukamana").id, kind: "day", date: DAY }, NOW, env.db);
    expect(grace.workedSeconds).toBe(8 * 3600 + 58 * 60);
  });

  it("lets an employee summarise only themself", async () => {
    const grace = as("Grace Mukamana");
    await expect(getPersonSummary(grace, { memberId: member("Eric Nkurunziza").id, kind: "day", date: DAY }, NOW, env.db)).rejects.toThrow(AccessError);
    await expect(getPersonSummary(grace, { memberId: grace.memberId, kind: "day", date: DAY }, NOW, env.db)).rejects.toThrow(AccessError);
    const mine = await getMySummary(grace, { kind: "week", date: WEEK }, NOW, env.db);
    const theirs = await getPersonSummary(owner(), { memberId: grace.memberId, kind: "week", date: WEEK }, NOW, env.db);
    expect({ ...mine, person: "Grace" }).toEqual(theirs);
    expect(mine.person).toBeNull();
    await expect(getMySummary({ memberId: "00000000-0000-4000-8000-000000000000" }, { kind: "day", date: DAY }, NOW, env.db)).rejects.toThrow(AccessError);
  });
});

describe("summary provider", () => {
  const facts = () => getPersonSummary(owner(), { memberId: member("Grace Mukamana").id, kind: "day", date: DAY }, NOW, env.db);

  it("is off by default and never calls out", async () => {
    const fetch = provider(() => answer("unused"));
    const f = await facts();
    expect(await summarise(f)).toEqual({ text: factsText(f), byAI: false });
    process.env.DAYLENS_SUMMARY_PROVIDER = "anthropic";
    expect(await summarise(f)).toEqual({ text: factsText(f), byAI: false });
    delete process.env.DAYLENS_SUMMARY_PROVIDER;
    process.env.DAYLENS_SUMMARY_API_KEY = KEY;
    expect(await summarise(f)).toEqual({ text: factsText(f), byAI: false });
    process.env.DAYLENS_SUMMARY_PROVIDER = "another-provider";
    expect(await summarise(f)).toEqual({ text: factsText(f), byAI: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows a grounded rewrite, sending only the facts", async () => {
    enable();
    const f = await facts();
    const rewrite = groundedRewrite(f);
    const fetch = provider(() => answer(rewrite));
    expect(await summarise(f)).toEqual({ text: rewrite, byAI: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
    expect(new Headers(init!.headers).get("x-api-key")).toBe(KEY);
    const body = JSON.parse(String(init!.body));
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.messages).toEqual([{ role: "user", content: JSON.stringify(factSheet(f)) }]);
    const grace = member("Grace Mukamana").id;
    const sent = String(init!.body);
    for (const b of env.tables.blocks.filter((x) => x.memberId === grace && x.start >= Date.parse("2026-11-25T22:00:00Z") && x.start < Date.parse("2026-11-26T22:00:00Z"))) {
      for (const text of [b.label, b.summary, b.title, b.siteDomain]) if (text) expect(sent).not.toContain(text);
    }
    expect(sent).not.toContain("Mukamana");

    expect(await summarise(f)).toEqual({ text: rewrite, byAI: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    process.env.DAYLENS_SUMMARY_MODEL = "claude-sonnet-5-5";
    expect(await summarise(f)).toEqual({ text: rewrite, byAI: true });
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body)).model).toBe("claude-sonnet-5-5");
  });

  it("rejects a rewrite that invents a number, a date or a name, and uses the facts", async () => {
    enable();
    const f = await facts();
    const sheet = factSheet(f);
    const good = groundedRewrite(f);
    expect(ungrounded(good, sheet)).toBeNull();
    expect(ungrounded(good.replace(sheet.worked as string, "about 8.5 hours"), sheet)).toMatch(/number/);
    expect(JSON.stringify(sheet)).not.toMatch(/\b(97|12)\b|8\.5/);
    expect(ungrounded(`${good} That is 97.5% of the day.`, sheet)).toMatch(/number/);
    expect(ungrounded(`${good} She worked with twelve clients.`, sheet)).toMatch(/number/);
    expect(ungrounded(good.replace("Thursday", "Wednesday"), sheet)).toMatch(/name|date/);
    expect(ungrounded(good.replace("26 November", "26 December"), sheet)).toMatch(/name|date/);
    expect(ungrounded(`${good} Eric helped with the audit.`, sheet)).toMatch(/name/);
    expect(JSON.stringify(sheet)).not.toContain("Twiga");
    expect(ungrounded(`${good} Some time went to Twiga Logistics.`, sheet)).toMatch(/name/);
    expect(ungrounded(`${good} Then a call with Acme Holdings.`, sheet)).toMatch(/name/);
    expect(ungrounded("", sheet)).toMatch(/empty/);
    expect(ungrounded(`${good} `.repeat(20), sheet)).toMatch(/long/);
    expect(ungrounded(good.replace(sheet.worked as string, sheet.worked === "8 h 58 min" ? "8 hours and 58 minutes" : ""), sheet)).toBeNull();

    for (const bad of [(g: SummaryFacts) => groundedRewrite(g).replace(factSheet(g).worked as string, "8.5 h"), (g: SummaryFacts) => `${groundedRewrite(g)} Acme Holdings asked for more.`, () => ""]) {
      const g = fresh(f);
      expect(ungrounded(groundedRewrite(g), factSheet(g))).toBeNull();
      const fetch = provider(() => answer(bad(g)));
      expect(await summarise(g)).toEqual({ text: factsText(g), byAI: false });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("falls back to the facts on a provider error or a timeout", async () => {
    enable();
    const f = await facts();
    for (const reply of [
      () => new Response("overloaded", { status: 529 }),
      () => Promise.reject(new TypeError("fetch failed")),
      () => new Response("not json", { status: 200 }),
      () => answer("   "),
    ]) {
      const fetch = provider(reply);
      const g = fresh(f);
      expect(await summarise(g)).toEqual({ text: factsText(g), byAI: false });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
    provider((init) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))));
    const started = Date.now();
    const sheet = factSheet(f);
    expect(await writeSummary({ key: "timeout", sheet, fallback: "facts" }, { timeoutMs: 50 })).toEqual({ text: "facts", byAI: false });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("never puts the key or the facts in logs or errors", async () => {
    enable();
    const f = await facts();
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join(" ")));
    }
    const replies = [
      () => new Response(JSON.stringify({ error: { message: `invalid x-api-key ${KEY}` } }), { status: 401 }),
      () => Promise.reject(new Error(`connect failed for key ${KEY}`)),
      () => answer(`${groundedRewrite(f)} Acme Holdings.`),
    ];
    for (const reply of replies) {
      provider(reply);
      const out = await summarise(fresh(f));
      expect(out.byAI).toBe(false);
      expect(out.text).not.toContain(KEY);
    }
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      expect(line).not.toContain(KEY);
      expect(line).not.toContain("Lakeside");
      expect(line).not.toContain(hm(f.workedSeconds));
    }
  });
});
