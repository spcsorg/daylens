import { expect, it } from "vitest";
import { seedTables } from "@/lib/data/seed";
import { overview } from "@/lib/data/queries";
import type { Block, Tables } from "@/lib/domain/model";

const NOW = Date.parse("2026-11-27T08:40:00Z"), MINUTE = 60_000;
const range = { from: "2026-11-23", to: "2026-11-29" };
const firm = seedTables(NOW);

/** One person's morning: work from `start` to `end` minutes ago, with their computer last heard from `seen` minutes ago. */
function morning(...work: { start: number; end: number; seen: number }[]) {
  const t: Tables = { ...firm };
  const owner = t.members.find((m) => m.role === "owner")!;
  const person = t.members.find((m) => m.role === "employee")!;
  const device = t.devices.find((d) => d.memberId === person.id)!;
  const block = t.blocks.find((b) => b.memberId === person.id && b.kind === "work")!;
  t.devices = [{ ...device, lastSeenAt: NOW - Math.min(...work.map((w) => w.seen)) * MINUTE }];
  t.blocks = work.map((w, i): Block => ({ ...block, id: `b${i}`, start: NOW - w.start * MINUTE, end: NOW - w.end * MINUTE }));
  return overview(t, { memberId: owner.id }, range, NOW);
}

it("counts someone working between two check-ins, which are 15 minutes apart", () => {
  expect(morning({ start: 60, end: 14, seen: 14 }).activeCount).toBe(1);
});

it("doesn't count someone who has left their computer on", () => {
  expect(morning({ start: 120, end: 60, seen: 1 }).activeCount).toBe(0);
});

it("shows the hours recorded today, not the time since the latest work began", () => {
  const o = morning({ start: 90, end: 60, seen: 2 }, { start: 5, end: 2, seen: 2 });
  expect(o.active[0]!.seconds).toBe(33 * 60);
});
