import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { seedTables } from "../lib/data/seed";
import { connect } from "../lib/db/client";
import { replaceAll } from "../lib/db/store";
import { localDate } from "../lib/domain/time";

const url = new URL(process.env.DATABASE_URL!);
assert(process.env.NODE_ENV !== "production" && process.env.DAYLENS_DEV_SIGN_IN === "1");
assert(["127.0.0.1", "localhost"].includes(url.hostname) && !url.search && url.pathname === "/daylens_bench");
const t = seedTables(Date.now(), 13);
const { id: orgId, policy } = t.orgs[0]!;
t.members = t.members.filter((m, i) => i < 29 || m.role === "owner");
const ids = new Set(t.members.map(m => m.id));
const retained = (r: { memberId: string }) => ids.has(r.memberId);
t.teamMembers = t.teamMembers.filter(retained);
t.devices = t.devices.filter(retained);
t.clientAssignments = t.clientAssignments.filter(retained);
t.blocks = t.blocks.filter(retained);
t.dailyRollups = t.dailyRollups.filter(retained);
t.timesheets = t.timesheets.filter(retained);
const sheets = new Map(t.timesheets.map(s => [s.id, s.memberId]));
t.timesheetLines = t.timesheetLines.filter(l => sheets.has(l.timesheetId));

const lead = t.members.find(m => m.role === "admin")!;
const team = { orgId, id: randomUUID(), leadId: lead.id, departmentId: t.teams[0]!.id, name: "Ledger" };
t.teams.push(team);
t.accessGrants.push({ orgId, memberId: lead.id, teamId: t.teams[2]!.id, level: "statistics" });
t.teamMembers.push(...t.teamMembers.filter(r => r.teamId === team.departmentId).slice(0, 4).map(r => ({ ...r, teamId: team.id })));

// Rotate one billable project per person and day, keeping the original times, totals and approved lines.
const billable = new Set(t.projects.filter(p => p.billable).map(p => p.id));
// Setup excludes the internal work account from its client count.
const external = t.clients.filter(c => c.billable || t.clientTeams.some(x => x.clientId === c.id));
const extra = Array.from({ length: 90 - external.length }, (_, i) => {
  const code = "F" + (i + 1);
  const clientId = randomUUID();
  const project = { orgId, clientId, id: randomUUID(), name: "Review " + code, code, keywords: [], billable: true };
  t.clients.push({ orgId, id: clientId, code, name: "Example " + code, aliases: [], domains: [], emailDomains: [], billable: true });
  t.projects.push(project);
  return project;
});
const changes = new Map<string, typeof extra[number]>();
const assigned = new Set<string>();
const seen = new Set<string>();
for (const r of t.dailyRollups) {
  const day = r.memberId + r.date;
  if (!r.projectId || !billable.has(r.projectId) || seen.has(day)) continue;
  seen.add(day);
  const p = extra[changes.size % extra.length]!;
  changes.set(day + r.projectId, p);
  r.projectId = p.id;
  const teamId = t.teamMembers.find(m => m.memberId === r.memberId)!.teamId;
  if (assigned.has(teamId + p.id)) continue;
  assigned.add(teamId + p.id);
  t.assignments.push({ orgId, id: randomUUID(), teamId, projectId: p.id });
  t.clientTeams.push({ orgId, teamId, clientId: p.clientId });
}
for (const b of t.blocks) {
  if (!b.projectId) continue;
  const p = changes.get(b.memberId + localDate(b.start, policy.timeZone) + b.projectId);
  if (p) Object.assign(b, { projectId: p.id, clientId: p.clientId, label: p.name, summary: p.name });
}
for (const l of t.timesheetLines) {
  const p = changes.get(sheets.get(l.timesheetId)! + l.date + l.projectId);
  if (p) Object.assign(l, { projectId: p.id, description: p.name });
}
const active = new Set(t.blocks.map(b => b.clientId));
assert.equal([...external.map(c => c.id), ...extra.map(p => p.clientId)].filter(id => active.has(id)).length, 90);
assert.equal(t.members.length, 30);
const { db, pool } = connect(url.href);
try {
  await replaceAll(db, t, async tx => {
    await tx.execute(sql`lock table orgs in exclusive mode`);
    assert.equal((await tx.execute(sql`select 1 from orgs limit 1`)).rows.length, 0, "Use an empty benchmark database");
    await tx.execute(sql`create extension if not exists pg_stat_statements`);
    await tx.execute(sql`select 1 from pg_stat_statements limit 1`);
  });
  await db.execute(sql`analyze`);
  console.log(Object.fromEntries(Object.entries(t).map(([key, rows]) => [key, rows.length])));
} finally {
  await pool.end();
}
