import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPerson } from "@/lib/data";
import { person } from "@/lib/data/queries";
import { seedTables } from "@/lib/data/seed";
import type { Block, Tables } from "@/lib/domain/model";
import { dayEnd, dayStart, wallHours } from "@/lib/domain/time";
import { seededDatabase } from "./db";

/** Europe/London's clocks go back on 31 Oct 2027 (a 25-hour day) and forward on 26 Mar 2028 (a 23-hour day). */
const NOW = Date.parse("2028-04-03T12:00:00Z");
const LONG_DAY_LATE = Date.parse("2027-10-31T23:55:00Z");
const AFTER_SHORT_DAY = Date.parse("2028-03-26T23:30:00Z");

function block(t: Tables, memberId: string, start: number, id: string): Block {
  const device = t.devices.find((d) => d.memberId === memberId)!;
  return { id, orgId: t.orgs[0]!.id, memberId, deviceId: device.id, revision: 1, start, end: start + 20 * 60_000, kind: "work", label: "Invented work", deleted: false };
}

function london(t: Tables) {
  t.orgs[0]!.policy = { ...t.orgs[0]!.policy, timeZone: "Europe/London" };
  const grace = t.members.find((m) => m.name === "Grace Mukamana")!;
  t.blocks.push(block(t, grace.id, LONG_DAY_LATE, "8b0f6a52-6d0e-4f61-9c55-3f1f0d7c2a01"), block(t, grace.id, AFTER_SHORT_DAY, "8b0f6a52-6d0e-4f61-9c55-3f1f0d7c2a02"));
  return { owner: { memberId: t.members.find((m) => m.name === "Paul Mwangi")!.id }, grace: grace.id };
}

const starts = (entries: { start: number }[]) => entries.map((e) => e.start);

describe("a person's day when the clocks change", () => {
  it("keeps the last hour of a 25-hour day and leaves the next day's first hour out of a 23-hour day", () => {
    const t = seedTables(NOW);
    const { owner, grace } = london(t);
    expect(starts(person(t, owner, { from: "2027-10-31", to: "2027-10-31", memberId: grace }).entries)).toContain(LONG_DAY_LATE);
    expect(starts(person(t, owner, { from: "2028-03-26", to: "2028-03-26", memberId: grace }).entries)).not.toContain(AFTER_SHORT_DAY);
    expect(starts(person(t, owner, { from: "2028-03-27", to: "2028-03-27", memberId: grace }).entries)).toContain(AFTER_SHORT_DAY);
  });
});

describe("a day's length and its hours on the clock", () => {
  it("is 25 hours when the clocks go back and 23 when they go forward", () => {
    expect((dayEnd("2027-10-31", "Europe/London") - dayStart("2027-10-31", "Europe/London")) / 3_600_000).toBe(25);
    expect((dayEnd("2028-03-26", "Europe/London") - dayStart("2028-03-26", "Europe/London")) / 3_600_000).toBe(23);
    expect((dayEnd("2026-11-27", "Africa/Kigali") - dayStart("2026-11-27", "Africa/Kigali")) / 3_600_000).toBe(24);
  });

  it("places a time by the clock, not by the hours since midnight, so the day and week views line up with its label", () => {
    expect(wallHours(Date.parse("2027-10-31T09:00:00Z"), "2027-10-31", "Europe/London")).toBe(9);
    expect(wallHours(LONG_DAY_LATE, "2027-10-31", "Europe/London")).toBeCloseTo(23 + 55 / 60, 6);
    expect(wallHours(Date.parse("2028-03-26T09:00:00Z"), "2028-03-26", "Europe/London")).toBe(10);
    expect(wallHours(Date.parse("2026-11-27T08:40:00Z"), "2026-11-27", "Africa/Kigali")).toBeCloseTo(10 + 40 / 60, 6);
  });
});

describe("loading a person's day from the database when the clocks change", () => {
  let env: Awaited<ReturnType<typeof seededDatabase>>;
  beforeAll(async () => {
    env = await seededDatabase();
    const t = env.tables;
    const { grace } = london(t);
    await env.pool.query("update orgs set policy = jsonb_set(policy, '{timeZone}', '\"Europe/London\"')");
    for (const b of t.blocks.filter((x) => x.start === LONG_DAY_LATE || x.start === AFTER_SHORT_DAY)) {
      await env.pool.query("insert into blocks (id, org_id, member_id, device_id, revision, start, \"end\", kind, label, deleted) values ($1, $2, $3, $4, 1, $5, $6, 'work', $7, false)",
        [b.id, b.orgId, grace, b.deviceId, new Date(b.start), new Date(b.end), b.label]);
    }
  });
  afterAll(async () => {
    await env.pool.end();
    await env.drop();
  });

  it("loads the last hour of a 25-hour day, and not the hour after a 23-hour day", async () => {
    const owner = { memberId: env.tables.members.find((m) => m.name === "Paul Mwangi")!.id };
    const grace = env.tables.members.find((m) => m.name === "Grace Mukamana")!.id;
    expect(starts((await getPerson(owner, { from: "2027-10-31", to: "2027-10-31", memberId: grace }, env.db)).entries)).toContain(LONG_DAY_LATE);
    const next = await getPerson(owner, { from: "2027-11-01", to: "2027-11-07", memberId: grace }, env.db);
    expect(next.entries[0]).toMatchObject({ start: Date.parse("2027-11-01T00:00:00Z"), end: Date.parse("2027-11-01T00:15:00Z") });
    expect(starts((await getPerson(owner, { from: "2028-03-26", to: "2028-03-26", memberId: grace }, env.db)).entries)).not.toContain(AFTER_SHORT_DAY);
  });
});
