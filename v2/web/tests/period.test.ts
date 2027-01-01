import { expect, it } from "vitest";
import { daysDrawn, period, workPeriod } from "@/lib/period";

it("names a week by the seven days it counts", () => {
  const p = period("week", "2026-12-16", "2026-12-21");
  expect([p.from, p.to, p.label]).toEqual(["2026-12-14", "2026-12-20", "14 – 20 December"]);
  expect(period("week", "2026-12-30", "2027-01-05").label).toBe("28 December – 3 January");
});

it("draws a week's working days and any other day worked, but not a glance under 15 minutes", () => {
  const seconds: Record<string, number> = { "2026-12-19": 899, "2026-12-20": 900 };
  const week = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]
    .map((date) => ({ date, seconds: seconds[date] ?? 0 }));
  expect(daysDrawn(week, [1, 2, 3, 4, 5]).map((d) => d.date.slice(8))).toEqual(["14", "15", "16", "17", "18", "20"]);
  expect(daysDrawn(week, [1, 2, 3, 4, 5, 6]).map((d) => d.date.slice(8))).toEqual(["14", "15", "16", "17", "18", "19", "20"]);
});

it("ends people's recorded work at yesterday, whatever day is asked for", () => {
  const friday = "2027-01-01";
  for (const date of [undefined, friday, "2027-01-05"]) {
    const day = workPeriod("day", date, friday);
    expect([day.from, day.current, day.later]).toEqual(["2026-12-31", false, null]);
  }
  expect(workPeriod("day", "2026-12-30", friday).later).toBe("2026-12-31");
  const week = workPeriod("week", undefined, friday);
  expect([week.from, week.to, week.current, week.later]).toEqual(["2026-12-28", "2027-01-03", true, null]);
  expect(workPeriod("month", undefined, friday)).toMatchObject({ from: "2026-12-01", current: false, later: null });
  expect(workPeriod("week", undefined, "2027-01-04")).toMatchObject({ from: "2026-12-28", current: false, later: null });
});
