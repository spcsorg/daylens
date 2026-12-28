// The TEST build's own database: two invented firms, one a month old and one nobody has set up yet.
// Usage: test-firm.mjs <migrations folder> <where to write the record's days>, with DATABASE_URL on this computer.
import { writeFileSync } from "node:fs";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { createOrg } from "../lib/data/invite";
import { seedTables } from "../lib/data/seed";
import { connect } from "../lib/db/client";
import { replaceAll } from "../lib/db/store";
import { MEMBERS, ORG, seedDay } from "../lib/domain/firm";
import { addDays, dayStart, localDate, mondayOf } from "../lib/domain/time";

const url = new URL(process.env.DATABASE_URL!);
if (url.hostname !== "127.0.0.1") throw new Error("Only a database on this computer");
const root = new URL(url);
root.pathname = "/postgres";
const admin = new Client({ connectionString: root.href });
await admin.connect();
const { rowCount } = await admin.query("select 1 from pg_database where datname = $1", [url.pathname.slice(1)]);
if (rowCount) await admin.query(`drop database ${url.pathname.slice(1)}`);
await admin.query(`create database ${url.pathname.slice(1)}`);
await admin.end();

const now = Date.now();
const today = localDate(now, ORG.timeZone);
const { db, pool } = connect(url.href);
try {
  await migrate(db, { migrationsFolder: process.argv[2]! });
  const t = seedTables(now);
  const grace = t.members.find((m) => m.email === MEMBERS[0]!.email)!;
  // Her days come from the TEST app itself, which holds them and sends them. Today starts at 5:30, so there is a morning to see early.
  const early = 145 * 60_000;
  const midnight = dayStart(today, ORG.timeZone);
  const blocks = [
    ...t.blocks.filter((b) => b.memberId === grace.id && b.start < midnight),
    ...seedDay(MEMBERS[0]!, 0, today, now + early, "").map((b) => ({ ...b, start: b.start - early, end: b.end - early })),
  ].map((b) => ({ start: b.start, end: b.end, kind: b.kind, app: b.app, title: b.title, site: b.siteDomain }));
  t.blocks = t.blocks.filter((b) => b.memberId !== grace.id);
  t.dailyRollups = t.dailyRollups.filter((r) => r.memberId !== grace.id);
  t.devices = t.devices.filter((d) => d.memberId !== grace.id);
  // Last week and this one are still hers to send.
  const lastWeek = addDays(mondayOf(today), -7);
  const open = new Set(t.timesheets.filter((s) => s.memberId === grace.id && s.weekStart >= lastWeek).map((s) => s.id));
  t.timesheets = t.timesheets.filter((s) => !open.has(s.id));
  t.timesheetLines = t.timesheetLines.filter((l) => !open.has(l.timesheetId));
  await replaceAll(db, t);
  await createOrg({ name: "Calder & Moss Advisers", shortName: "Calder & Moss", domains: ["caldermoss.example"], timeZone: ORG.timeZone, ownerName: "Nia Calder", ownerEmail: "nia.calder@caldermoss.example" }, db, { apply: true });
  writeFileSync(process.argv[3]!, JSON.stringify({ orgId: grace.orgId, memberId: grace.id, blocks }));
} finally {
  await pool.end();
}
console.log("The invented firms are ready.");
