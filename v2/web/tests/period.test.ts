import { expect, it } from "vitest";
import { period } from "@/lib/period";

it("names a week by the seven days it counts", () => {
  const p = period("week", "2026-12-16", "2026-12-21");
  expect([p.from, p.to, p.label]).toEqual(["2026-12-14", "2026-12-20", "14–20 December"]);
  expect(period("week", "2026-12-30", "2027-01-05").label).toBe("28 December – 3 January");
});
