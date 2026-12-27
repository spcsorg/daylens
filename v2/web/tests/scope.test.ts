import { describe, expect, it } from "vitest";
import { AccessError } from "@/lib/data/access";
import { me, overview, people, person } from "@/lib/data/queries";
import { seedTables } from "@/lib/data/seed";

const NOW = Date.parse("2026-11-27T08:40:00Z");
const t = seedTables(NOW);
const byName = (name: string) => t.members.find((m) => m.name === name)!;
const diane = { memberId: byName("Diane Ingabire").id };
const owner = { memberId: byName("Paul Mwangi").id };
const week = { from: "2026-11-16", to: "2026-11-22" };
const advisory = t.teams.find((x) => x.name === "Advisory")!;

describe("admin scope in the data-access module", () => {
  it("stops an admin scoped to Accounting and Tax from reading an Advisory member", () => {
    expect(() => person(t, diane, { ...week, memberId: byName("Tomás Herrera").id }, NOW)).toThrow(AccessError);
    expect(person(t, diane, { ...week, memberId: byName("Grace Mukamana").id }, NOW).member.name).toBe("Grace Mukamana");
  });

  it("lists only the admin's teams in the people table and the overview", () => {
    const rows = people(t, diane, week, NOW);
    expect(rows.length).toBe(26);
    expect(rows.every((r) => r.teams.some((x) => x === "Accounting" || x === "Tax"))).toBe(true);
    expect(overview(t, diane, week, NOW).people).toBe(26);
    expect(me(t, diane).teams.map((x) => x.name).sort()).toEqual(["Accounting", "Tax"]);
  });

  it("refuses a team filter outside the admin's scope", () => {
    expect(() => people(t, diane, { ...week, teamId: advisory.id }, NOW)).toThrow(AccessError);
  });

  it("lets the owner see the whole firm", () => {
    expect(people(t, owner, week, NOW).length).toBe(40);
    expect(person(t, owner, { ...week, memberId: byName("Tomás Herrera").id }, NOW).member.name).toBe("Tomás Herrera");
  });

  it("keeps employees and strangers out", () => {
    expect(() => me(t, { memberId: byName("Grace Mukamana").id })).toThrow("Only admins can open the dashboard");
    expect(() => me(t, { memberId: "00000000-0000-4000-8000-000000000000" })).toThrow(AccessError);
    expect(() => me(t, null)).toThrow("Not signed in");
  });
});

describe("rollup totals", () => {
  it("match the blocks they were built from", () => {
    const grace = byName("Grace Mukamana").id;
    const day = person(t, owner, { from: "2026-11-26", to: "2026-11-26", memberId: grace }, NOW);
    const worked = day.entries.filter((e) => e.kind === "work").reduce((a, e) => a + (e.end - e.start) / 1000, 0);
    expect(day.totals.seconds).toBe(worked);
    expect(day.totals.seconds).toBe(8 * 3600 + 58 * 60);
    expect(day.totals.billableSeconds / day.totals.seconds).toBeCloseTo(0.8, 2);
    expect(day.totals.coverage).toBeCloseTo(0.88, 2);
  });

  it("add up across the firm to the people table", () => {
    const o = overview(t, owner, week, NOW);
    const sum = people(t, owner, week, NOW).reduce((a, r) => a + r.seconds, 0);
    expect(o.totalSeconds).toBeCloseTo(sum, 6);
    expect(o.byClient.reduce((a, c) => a + c.seconds, 0)).toBeCloseTo(o.withProjectSeconds, 6);
  });

  it("count as logging time only the people with time in the period and filters", () => {
    const rows = people(t, owner, week, NOW);
    expect(overview(t, owner, week, NOW).logged).toBe(rows.filter((r) => r.seconds > 0).length);
    const worked = t.dailyRollups.find((r) => r.projectId && r.date >= week.from && r.date <= week.to)!;
    const clientId = t.projects.find((p) => p.id === worked.projectId)!.clientId;
    const one = overview(t, owner, { ...week, clientId }, NOW);
    expect(one.logged).toBeGreaterThan(0);
    expect(one.logged).toBeLessThan(one.people);
  });
});

describe("the overview average", () => {
  const reviewers = t.members.filter((m) => m.status === "active" && (m.role === "owner" || m.role === "approver"));
  const withoutTime = (ids: Set<string>) => ({ ...t, dailyRollups: t.dailyRollups.filter((r) => !ids.has(r.memberId)) });

  it("counts owners and approvers as tracked only when they recorded time", () => {
    expect(reviewers.length).toBeGreaterThan(1);
    const idle = overview(withoutTime(new Set(reviewers.map((m) => m.id))), owner, week, NOW);
    expect(idle.people).toBe(40);
    expect(idle.tracked).toBe(40 - reviewers.length);

    const some = new Set(reviewers.slice(1).map((m) => m.id));
    const mixed = overview(withoutTime(some), owner, week, NOW);
    expect(mixed.tracked).toBe(40 - some.size);
  });

  it("leaves idle owners and approvers out of core-hours coverage too, and keeps those who recorded time whatever the filter", () => {
    const all = new Set(reviewers.map((m) => m.id));
    const idle = overview(withoutTime(all), owner, week, NOW);
    const idleCoverage = idle.coverage!;
    const manual = people(withoutTime(all), owner, week, NOW).filter((r) => !all.has(byName(r.name).id));
    expect(idleCoverage).toBeCloseTo(manual.reduce((a, r) => a + (r.coverage ?? 0), 0) / manual.length, 6);

    const client = t.clients[0]!.id;
    const filtered = overview(t, owner, { ...week, clientId: client }, NOW);
    expect(filtered.tracked).toBe(overview(t, owner, week, NOW).tracked);
  });

  it("is the total over the tracked people, as the tile says", () => {
    const o = overview(withoutTime(new Set(reviewers.map((m) => m.id))), owner, week, NOW);
    expect(o.totalSeconds / o.tracked).toBeGreaterThan(o.totalSeconds / o.people);
  });

  it("excludes people with no recorded work regardless of role, but keeps the roster count", () => {
    const worker = byName("Grace Mukamana").id;
    const otherTeamWorker = byName("Tomás Herrera").id;
    const recordedOnly = withoutTime(new Set(t.members.filter((m) => m.id !== worker && m.id !== otherTeamWorker).map((m) => m.id)));

    const firm = overview(recordedOnly, owner, week, NOW);
    expect(firm.people).toBe(40);
    expect(firm.totalSeconds).toBeGreaterThan(0);
    expect(firm.tracked).toBe(2);

    const team = overview(recordedOnly, diane, week, NOW);
    const own = person(recordedOnly, diane, { ...week, memberId: worker }, NOW);
    expect(team.people).toBe(26);
    expect(team.totalSeconds).toBe(own.totals.seconds);
    expect(team.tracked).toBe(1);
    expect(team.coverage).toBeCloseTo(own.totals.coverage!, 6);
  });
});
