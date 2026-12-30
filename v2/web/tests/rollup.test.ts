import { describe, expect, it } from "vitest";
import { requireAdmin } from "@/lib/data/access";
import { person, sentLines, timesheetQueue, timesheetReview } from "@/lib/data/queries";
import { seedTables } from "@/lib/data/seed";
import { countOnce, rollupDay, type Policy } from "@/lib/domain/rollup";
import { addDays, atLocalTime, dayStart, timesheetDue } from "@/lib/domain/time";
import { hoursText } from "@/lib/format";
import { period } from "@/lib/period";
import { timesheetsTable } from "@/lib/tables";
import { duration, workOnDay } from "../../app/renderer/src/lib/format.ts";

const policy: Policy = { timeZone: "Africa/Kigali", coreStart: 8 * 60 + 30, coreEnd: 17 * 60 + 30, workingDays: [1, 2, 3, 4, 5] };
const thursday = "2026-11-19";
const at = (date: string, h: number, m = 0) => dayStart(date, policy.timeZone) + (h * 60 + m) * 60_000;
const billable = (p: string) => p !== "internal";

describe("rollupDay", () => {
  it("splits a day into one row per project plus one row for unattributed work and idle time", () => {
    const rows = rollupDay(
      [
        { start: at(thursday, 8), end: at(thursday, 10), kind: "work", projectId: "audit" },
        { start: at(thursday, 10), end: at(thursday, 10, 30), kind: "work" },
        { start: at(thursday, 10, 30), end: at(thursday, 11), kind: "idle" },
        { start: at(thursday, 12), end: at(thursday, 13), kind: "away" },
        { start: at(thursday, 13), end: at(thursday, 14), kind: "work", projectId: "internal" },
        { start: at(thursday, 19), end: at(thursday, 20), kind: "work", projectId: "audit" },
      ],
      thursday,
      policy,
      billable,
    );
    const by = Object.fromEntries(rows.map((r) => [r.projectId ?? "none", r]));
    expect(by.audit).toMatchObject({ seconds: 3 * 3600, billableSeconds: 3 * 3600, coreSeconds: 1.5 * 3600, idleSeconds: 0 });
    expect(by.internal).toMatchObject({ seconds: 3600, billableSeconds: 0, coreSeconds: 3600 });
    expect(by.none).toMatchObject({ seconds: 1800, billableSeconds: 0, coreSeconds: 1800, idleSeconds: 1.5 * 3600 });
  });

  it("counts work for a billable client as billable before it has a project", () => {
    const work = (h: number, clientBillable?: boolean) => ({ start: at(thursday, h), end: at(thursday, h + 1), kind: "work" as const, clientBillable });
    const rows = rollupDay([work(9, true), work(10, false), work(11), { ...work(12, true), projectId: "internal" }, { ...work(13, true), kind: "idle" }], thursday, policy, billable);
    expect(rows.map((r) => [r.projectId, r.seconds, r.billableSeconds])).toEqual([[undefined, 3 * 3600, 3600], ["internal", 3600, 0]]);
  });

  it("uses the org's local day, clipping blocks that cross midnight", () => {
    const rows = rollupDay([{ start: at(thursday, 23), end: at("2026-11-20", 1), kind: "work", projectId: "audit" }], thursday, policy, billable);
    expect(rows).toEqual([{ projectId: "audit", seconds: 3600, billableSeconds: 3600, coreSeconds: 0, idleSeconds: 0 }]);
  });

  it("keeps Saturday's last hour when Sunday starts at 1 AM", () => {
    const chile = { ...policy, timeZone: "America/Santiago" };
    const start = Date.parse("2026-09-05T23:15:00-04:00");
    const blocks = [{ start, end: start + 30 * 60_000, kind: "work" as const }];
    expect(rollupDay(blocks, "2026-09-05", chile, billable)[0]?.seconds).toBe(1800);
    expect(rollupDay(blocks, "2026-09-06", chile, billable)).toEqual([]);
  });

  it("counts no core hours on a day the org doesn't work", () => {
    const saturday = "2026-11-21";
    const rows = rollupDay([{ start: at(saturday, 9), end: at(saturday, 11), kind: "work", projectId: "audit" }], saturday, policy, billable);
    expect(rows[0]).toMatchObject({ seconds: 7200, coreSeconds: 0 });
  });

  it("counts the whole of a day the clocks change on", () => {
    // Both clock changes fall on a Sunday, so the test works Sundays to reach core hours.
    const newYork: Policy = { ...policy, timeZone: "America/New_York", workingDays: [1, 2, 3, 4, 5, 7] };
    const late = dayStart("2026-11-01", newYork.timeZone) + (23 * 60 + 15) * 60_000;
    const rows = rollupDay([{ start: late, end: late + 30 * 60_000, kind: "work", projectId: "audit" }], "2026-11-01", newYork, billable);
    expect(rows).toEqual([{ projectId: "audit", seconds: 1800, billableSeconds: 1800, coreSeconds: 0, idleSeconds: 0 }]);
    const core = atLocalTime("2026-11-01", 8 * 60 + 30, newYork.timeZone);
    const morning = rollupDay([{ start: core, end: core + 3600_000, kind: "work", projectId: "audit" }], "2026-11-01", newYork, billable);
    expect(morning[0]).toMatchObject({ seconds: 3600, coreSeconds: 3600 });

    const lastHalfHour = dayStart("2026-03-09", newYork.timeZone) - 30 * 60_000;
    const spring = rollupDay([{ start: lastHalfHour, end: lastHalfHour + 30 * 60_000, kind: "work", projectId: "audit" }], "2026-03-08", newYork, billable);
    expect(spring[0]).toMatchObject({ seconds: 1800 });
    const spill = rollupDay([{ start: lastHalfHour, end: lastHalfHour + 30 * 60_000, kind: "work", projectId: "audit" }], "2026-03-09", newYork, billable);
    expect(spill).toEqual([]);
  });

  it("counts time on two computers once, for the work that started last", () => {
    const work = (id: string, from: number, to: number, projectId: string) => ({ id, start: at(thursday, 9, from), end: at(thursday, 9, to), kind: "work" as const, projectId });
    const long = work("a", 0, 60, "audit"), short = work("b", 20, 30, "internal"), tail = work("c", 55, 90, "tax");
    const minutes = (blocks: typeof long[]) => Object.fromEntries(rollupDay(blocks, thursday, policy, billable).map((r) => [r.projectId, r.seconds / 60]));
    expect(minutes([long, short, tail])).toEqual({ audit: 45, internal: 10, tax: 35 });
    expect(minutes([tail, short, long])).toEqual({ audit: 45, internal: 10, tax: 35 });
    expect(minutes([long, { ...long, id: "z", projectId: "tax" }])).toEqual({ tax: 60 });
    expect(countOnce([long, short]).map((b) => [b.projectId, (b.start - long.start) / 60_000, (b.end - long.start) / 60_000])).toEqual([["audit", 0, 20], ["internal", 20, 30], ["audit", 30, 60]]);
  });

  it("ignores deleted blocks", () => {
    expect(rollupDay([{ start: at(thursday, 9), end: at(thursday, 10), kind: "work", projectId: "audit", deleted: true }], thursday, policy, billable)).toEqual([]);
  });
});

it("shows only the part of each session inside the person's day or week, counting overlapping devices once", () => {
  const t = seedTables(Date.parse("2026-12-28T10:00:00Z"), 0);
  const owner = { memberId: t.members.find((m) => m.role === "owner")!.id };
  const { memberId, orgId, id: deviceId } = t.devices[0]!;
  const week = { memberId, from: "2026-12-28", to: "2027-01-03" };
  const monday = at(week.from, 0);
  const next = at("2027-01-04", 0);
  const quarter = 15 * 60_000;
  const block = { memberId, orgId, deviceId, revision: 1, deleted: false, kind: "work" as const, app: "Planner" };
  t.blocks = [
    { ...block, id: "a", start: monday - quarter, end: monday + quarter },
    { ...block, id: "b", deviceId: "other", start: monday, end: monday + quarter / 3, app: "Notes" },
    { ...block, id: "c", start: next - quarter, end: next + quarter },
  ];
  const data = person(t, owner, week);
  expect(data.entries.map((e) => [e.start, e.end])).toEqual([
    [monday, monday + quarter / 3], [monday + quarter / 3, monday + quarter], [next - quarter, next],
  ]);
  expect([data.firstSeen, data.lastSeen]).toEqual([monday, next]);
  expect(data.apps).toEqual([{ name: "Planner", seconds: 1500 }, { name: "Notes", seconds: 300 }]);
  const day = person(t, owner, { ...week, from: "2027-01-04", to: "2027-01-04" });
  expect(day.entries[0]).toMatchObject({ start: next, end: next + quarter });
});

it("shows the same midnight carry on the desktop day selected within a week and the web day", () => {
  const t = seedTables(Date.parse("2026-12-28T10:00:00Z"), 0);
  const owner = { memberId: t.members.find((m) => m.role === "owner")!.id };
  const { memberId, orgId, id: deviceId } = t.devices[0]!;
  const midnight = at("2027-01-01", 0);
  t.blocks = [{ memberId, orgId, deviceId, id: "a", revision: 1, deleted: false, kind: "work", start: midnight - 900_000, end: midnight + 900_000 }];
  const week = person(t, owner, { memberId, from: "2026-12-28", to: "2027-01-03" });
  for (const date of ["2026-12-31", "2027-01-01"]) {
    const day = person(t, owner, { memberId, from: date, to: date });
    expect(workOnDay(week.entries, date, policy.timeZone).map((e) => [e.start, e.end])).toEqual(day.entries.map((e) => [e.start, e.end]));
  }
});

it("keeps short Sunday work in the review and export across New Year, separate from edited hours", () => {
  const t = seedTables(Date.parse("2026-12-28T10:00:00Z"), 0);
  const access = requireAdmin(t, { memberId: t.members.find((m) => m.role === "owner")!.id });
  const sheet = t.timesheets.find((s) => s.status === "submitted")!;
  const { memberId, orgId } = sheet;
  const projectId = t.projects[0]!.id;
  const week = period("week", "2027-01-03", "2027-01-04");
  const start = Date.parse("2026-12-31T23:30:00+02:00");
  const blocks = [
    { id: "a", start, end: start + 60 * 60_000, kind: "work" as const, projectId },
    { id: "b", start: start + 30 * 60_000, end: start + 60 * 60_000, kind: "work" as const, projectId },
  ];
  t.dailyRollups = ["2026-12-31", "2027-01-01"].flatMap((date) =>
    rollupDay(blocks, date, policy, billable).map((r) => ({ ...r, memberId, orgId, date })));
  t.dailyRollups.push({ memberId, orgId, date: week.to, seconds: 360, coreSeconds: 0, billableSeconds: 0, idleSeconds: 0 });
  t.timesheetLines = [{ timesheetId: sheet.id, date: "2027-01-01", projectId, hours: 1.25, description: "Revised" }];
  const row = timesheetQueue(t, access, { weekStart: week.from }, []).people.find((p) => p.memberId === memberId)!;
  const review = timesheetReview(t, access, sheet.id, null);
  expect(row.trackedSeconds).toBe(66 * 60);
  expect(review.tracked.reduce((a, h) => a + h, 0) * 3600).toBeCloseTo(row.trackedSeconds);
  expect(review.days.at(-1)).toBe("2027-01-03");
  expect(review.claimed.reduce((a, h) => a + h, 0)).toBe(1.25);
  expect(sentLines(t, access, [row]).map((l) => l.hours)).toEqual([1.25]);
});

it("rounds recorded time the same way in approval details, the queue and the export", () => {
  const t = seedTables(Date.parse("2026-12-28T10:00:00Z"), 0);
  const access = requireAdmin(t, { memberId: t.members.find((m) => m.role === "owner")!.id });
  const sheet = t.timesheets.find((s) => s.status === "submitted")!;
  const { memberId, orgId, weekStart } = sheet;
  for (const pieces of [[3654], [1950], [310.006, 620.012, 2723.982], [310.001, 620.002, 1019.997]]) {
    t.dailyRollups = pieces.map((seconds, i) => ({
      memberId, orgId, date: addDays(weekStart, i ? 1 : 0), seconds, coreSeconds: 0, billableSeconds: 0, idleSeconds: 0,
    }));
    const row = timesheetQueue(t, access, { weekStart }, []).people.find((p) => p.memberId === memberId)!;
    const review = timesheetReview(t, access, sheet.id, null);
    const recorded = review.trackedSeconds.reduce((a, s) => a + s, 0);
    const exported = timesheetsTable([row], weekStart, policy.timeZone).rows[0]![3];
    expect(hoursText(recorded)).toBe(String(exported));
    expect(duration(recorded * 1000)).toBe(duration(row.trackedSeconds * 1000));
  }
});

describe("timesheetDue", () => {
  it("puts the deadline on the firm's wall clock, in the week or the week after, across a clock change", () => {
    expect(timesheetDue({ timeZone: "Africa/Kigali", deadlineDay: 5, deadlineTime: 18 * 60 }, "2026-11-23")).toBe(Date.parse("2026-11-27T16:00:00Z"));
    // New York leaves daylight time on Sunday 1 November 2026.
    const newYork = { timeZone: "America/New_York", deadlineTime: 10 * 60 };
    expect(timesheetDue({ ...newYork, deadlineDay: 5 }, "2026-10-26")).toBe(Date.parse("2026-10-30T14:00:00Z"));
    expect(timesheetDue({ ...newYork, deadlineDay: 8 }, "2026-10-26")).toBe(Date.parse("2026-11-02T15:00:00Z"));
  });
});
