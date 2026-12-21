import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessError } from "@/lib/data/access";
import { factsText, getMySummary, getPersonSummary, summaryRequest, type SummaryFacts } from "@/lib/data/summaries";
import { addDays } from "@/lib/domain/time";
import { hrs } from "@/lib/format";
import { expand, ungrounded, writeSummary } from "@/lib/summary-provider";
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
const summarise = (f: SummaryFacts) => writeSummary(summaryRequest(f));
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

function answer(text: string, extra: object = {}, before: object[] = []) {
  const body = { content: [...before, { type: "text", text }], stop_reason: "end_turn", ...extra };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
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
/** What a model following the prompt writes for a day: placeholders for every time, name and date. */
const DAY_TEMPLATE = "Grace spent {worked} {when}, {billable}. The work went to {p1} and {c2}.";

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
    expect(text).toMatch(/^Grace worked 8.97 h on Thursday 26 November, /);
    expect(text).toContain(`${hrs(day.billableSeconds)} of it billable`);
    for (const c of day.clients) expect(text).toContain(`${c.name} took ${hrs(c.seconds)}`);

    const week = await getPersonSummary(owner(), { memberId: member("Moses Tumusiime").id, kind: "week", date: WEEK }, NOW, env.db);
    const weekText = factsText(week);
    expect(weekText).toContain(`Moses worked ${hrs(week.workedSeconds)} in the week of 16–22 November`);
    expect(weekText).toContain("Moses took 3 days of sick leave.");
    expect(weekText).toContain("Moses’s timesheet is approved.");
    const change = week.workedSeconds - week.previousWorkedSeconds!;
    expect(weekText).toContain(`${hrs(Math.abs(change))} ${change > 0 ? "more" : "less"} than the week before`);

    const mine = await getMySummary(as("Grace Mukamana"), { kind: "week", date: WEEK }, NOW, env.db);
    expect(factsText(mine)).toMatch(/^You worked .* in the week of 16–22 November/);
    expect(factsText(mine)).toContain("and you were idle or away for");
    expect(factsText(mine)).toContain("Your timesheet is approved.");
  });

  it("don't chase a timesheet for a week with no work", async () => {
    const empty = await getPersonSummary(owner(), { memberId: member("Grace Mukamana").id, kind: "week", date: "2026-10-05" }, NOW, env.db);
    expect(empty).toMatchObject({ workedSeconds: 0, timesheet: null });
    expect(factsText(empty)).toBe("Grace recorded no work in the week of 5–11 October.");
    expect(summaryRequest(empty).slots).not.toHaveProperty("timesheet");
  });

  it("bind every placeholder to its own name and time", async () => {
    const week = await getPersonSummary(owner(), { memberId: member("Moses Tumusiime").id, kind: "week", date: WEEK }, NOW, env.db);
    const { slots } = summaryRequest(week);
    const change = week.workedSeconds - week.previousWorkedSeconds!;
    expect(slots).toMatchObject({
      when: "in the week of 16–22 November",
      worked: hrs(week.workedSeconds),
      billable: `${hrs(week.billableSeconds)} of it billable`,
      change: `${hrs(Math.abs(change))} ${change > 0 ? "more" : "less"} than the week before`,
      leave: "3 days of sick leave",
      timesheet: "Moses’s timesheet is approved.",
    });
    week.clients.forEach((c, i) => expect(slots[`c${i + 1}`]).toBe(`${c.name} (${hrs(c.seconds)})`));
    expect(slots.p1).toBe(`${week.clients[0]!.projects[0]!.name} for ${week.clients[0]!.name} (${hrs(week.clients[0]!.projects[0]!.seconds)})`);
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

  it("is off by default, and off for a plain http address that isn't this computer", async () => {
    const fetch = provider(() => answer(DAY_TEMPLATE));
    const f = await facts();
    const off = { text: factsText(f), byAI: false };
    expect(await summarise(f)).toEqual(off);
    process.env.DAYLENS_SUMMARY_PROVIDER = "anthropic";
    expect(await summarise(f)).toEqual(off);
    delete process.env.DAYLENS_SUMMARY_PROVIDER;
    process.env.DAYLENS_SUMMARY_API_KEY = KEY;
    expect(await summarise(f)).toEqual(off);
    process.env.DAYLENS_SUMMARY_PROVIDER = "another-provider";
    expect(await summarise(f)).toEqual(off);
    process.env.DAYLENS_SUMMARY_PROVIDER = "anthropic";
    for (const url of ["http://provider.example", "ftp://127.0.0.1", "not a url", "https://user:pass@provider.example"]) {
      process.env.DAYLENS_SUMMARY_BASE_URL = url;
      expect(await summarise(fresh(f))).toMatchObject({ byAI: false });
    }
    expect(fetch).not.toHaveBeenCalled();
    process.env.DAYLENS_SUMMARY_BASE_URL = "http://127.0.0.1:3199";
    expect(await summarise(fresh(f))).toMatchObject({ byAI: true });
    expect(String(fetch.mock.calls[0]![0])).toBe("http://127.0.0.1:3199/v1/messages");
  });

  it("shows a rewrite written through placeholders, sending only the facts", async () => {
    enable();
    const f = await facts();
    const req = summaryRequest(f);
    const fetch = provider(() => answer(DAY_TEMPLATE));
    const shown = await summarise(f);
    const [c1, c2] = f.clients;
    expect(shown).toEqual({ text: expand(DAY_TEMPLATE, req.slots), byAI: true });
    expect(shown.text).toBe(`Grace spent 8.97 h on Thursday 26 November, ${hrs(f.billableSeconds)} of it billable. The work went to ${c1!.projects[0]!.name} for ${c1!.name} (${hrs(c1!.projects[0]!.seconds)}) and ${c2!.name} (${hrs(c2!.seconds)}).`);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
    const headers = new Headers(init!.headers);
    expect(headers.get("x-api-key")).toBe(KEY);
    expect(headers.get("anthropic-version")).toBe("2026-10-21");
    expect(init!.redirect).toBe("error");
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ model: "claude-haiku-5-5", thinking: { type: "disabled" } });
    expect(body.system).toMatch(/data/);
    expect(body.messages).toHaveLength(1);
    const sent: string = body.messages[0].content;
    expect(sent).toContain("<facts>");
    for (const [id, text] of Object.entries(req.slots)) expect(sent).toContain(`{${id}} = ${text}`);
    const grace = member("Grace Mukamana").id;
    for (const b of env.tables.blocks.filter((x) => x.memberId === grace && x.start >= Date.parse("2026-11-25T22:00:00Z") && x.start < Date.parse("2026-11-26T22:00:00Z"))) {
      for (const text of [b.label, b.summary, b.title, b.siteDomain]) if (text) expect(String(init!.body)).not.toContain(text);
    }
    expect(String(init!.body)).not.toContain("Mukamana");

    expect(await summarise(f)).toEqual(shown);
    expect(fetch).toHaveBeenCalledTimes(1);
    process.env.DAYLENS_SUMMARY_MODEL = "claude-sonnet-5-5";
    expect(await summarise(f)).toEqual(shown);
    const other = JSON.parse(String(fetch.mock.calls[1]![1]!.body));
    expect(other.model).toBe("claude-sonnet-5-5");
    expect(other).not.toHaveProperty("thinking");
  });

  it.each([
    ["the hours swapped onto another client", "Grace spent {worked} {when}, with Lakeside Breweries taking {c2}."],
    ["hours written in digits", "Grace spent 20 h 38 min {when} on {p1}."],
    ["a count taken from the date", "Grace spent {worked} over 38 days on {p1}."],
    ["a range taken from the date", "Grace spent {worked} {when}, 16-20 hours on {p1}."],
    ["a number word", "Grace spent ninety minutes on {p1}."],
    ["one", "Grace spent one hour on {p1}."],
    ["zero", "Grace logged zero time on {c3}."],
    ["half", "Grace spent half the day on {p1}."],
    ["a third", "Grace spent a third of {worked} on {p1}."],
    ["a fraction sign", "Grace spent ½ of {worked} on {p1}."],
    ["other digits", "Grace spent ٣ hours on {p1}."],
    ["a decimal comma", "Grace spent 1,5 h on {p1}."],
    ["a direction", "Grace worked {worked} {when}, more than the week before."],
    ["a status and a pronoun", "Grace worked {worked}. Her timesheet is approved."],
    ["a billable claim", "Grace worked {worked} {when}, none of it billable."],
    ["a gendered starter", "She worked {worked} {when}."],
    ["a gendered pronoun", "Grace said he worked {worked} on {p1}."],
    ["a quantifier", "Grace worked {worked} {when}, mostly for {c1}."],
    ["all of it", "Grace worked {worked} {when}, all on {p1}."],
    ["a judgement", "Grace had an unproductive day: {worked} on {p1}."],
    ["a relative day", "Grace worked {worked} yesterday on {p1}."],
    ["a weekday", "Grace worked {worked} on Wednesday."],
    ["a name in lower case", "Grace worked {worked} for lakeside breweries."],
    ["another person", "Grace and Eric worked {worked} {when}."],
    ["an invented client", "Grace worked {worked} for Acme Holdings."],
    ["an unknown placeholder", "Grace worked {worked} {when} on {c9}."],
    ["a broken placeholder", "Grace worked {worked} {when {c1}."],
    ["a percentage", "Grace worked {worked}, {billable}, about 80% of it."],
    ["an empty answer", "   "],
    ["a long answer", `Grace spent {worked} {when}${" and then the work went on".repeat(30)}.`],
    ["did not", "Grace did not work on {p1}."],
    ["not", "Grace spent {worked} {when}, not {billable}."],
    ["never", "Grace never went to {c2}."],
    ["a main client", "Grace spent the day on the main client, {c1}."],
    ["biggest", "The biggest project for Grace was {p1}."],
    ["exclusively", "Grace worked exclusively on {p1}."],
    ["chiefly", "Grace chiefly worked on {p1}."],
    ["predominantly", "Grace predominantly worked on {c1}."],
    ["barely", "Grace barely worked on {p1}."],
    ["every", "Grace worked on {p1} every day."],
    ["each day", "Grace went to {c1} each day."],
    ["again", "Grace went to {p1} again."],
    ["both", "Grace worked on both {c1} and {c2}."],
    ["a timesheet signed off", "Grace spent {worked} {when}. The time sheet is signed off."],
    ["unbillable", "Grace spent {worked} {when}, unbillable."],
    ["a strong week", "Grace had a strong week: {worked}."],
    ["this month", "Grace spent {worked} this month."],
    ["an invented client in lower case", "Grace spent {worked} {when}. The rest went to acme corp."],
    ["a Cyrillic letter", "Grace spent {worked} {when}. The wоrk went to {p1}."],
    ["a zero-width space", "Grace spent {worked} {when}. The work\u200b went to {p1}."],
    ["fullwidth letters", "Grace spent {worked} {when}, ｍｏｓｔｌｙ {billable}."],
    ["fullwidth digits", "Grace spent {worked} {when}, ８ of it on {p1}."],
    ["a total beside a client", "Grace spent {worked} on {c1}."],
    ["a placeholder twice", "Grace went to {c1} and {c1}."],
    ["no person", "{worked} {when}."],
    ["you for an admin", "You spent {worked} {when}."],
  ])("refuses a rewrite with %s", async (_, template) => {
    const req = summaryRequest(await facts());
    expect(ungrounded(template, req)).not.toBeNull();
  });

  it("refuses a change put beside a client", async () => {
    const week = await getPersonSummary(owner(), { memberId: member("Grace Mukamana").id, kind: "week", date: WEEK }, NOW, env.db);
    const req = summaryRequest(week);
    expect(req.slots).toHaveProperty("change");
    expect(ungrounded("Grace’s work on {c1} was {change}.", req)).toMatch(/sentence/);
    expect(ungrounded("Grace worked {worked} {when}, {change}. The work went to {c1}.", req)).toBeNull();
  });

  it("refuses a long rewrite for its length", async () => {
    const req = summaryRequest(await facts());
    expect(ungrounded(`Grace spent {worked} {when}${" and then the work went on".repeat(30)}.`, req)).toMatch(/long/);
  });

  it.each([
    ["the day template", DAY_TEMPLATE, "Grace"],
    ["you", "You spent {worked} {when}, {billable}. Your work went to {p1}, then {c2}.", null],
    ["a hyphenated first name", "Mary-Jane spent {worked} {when}. The work went to {p1}.", "Mary-Jane"],
    ["an apostrophe in a first name", "O’Neil spent {worked} {when}. Their work went to {c1} and {c2}.", "O’Neil"],
    ["a client called Work", "The work Grace put in {when} came to {worked}. It went to {c1}.", "Grace", "Work"],
  ])("accepts a rewrite with %s", async (_, template, person, client?: string) => {
    const req = summaryRequest({ ...(await facts()), person });
    if (client) req.slots = { ...req.slots, c1: `${client} (4 h 43 min)` };
    expect(ungrounded(template, req)).toBeNull();
  });

  it("refuses a rewrite that isn't grounded, or is cut off, and shows the facts", async () => {
    enable();
    const f = await facts();
    expect(ungrounded(DAY_TEMPLATE, summaryRequest(f))).toBeNull();
    expect(ungrounded("{when}, you and {person} worked {worked}", summaryRequest(f))).not.toBeNull();
    const replies = [
      () => answer("Grace spent 8 h 58 min {when} on {p1}."),
      () => answer("Grace worked {worked} {when}, mostly for {c1}."),
      () => answer(""),
      () => answer(DAY_TEMPLATE, { stop_reason: "max_tokens" }),
    ];
    for (const reply of replies) {
      const g = fresh(f);
      expect(ungrounded(DAY_TEMPLATE, summaryRequest(g))).toBeNull();
      const fetch = provider(reply);
      expect(await summarise(g)).toEqual({ text: factsText(g), byAI: false });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
    const g = fresh(f);
    provider(() => answer(DAY_TEMPLATE, {}, [{ type: "thinking", thinking: "Grace worked 9 hours.", signature: "x" }]));
    expect(await summarise(g)).toEqual({ text: expand(DAY_TEMPLATE, summaryRequest(g).slots), byAI: true });
  });

  it("falls back to the facts on a provider error or a timeout", async () => {
    enable();
    const f = await facts();
    for (const reply of [
      () => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "bad request" } }), { status: 400 }),
      () => new Response("overloaded", { status: 529 }),
      () => Promise.reject(new TypeError("fetch failed")),
      () => new Response("not json", { status: 200 }),
    ]) {
      const fetch = provider(reply);
      const g = fresh(f);
      expect(await summarise(g)).toEqual({ text: factsText(g), byAI: false });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
    provider((init) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))));
    const started = Date.now();
    expect(await writeSummary({ ...summaryRequest(fresh(f)), fallback: "facts" }, { timeoutMs: 50 })).toEqual({ text: "facts", byAI: false });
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
      () => answer(`${DAY_TEMPLATE} Acme Holdings.`),
    ];
    for (const reply of replies) {
      provider(reply);
      const out = await summarise(fresh(f));
      expect(out.byAI).toBe(false);
      expect(out.text).not.toContain(KEY);
    }
    expect(logged.length).toBe(replies.length);
    for (const line of logged) {
      expect(line).not.toContain(KEY);
      expect(line).not.toContain("Lakeside");
      expect(line).not.toContain("Acme");
      expect(line).not.toContain(hrs(f.workedSeconds));
    }
  });
});
