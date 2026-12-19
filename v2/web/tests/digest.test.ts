import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTimesheets } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { digestRequest, digestText, getDigest, type DigestFacts } from "@/lib/data/digest";
import { overview } from "@/lib/data/queries";
import { addDays } from "@/lib/domain/time";
import { hrs } from "@/lib/format";
import { expand, ungrounded, writeSummary } from "@/lib/summary-provider";
import { NOW, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const member = (name: string) => env.tables.members.find((m) => m.name === name)!;
const as = (name: string) => ({ memberId: member(name).id });
const owner = () => as("Paul Mwangi");
const diane = () => as("Diane Ingabire");
const WEEK = "2026-11-16";
const CURRENT = "2026-11-23";
const KEY = "sk-test-digest-key-0123456789";
const ENV = ["DAYLENS_SUMMARY_PROVIDER", "DAYLENS_SUMMARY_API_KEY", "DAYLENS_SUMMARY_MODEL", "DAYLENS_SUMMARY_BASE_URL"];
const TEMPLATE = "The firm logged {worked} {when}, {billable}. Client work went to {c1} and {c2}.";
const LATER = Date.parse("2026-11-30T08:00:00Z");
let variants = 0;
const fresh = (f: DigestFacts): DigestFacts => ({ ...f, workedSeconds: f.workedSeconds + 3600 * ++variants });

function answer(text: string) {
  return new Response(JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn" }), { status: 200 });
}
function provider(reply: () => Promise<Response> | Response) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => reply());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
function enable() {
  process.env.DAYLENS_SUMMARY_PROVIDER = "anthropic";
  process.env.DAYLENS_SUMMARY_API_KEY = KEY;
}
const inScope = (session: { memberId: string }, week: string) => overview(env.tables, session, { from: week, to: addDays(week, 6) }, NOW);
/** Hours per key this week and the week before, from the seeded rollups of the given people. */
function totals(ids: Set<string>, key: (r: (typeof env.tables.dailyRollups)[number]) => string | null, week: string) {
  const out = new Map<string, [number, number]>();
  for (const r of env.tables.dailyRollups) {
    const k = ids.has(r.memberId) ? key(r) : null;
    if (!k || r.date < addDays(week, -7) || r.date > addDays(week, 6)) continue;
    const e = out.get(k) ?? [0, 0];
    e[r.date >= week ? 0 : 1] += r.seconds;
    out.set(k, e);
  }
  return out;
}
/** The notable rule: at least 4 hours and at least a quarter of the week before; the two biggest rises and falls. */
function notable(m: Map<string, [number, number]>) {
  const all = [...m].filter(([, [now, before]]) => Math.abs(now - before) >= 4 * 3600 && Math.abs(now - before) >= before / 4);
  const by = (sign: number) => all.filter(([, [n, b]]) => Math.sign(n - b) === sign).sort((a, b) => sign * ((b[1][0] - b[1][1]) - (a[1][0] - a[1][1]))).slice(0, 2).map(([k]) => k);
  return [...by(1), ...by(-1)];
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV) delete process.env[k];
});

describe("digest facts", () => {
  it("match the stored week for the owner's firm", async () => {
    const f = await getDigest(owner(), { weekStart: WEEK }, NOW, env.db);
    const o = inScope(owner(), WEEK);
    expect(f).toMatchObject({ scope: null, from: WEEK, to: addDays(WEEK, 6), current: false, people: 40 });
    expect(f.workedSeconds).toBeCloseTo(o.totalSeconds, 0);
    expect(f.billableSeconds).toBeCloseTo(o.billableSeconds, 0);
    expect(f.unattributedSeconds).toBeCloseTo(o.unattributedSeconds, 0);
    expect(f.previousWorkedSeconds).toBeCloseTo(o.previousTotalSeconds, 0);
    expect(f.clients.map((c) => c.name)).toEqual(o.byClient.slice(0, 3).map((c) => c.name));
    f.clients.forEach((c, i) => expect(c.seconds).toBeCloseTo(o.byClient[i]!.seconds, 0));
    expect(f.otherClients?.count).toBe(o.byClient.length - 3);

    const ids = new Set(env.tables.members.map((m) => m.id));
    const clientOf = (projectId?: string) => env.tables.clients.find((c) => c.id === env.tables.projects.find((p) => p.id === projectId)?.clientId)?.name ?? null;
    expect(f.clientChanges.map((c) => c.name)).toEqual(notable(totals(ids, (r) => clientOf(r.projectId), WEEK)));
    const onLeave = new Set(f.onLeave.map((l) => l.name));
    const people = notable(new Map([...totals(ids, (r) => env.tables.members.find((m) => m.id === r.memberId)!.name, WEEK)].filter(([name, [n, b]]) => n >= b || !onLeave.has(name))));
    expect(f.peopleChanges.map((p) => p.name)).toEqual(people);
    expect(f.onLeave).toEqual([{ name: "Moses Tumusiime", type: "Sick leave", days: 3 }]);
    expect(f.overdue).toEqual([]);
  });

  it("match the stored week for an admin scoped to Audit and Tax, and never leak beyond it", async () => {
    const f = await getDigest(diane(), { weekStart: WEEK }, NOW, env.db);
    const o = inScope(diane(), WEEK);
    expect(f).toMatchObject({ scope: ["Audit", "Tax"], people: 26 });
    expect(f.workedSeconds).toBeCloseTo(o.totalSeconds, 0);
    expect(f.clients.map((c) => c.name)).toEqual(o.byClient.slice(0, 3).map((c) => c.name));
    const teams = new Set(env.tables.teams.filter((t) => t.name === "Audit" || t.name === "Tax").map((t) => t.id));
    const scoped = new Set(env.tables.teamMembers.filter((l) => teams.has(l.teamId)).map((l) => env.tables.members.find((m) => m.id === l.memberId)!.name));
    const named = [...f.peopleChanges.map((p) => p.name), ...f.overdue, ...f.onLeave.map((l) => l.name)];
    for (const name of named) expect(scoped.has(name)).toBe(true);
    const text = digestText(f) + JSON.stringify(digestRequest(f));
    const scopedFirst = new Set([...scoped].map((n) => n.split(" ")[0]));
    for (const m of env.tables.members) {
      const first = m.name.split(" ")[0]!;
      if (!scoped.has(m.name) && !scopedFirst.has(first)) expect(text).not.toMatch(new RegExp(`\\b${first}\\b`));
    }
    const later = await getDigest(diane(), { weekStart: CURRENT }, LATER, env.db);
    for (const name of later.overdue) expect(scoped.has(name)).toBe(true);

    const advisory = env.tables.teams.find((t) => t.name === "Advisory")!;
    await expect(getDigest(diane(), { weekStart: WEEK, teamId: advisory.id }, NOW, env.db)).rejects.toThrow(AccessError);
    const audit = env.tables.teams.find((t) => t.name === "Audit")!;
    expect((await getDigest(diane(), { weekStart: WEEK, teamId: audit.id }, NOW, env.db)).scope).toEqual(["Audit"]);
    await expect(getDigest(as("Grace Mukamana"), { weekStart: WEEK }, NOW, env.db)).rejects.toThrow(AccessError);
    await expect(getDigest(as("Patrick Mugisha"), { weekStart: WEEK }, NOW, env.db)).rejects.toThrow(AccessError);
  });

  it("count overdue timesheets as Approvals does", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: LATER });
    for (const session of [owner(), diane()]) {
      const queue = await getTimesheets(session, { weekStart: CURRENT }, env.db);
      const late = queue.people.filter((p) => p.late).map((p) => p.name);
      expect(late.length).toBeGreaterThan(0);
      const f = await getDigest(session, { weekStart: CURRENT }, LATER, env.db);
      expect(f).toMatchObject({ current: false, previousWorkedSeconds: expect.any(Number) });
      expect(f.overdue).toEqual(late);
    }
    const early = await getDigest(owner(), { weekStart: CURRENT }, NOW, env.db);
    expect(early).toMatchObject({ current: true, overdue: [], previousWorkedSeconds: null, clientChanges: [], peopleChanges: [] });
  });

  it("are written as plain text with the right numbers", async () => {
    const f = await getDigest(owner(), { weekStart: WEEK }, NOW, env.db);
    const text = digestText(f);
    expect(text).toMatch(new RegExp(`^The firm logged ${hrs(f.workedSeconds).replace(".", "\\.")} in the week of 16–20 November across 40 people, `));
    for (const c of f.clients) expect(text).toContain(`${c.name} (${hrs(c.seconds)}`);
    expect(text).toContain("On leave: Moses (3 days of sick leave).");
    const scoped = digestText(await getDigest(diane(), { weekStart: WEEK }, NOW, env.db));
    expect(scoped).toMatch(/^The audit and tax teams logged /);
    const late = digestText(await getDigest(owner(), { weekStart: CURRENT }, LATER, env.db));
    expect(late).toMatch(/ people haven’t sent their timesheet for the week: /);
  });
});

describe("digest rewrites", () => {
  const facts = () => getDigest(owner(), { weekStart: WEEK }, NOW, env.db);

  it("shows a rewrite written through placeholders", async () => {
    enable();
    const f = await facts();
    const req = digestRequest(f);
    const fetch = provider(() => answer(TEMPLATE));
    const shown = await writeSummary(req);
    expect(shown).toEqual({ text: expand(TEMPLATE, req.slots), byAI: true });
    expect(shown.text).toContain(`${f.clients[0]!.name} (${hrs(f.clients[0]!.seconds)}`);
    const sent = JSON.parse(String(fetch.mock.calls[0]![1]!.body)).messages[0].content as string;
    expect(sent).toContain("<facts>");
    expect(sent).not.toContain("Tumusiime");
    const scoped = digestRequest(await getDigest(diane(), { weekStart: WEEK }, NOW, env.db));
    expect(ungrounded("Your team logged {worked} {when}, {billable}.", scoped)).toBeNull();
    expect(ungrounded("The audit and tax teams logged {worked} {when}.", scoped)).toBeNull();
  });

  it.each([
    ["no team or firm", "Work came to {worked} {when}."],
    ["a total beside a client", "The firm logged {worked} on {c1}."],
    ["a person beside a client", "The firm saw {m1} take on {c1}."],
    ["a total beside a person", "The firm logged {worked}, with {m1}."],
    ["a person's name outside a placeholder", "The firm logged {worked} {when}. Moses was on {c1}."],
    ["a client name outside a placeholder", "The firm logged {worked} {when}. Lakeside went up."],
    ["an unknown placeholder", "The firm logged {worked} {when} on {c9}."],
    ["a placeholder twice", "The firm logged {worked} and {worked}."],
    ["a number", "The firm logged 40 hours {when}."],
    ["you", "You logged {worked} {when}."],
  ])("refuses a rewrite with %s", async (_, template) => {
    const f = await facts();
    expect(f.peopleChanges.length).toBeGreaterThan(0);
    expect(ungrounded(template, digestRequest(f))).not.toBeNull();
  });

  it("falls back to the facts text when the rewrite is refused or the provider fails", async () => {
    enable();
    const f = await facts();
    for (const reply of [() => answer("The firm logged {worked} on {c1}."), () => new Response("overloaded", { status: 529 })]) {
      const g = fresh(f);
      const fetch = provider(reply);
      expect(await writeSummary(digestRequest(g))).toEqual({ text: digestText(g), byAI: false });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
    for (const k of ENV) delete process.env[k];
    const fetch = provider(() => answer(TEMPLATE));
    expect(await writeSummary(digestRequest(f))).toEqual({ text: digestText(f), byAI: false });
    expect(fetch).not.toHaveBeenCalled();
  });
});
