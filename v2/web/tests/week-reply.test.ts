import { expect, it, vi } from "vitest";
import type { MyWeek } from "@/lib/data/my-week";
import { checkWeek, saveWeek } from "@/app/my-week/actions";
import { saveOrCheck } from "@/app/my-week/save";

vi.mock("@/app/my-week/actions", () => ({ saveWeek: vi.fn(), checkWeek: vi.fn() }));

const weekStart = "2031-03-03";
const entry = { date: weekStart, projectId: "p", hours: 2, description: "Stock count" };
const input = { weekStart, version: 1, submit: true, lines: [{ ...entry, description: " Stock count " }] };
const sent = { weekStart, version: 2, status: "submitted", lines: [entry] } as MyWeek;

it("checks the same member and Monday after a lost reply and never resends on Check status", async () => {
  vi.mocked(saveWeek).mockRejectedValueOnce(new Error("lost reply"));
  vi.mocked(checkWeek).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(sent);
  expect(await saveOrCheck("one", input, false)).toEqual({ unknown: true });
  expect(await saveOrCheck("one", input, true)).toEqual({ week: sent, confirmed: true });
  expect(checkWeek).toHaveBeenCalledWith("one", weekStart);
  expect(saveWeek).toHaveBeenCalledOnce();
});

it("keeps the draft if another submission arrived or the write never reached the firm", async () => {
  for (const week of [{ ...sent, lines: [{ ...entry, hours: 5 }] }, { ...sent, version: 1, status: "draft" as const }]) {
    vi.mocked(checkWeek).mockResolvedValueOnce(week);
    expect(await saveOrCheck("one", input, true)).toEqual({ week, confirmed: false });
  }
});
