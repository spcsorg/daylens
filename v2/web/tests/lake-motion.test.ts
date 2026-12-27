import { expect, it } from "vitest";
import { onWater, settle } from "../../app/renderer/src/screens/onboarding/daylight/motion";

it("keeps the hull on water even when the pointer leaves the lake", () => {
  expect(onWater(.545, .69)).toEqual({ x: .545, y: .69 });
  expect(onWater(-1, -1)).toEqual({ x: .31, y: .652 });
  expect(onWater(2, 2).x).toBeLessThan(.71);
  expect(onWater(2, 2).y).toBe(.808);
});

it("springs past rest and stops requesting frames at different refresh rates", () => {
  for (const rate of [30, 60, 120]) {
    const stem = { angle: .15, speed: 0 };
    let crossed = false;
    for (let i = 0; i < rate * 2; i++) {
      if (!settle(stem, 0, 1 / rate)) break;
      if (stem.angle < 0) crossed = true;
    }
    expect(crossed).toBe(true);
    expect(stem).toEqual({ angle: 0, speed: 0 });
  }
});
