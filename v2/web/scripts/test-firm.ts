// The TEST build's own database: two invented firms, one a month old and one nobody has set up yet.
// Usage: test-firm.mjs <migrations folder> <where to write the record's days>, with DATABASE_URL on this computer.
import { writeFileSync } from "node:fs";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { createOrg } from "../lib/data/invite";
import { seedTables } from "../lib/data/seed";
import { connect } from "../lib/db/client";
import { replaceAll } from "../lib/db/store";
import { MEMBERS, ORG, PROJECTS, seedDay } from "../lib/domain/firm";
import { rollupsFor } from "../lib/domain/rollup";
import { addDays, datesBetween, dayStart, localDate, mondayOf } from "../lib/domain/time";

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
  // Last week as it stood on Friday evening, with its weeks sent and waiting, then this week up to now.
  const monday = mondayOf(today);
  const t = seedTables(dayStart(addDays(monday, -3), ORG.timeZone) + 18 * 3_600_000);
  const org = t.orgs[0]!;
  const project = new Map(PROJECTS.map((p) => [p.key, t.projects.find((x) => x.code === p.code)!]));
  // Days start two hours and a bit early, so a morning has something in it.
  const early = 145 * 60_000;
  for (const [i, m] of MEMBERS.entries()) {
    const memberId = t.members.find((x) => x.email === m.email)!.id;
    const device = t.devices.find((d) => d.memberId === memberId)!;
    device.lastSeenAt = m.activeNow ? now : now - 3 * 3_600_000;
    for (const date of datesBetween(monday, today)) {
      if (t.leave.some((l) => l.memberId === memberId && l.startsOn <= date && l.endsOn >= date)) continue;
      const day = seedDay(m, i, date, now + early, "").map((b, n) => {
        const on = b.projectKey ? project.get(b.projectKey)! : undefined;
        return {
          id: `${memberId}-${date}-${n}`, orgId: org.id, memberId, deviceId: device.id, revision: 1, start: b.start - early, end: b.end - early, kind: b.kind,
          label: b.label, summary: b.summary, app: b.app, title: b.title, siteDomain: b.siteDomain, projectId: on?.id, clientId: on?.clientId,
          confidence: b.confidence, attribution: b.attribution, evidence: b.evidence, deleted: false,
        };
      });
      t.blocks.push(...day);
      t.dailyRollups.push(...rollupsFor(day, t.projects, org, memberId, date));
    }
  }
  const grace = t.members.find((m) => m.email === MEMBERS[0]!.email)!;
  // Her days come from the TEST app itself, which holds them and sends them.
  const blocks = t.blocks.filter((b) => b.memberId === grace.id).map((b) => ({ start: b.start, end: b.end, kind: b.kind, app: b.app, title: b.title, site: b.siteDomain }));
  t.blocks = t.blocks.filter((b) => b.memberId !== grace.id);
  t.dailyRollups = t.dailyRollups.filter((r) => r.memberId !== grace.id);
  t.devices = t.devices.filter((d) => d.memberId !== grace.id);
  // Last week is still hers to send.
  const open = new Set(t.timesheets.filter((s) => s.memberId === grace.id && s.weekStart >= addDays(monday, -7)).map((s) => s.id));
  t.timesheets = t.timesheets.filter((s) => !open.has(s.id));
  t.timesheetLines = t.timesheetLines.filter((l) => !open.has(l.timesheetId));
  await replaceAll(db, t);
  await createOrg({ name: "Calder & Moss Advisers", shortName: "Calder & Moss", domains: ["caldermoss.example"], timeZone: ORG.timeZone, ownerName: "Nia Calder", ownerEmail: "nia.calder@caldermoss.example" }, db, { apply: true });
  writeFileSync(process.argv[3]!, JSON.stringify({ orgId: grace.orgId, memberId: grace.id, blocks }));
} finally {
  await pool.end();
}
console.log("The invented firms are ready.");
