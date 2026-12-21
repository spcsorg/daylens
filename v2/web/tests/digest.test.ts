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
const TEMPLATE = "{who} logged {worked} {when}, {billable}. Client work went to {c1} and {c2}.";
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
const CORE_DAY = () => (env.tables.orgs[0]!.policy.coreEnd - env.tables.orgs[0]!.policy.coreStart) * 60;
/** Working days of recorded leave for one person in the week starting on the given Monday. */
function leaveDays(memberId: string, week: string) {
  const days = [0, 1, 2, 3, 4].map((i) => addDays(week, i));
  return days.filter((d) => env.tables.leave.some((l) => l.memberId === memberId && l.startsOn <= d && l.endsOn >= d)).length;
}
/** People whose change isn't explained by leave: a fall beyond this week's leave, a rise beyond last week's, at a day's core hours each. */
function unexplained(ids: Set<string>, week: string) {
  const byId = totals(ids, (r) => r.memberId, week);
  const name = (id: string) => env.tables.members.find((m) => m.id === id)!.name;
  return new Map([...byId].filter(([id, [n, b]]) => (n >= b ? n - b > leaveDays(id, addDays(week, -7)) * CORE_DAY() : b - n > leaveDays(id, week) * CORE_DAY())).map(([id, v]) => [name(id), v]));
}
const withTime = (ids: Set<string>, week: string) => [...totals(ids, (r) => r.memberId, week)].filter(([, [n]]) => n > 0).length;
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
    const ids = new Set(env.tables.members.map((m) => m.id));
    expect(f).toMatchObject({ scope: null, from: WEEK, to: addDays(WEEK, 6), current: false, people: withTime(ids, WEEK) });
    expect(f.workedSeconds).toBeCloseTo(o.totalSeconds, 0);
    expect(f.billableSeconds).toBeCloseTo(o.billableSeconds, 0);
    expect(f.unattributedSeconds).toBeCloseTo(o.unattributedSeconds, 0);
    expect(f.previousWorkedSeconds).toBeCloseTo(o.previousTotalSeconds, 0);
    expect(f.clients.map((c) => c.name)).toEqual(o.byClient.slice(0, 3).map((c) => c.name));
    f.clients.forEach((c, i) => expect(c.seconds).toBeCloseTo(o.byClient[i]!.seconds, 0));
    expect(f.otherClients?.count).toBe(o.byClient.length - 3);

    const clientOf = (projectId?: string) => env.tables.clients.find((c) => c.id === env.tables.projects.find((p) => p.id === projectId)?.clientId)?.name ?? null;
    expect(f.clientChanges.map((c) => c.name)).toEqual(notable(totals(ids, (r) => clientOf(r.projectId), WEEK)));
    expect(f.peopleChanges.map((p) => p.name)).toEqual(notable(unexplained(ids, WEEK)));
    expect(f.onLeave).toEqual([{ name: "Moses Tumusiime", type: "Sick leave", days: 3 }]);
    expect(f.overdue).toEqual([]);
  });

  it("match the stored week for an admin scoped to Audit and Tax, and never leak beyond it", async () => {
    const f = await getDigest(diane(), { weekStart: WEEK }, NOW, env.db);
    const o = inScope(diane(), WEEK);
    const teams = new Set(env.tables.teams.filter((t) => t.name === "Audit" || t.name === "Tax").map((t) => t.id));
    const scopedIds = new Set(env.tables.teamMembers.filter((l) => teams.has(l.teamId)).map((l) => l.memberId));
    expect(f).toMatchObject({ scope: ["Audit", "Tax"], people: withTime(scopedIds, WEEK) });
    expect(f.peopleChanges.map((p) => p.name)).toEqual(notable(unexplained(scopedIds, WEEK)));
    expect(f.workedSeconds).toBeCloseTo(o.totalSeconds, 0);
    expect(f.clients.map((c) => c.name)).toEqual(o.byClient.slice(0, 3).map((c) => c.name));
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
    await expect(getDigest(owner(), { weekStart: WEEK, teamId: "00000000-0000-4000-8000-000000000000" }, NOW, env.db)).rejects.toThrow(AccessError);
  });

  it("refuse a team-scoped admin with no teams", async () => {
    const grace = member("Grace Mukamana").id;
    await env.pool.query("update members set role = 'admin', admin_scope = 'teams' where id = $1", [grace]);
    await env.pool.query("update team_members set is_admin_scope = false where member_id = $1", [grace]);
    try {
      await expect(getDigest(as("Grace Mukamana"), { weekStart: WEEK }, NOW, env.db)).rejects.toThrow(AccessError);
    } finally {
      await env.pool.query("update members set role = 'employee', admin_scope = null where id = $1", [grace]);
    }
  });

  it("leave out a change that leave explains, and only up to a day's core hours per day of leave", async () => {
    const later = await getDigest(owner(), { weekStart: CURRENT }, LATER, env.db);
    expect(later.peopleChanges.map((p) => p.name)).not.toContain("Moses Tumusiime");
    expect(later.peopleChanges.map((p) => p.name)).toEqual(notable(unexplained(new Set(env.tables.members.map((m) => m.id)), CURRENT)));

    const ken = member("Ken Baraka");
    const org = env.tables.orgs[0]!.id;
    const gone = await env.pool.query("delete from daily_rollups where member_id = $1 and date >= $2 and date <= $3 returning *", [ken.id, WEEK, addDays(WEEK, 6)]);
    expect(gone.rows.length).toBeGreaterThan(0);
    try {
      await env.pool.query("insert into leave (org_id, member_id, type, starts_on, ends_on) values ($1, $2, 'Sick leave', $3, $3)", [org, ken.id, addDays(WEEK, 1)]);
      const one = await getDigest(owner(), { weekStart: WEEK }, NOW, env.db);
      expect(one.peopleChanges.find((p) => p.name === "Ken Baraka")).toMatchObject({ seconds: 0 });
      expect(one.onLeave).toContainEqual({ name: "Ken Baraka", type: "Sick leave", days: 1 });
      await env.pool.query("update leave set starts_on = $1, ends_on = $2 where member_id = $3", [WEEK, addDays(WEEK, 4), ken.id]);
      const week = await getDigest(owner(), { weekStart: WEEK }, NOW, env.db);
      expect(week.peopleChanges.map((p) => p.name)).not.toContain("Ken Baraka");
    } finally {
      await env.pool.query("delete from leave where member_id = $1", [ken.id]);
      await env.pool.query("insert into daily_rollups select * from json_populate_recordset(null::daily_rollups, $1)", [JSON.stringify(gone.rows)]);
    }
  });

  it("write a person's full name only when someone else in scope shares the first name", async () => {
    const before = await getDigest(owner(), { weekStart: CURRENT }, LATER, env.db);
    expect(digestText(before)).toContain(": Beatrice, Diane, Esther, ");
    const other = env.tables.members.find((m) => !before.overdue.includes(m.name) && m.name !== "Paul Mwangi")!;
    await env.pool.query("update members set name = 'Esther Twin' where id = $1", [other.id]);
    try {
      const f = await getDigest(owner(), { weekStart: CURRENT }, LATER, env.db);
      expect(f.sharedFirstNames).toEqual(["Esther"]);
      expect(digestText(f)).toContain(": Beatrice, Diane, Esther Mutoni, ");
    } finally {
      await env.pool.query("update members set name = $1 where id = $2", [other.name, other.id]);
    }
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
    expect(text).toMatch(new RegExp(`^The firm logged ${hrs(f.workedSeconds).replace(".", "\\.")} in the week of 16–22 November across ${f.people} people, `));
    for (const c of f.clients) expect(text).toContain(`${c.name} (${hrs(c.seconds)}`);
    expect(text).toContain("On leave: Moses (3 days of sick leave).");
    const scoped = digestText(await getDigest(diane(), { weekStart: WEEK }, NOW, env.db));
    expect(scoped).toMatch(/^The Audit and Tax teams logged /);
    const late = digestText(await getDigest(owner(), { weekStart: CURRENT }, LATER, env.db));
    expect(late).toMatch(/ people haven’t sent their timesheet for the week: /);
  });

  it("write a client or total with nothing the week before as new, never as a change from none", async () => {
    const f = await getDigest(owner(), { weekStart: WEEK }, NOW, env.db);
    const c = f.clients[0]!;
    const text = digestText({ ...f, previousWorkedSeconds: 0, clients: [{ ...c, previousSeconds: 0 }, ...f.clients.slice(1)] });
    expect(text).toContain(`${c.name}, new this week (${hrs(c.seconds)})`);
    expect(text).not.toMatch(/That’s|none the week before/);
  });
});

describe("digest rewrites", () => {
  const facts = () => getDigest(owner(), { weekStart: CURRENT }, LATER, env.db);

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
    expect(shown.text).toMatch(/^The firm logged /);
    const scoped = digestRequest(await getDigest(diane(), { weekStart: WEEK }, NOW, env.db));
    expect(ungrounded("{who} logged {worked} {when}, {billable}.", scoped)).toBeNull();
    expect(expand("{who} logged {worked}.", scoped.slots)).toMatch(/^The Audit and Tax teams logged /);
    for (const named of ["The audit team logged {worked} {when}.", "Your team logged {worked} {when}.", "The Audit and Tax teams logged {worked}.", "{who} logged {worked} for the firm."]) {
      expect(ungrounded(named, scoped)).not.toBeNull();
    }
    expect(ungrounded("{who} logged {worked} {when}. {m1}.", digestRequest(f))).toBeNull();
  });

  it.each([
    ["no team or firm", "Work came to {worked} {when}."],
    ["the firm outside its placeholder", "The firm logged {worked} {when}."],
    ["a total beside a client", "{who} logged {worked} on {c1}."],
    ["a person beside a client", "{who} saw {m1} take on {c1}."],
    ["a total beside a person", "{who} logged {worked}, with {m1}."],
    ["a person, then they", "{who} logged {worked} {when}. {m1}. They spent {c1}."],
    ["clients, then whose work this was", "{who} logged {worked}. {c1}, {c2}. This was the work of {m1}."],
    ["a client, then whose work it was", "{who} logged {worked}. {c1}. Its work came from {m1}."],
    ["a person's name outside a placeholder", "{who} logged {worked} {when}. Moses was on {c1}."],
    ["a client name outside a placeholder", "{who} logged {worked} {when}. Lakeside went up."],
    ["an unknown placeholder", "{who} logged {worked} {when} on {c9}."],
    ["a placeholder twice", "{who} logged {worked} and {worked}."],
    ["a number", "{who} logged 40 hours {when}."],
    ["you", "You logged {worked} {when}."],
  ])("refuses a rewrite with %s", async (_, template) => {
    const f = await facts();
    expect(f.peopleChanges.length).toBeGreaterThan(0);
    const req = digestRequest(f);
    for (const [, id] of template.matchAll(/\{(\w+)\}/g)) if (id !== "c9") expect(req.slots).toHaveProperty(id!);
    expect(ungrounded(template, req)).not.toBeNull();
  });

  it("refuses overdue people followed by a total that reads as theirs", async () => {
    const f = await getDigest(owner(), { weekStart: CURRENT }, LATER, env.db);
    const req = digestRequest(f);
    expect(req.slots.overdue).toBeDefined();
    expect(ungrounded("{who} logged {worked} {when}. {overdue}", req)).toBeNull();
    expect(expand("{overdue} {who} logged {worked}.", req.slots)).toMatch(/others\. The firm logged /);
    expect(expand("{overdue}.", req.slots)).not.toMatch(/\.\./);
    expect(ungrounded("{who} logged {worked} {when}. {overdue} They logged {unassigned}.", req)).not.toBeNull();
    expect(ungrounded("{who} logged {worked} {when}. {overdue}. They also had {unassigned}.", req)).not.toBeNull();
  });

  it("falls back to the facts text when the rewrite is refused or the provider fails", async () => {
    enable();
    const f = await facts();
    for (const reply of [() => answer("{who} logged {worked} on {c1}."), () => new Response("overloaded", { status: 529 })]) {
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
