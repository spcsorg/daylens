import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { getAttendance, getCatalog, getDirectory, getMe, getOverview, getPeople as readPeople, getPerson as readPerson, getSettings, getTimesheets } from "@/lib/data";
import { getMyWeek } from "@/lib/data/my-week";
import { getReports } from "@/lib/data/reports";
import { connect } from "@/lib/db/client";
import { addDays, mondayOf } from "@/lib/domain/time";

// The older dashboard's People and Person also take the time.
const takesNow = /getPeople\(session: Session, args: PeopleArgs, now/.test(readFileSync("lib/data/index.ts", "utf8"));
type Read = (...args: unknown[]) => Promise<unknown>;
const getPeople = (s: unknown, range: unknown, now: number, db: unknown) => (readPeople as unknown as Read)(s, range, ...(takesNow ? [now] : []), db) as Promise<{ name: string; memberId: string }[]>;
const getPerson = (s: unknown, range: unknown, now: number, db: unknown) => (readPerson as unknown as Read)(s, range, ...(takesNow ? [now] : []), db);

/** Writes what each person in the database can open, so two versions of the dashboard can be compared on the same data. */
it("looks", async () => {
  const now = Date.parse(process.env.LOOK_NOW!);
  const { db, pool } = connect(process.env.DATABASE_URL!);
  const from = addDays(mondayOf(new Date(now).toISOString().slice(0, 10)), -7);
  const week = { from, to: addDays(from, 6) };
  const month = { from: addDays(from, -14), to: addDays(from, 6) };
  const pick = (x: object, keys: string[]) => Object.fromEntries(keys.map((k) => [k, (x as Record<string, unknown>)[k]]));
  const out: Record<string, Record<string, unknown>> = {};
  try {
    const { rows } = await pool.query("select id, name, role from members where status = 'active' order by name");
    for (const m of rows as { id: string; name: string; role: string }[]) {
      const s = { memberId: m.id };
      const reads: Record<string, () => Promise<unknown>> = {
        me: async () => pick(await getMe(s, db), ["member", "org", "teams", "clients", "projects", "waitingTimesheets"]),
        people: () => getPeople(s, week, now, db),
        person: async () => {
          const [first] = (await getPeople(s, week, now, db)).sort((a, b) => (a.name < b.name ? -1 : 1));
          return first ? getPerson(s, { ...week, memberId: first.memberId }, now, db) : "nobody";
        },
        overview: () => getOverview(s, week, now, db),
        timesheets: () => getTimesheets(s, { weekStart: from }, db),
        directory: async () => (await getDirectory(s, db)).people.map((p) => pick(p, ["name", "teams"])),
        catalog: async () => (await getCatalog(s, week, db)).clients.map((c) => pick(c, ["name", "code", "seconds"])),
        attendance: async () => (await getAttendance(s, month, now, db)).people.map((p) => pick(p, ["name", "cells", "daysWorked", "leaveDays"])),
        settings: async () => (await getSettings(s, db)).members.map((p) => pick(p, ["name", "role", "active"])),
        reports: () => getReports(s, { weekStart: from }, db, now),
        myWeek: () => getMyWeek(s, from, db),
      };
      const seen: Record<string, unknown> = { role: m.role };
      for (const [name, read] of Object.entries(reads)) {
        // A refusal is an answer. Anything else, such as a missing column, is a broken page.
        seen[name] = await read().catch((e: Error) => (e.constructor.name === "AccessError" ? "refused" : `BROKEN ${e.message} ${(e as { cause?: Error }).cause?.message ?? ""}`));
      }
      out[m.name] = seen;
    }
  } finally {
    await pool.end();
  }
  await writeFile(process.env.LOOK_OUT!, JSON.stringify(out, null, 1));
  expect(Object.keys(out).length).toBeGreaterThan(30);
}, 1_200_000);
