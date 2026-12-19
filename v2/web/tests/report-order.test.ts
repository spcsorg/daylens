import { expect, it } from "vitest";
import { percentages } from "@/app/(admin)/reports/order";

it("rounds attribution shares to whole percents that always add up to 100", () => {
  expect(percentages([1, 1, 1])).toEqual([34, 33, 33]);
  expect(percentages([5, 5, 990])).toEqual([1, 0, 99]);
  expect(percentages([2966.4, 450, 183.6])).toEqual([82, 13, 5]);
  expect(percentages([7200, 0, 0])).toEqual([100, 0, 0]);
  expect(percentages([0, 0, 0])).toEqual([0, 0, 0]);
  for (let seed = 1; seed < 200; seed++) {
    const values = [seed * 37 % 101, seed * 53 % 89, seed * 71 % 97];
    const shares = percentages(values);
    if (values.some(Boolean)) expect(shares.reduce((n, v) => n + v, 0)).toBe(100);
    values.forEach((v, i) => expect(Math.abs(shares[i]! - 100 * v / values.reduce((n, x) => n + x, 0))).toBeLessThan(1));
  }
});
