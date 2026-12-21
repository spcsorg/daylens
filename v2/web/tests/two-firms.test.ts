import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  approveTimesheets, assign, createProject, getAttendance, getAudit, getCatalog, getDirectory, getOverview, getPeople, getPerson, getSettings,
  getTimesheetReview, getTimesheets, recordLeave, rejectTimesheet, removeLeave, reopenTimesheet, setClientArchived, setMemberActive,
  setProjectArchived, unassign, updateAssignment, updateClient, updateLeave, updateMember, updateProject,
} from "@/lib/data";
import { getClientSummary } from "@/lib/data/client-summary";
import { getDigest } from "@/lib/data/digest";
import { editDirectory } from "@/lib/data/directory";
import { saveMyWeek } from "@/lib/data/my-week";
import { getReportPage, getReports } from "@/lib/data/reports";
import { getPersonSummary } from "@/lib/data/summaries";
import { NOW, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const other = {
  org: randomUUID(), owner: randomUUID(), staff: randomUUID(), approver: randomUUID(), team: randomUUID(), client: randomUUID(), project: randomUUID(),
  assignment: randomUUID(), sheet: randomUUID(), approved: randomUUID(), leave: randomUUID(), device: randomUUID(),
};
const week = "2026-11-16";
const range = { from: week, to: "2026-11-22" };
const TABLES = ["orgs", "members", "teams", "team_members", "clients", "client_assignments", "projects", "assignments", "blocks", "daily_rollups", "timesheets", "leave", "audit_log", "devices"];

async function otherFirm() {
  const out: Record<string, unknown> = {};
  for (const table of TABLES) {
    const key = table === "orgs" ? "id" : "org_id";
    out[table] = (await env.pool.query(`select * from ${table} t where ${key} = $1 order by t::text`, [other.org])).rows;
  }
  out.lines = (await env.pool.query("select l.* from timesheet_lines l join timesheets t on t.id = l.timesheet_id where t.org_id = $1 order by l::text", [other.org])).rows;
  return JSON.stringify(out);
}

beforeAll(async () => {
  env = await seededDatabase();
  const q = (text: string, values: unknown[]) => env.pool.query(text, values);
  const own = env.tables.orgs[0]!.id;
  await q("insert into orgs (id, name, short_name, domains, policy, retention) select $1, 'Zebra Partners', 'Zebra', '{zebra.example}', policy, retention from orgs where id = $2", [other.org, own]);
  await q(`insert into members (id, org_id, email, name, title, role, status) values
    ($1, $4, 'owner@zebra.example', 'Zebra Owner', '', 'owner', 'active'),
    ($2, $4, 'staff@zebra.example', 'Zebra Staff', '', 'employee', 'active'),
    ($3, $4, 'approver@zebra.example', 'Zebra Approver', '', 'approver', 'active')`, [other.owner, other.staff, other.approver, other.org]);
  await q("insert into teams (id, org_id, name) values ($1, $2, 'Zebra team')", [other.team, other.org]);
  await q("insert into team_members (org_id, team_id, member_id, is_admin_scope) values ($1, $2, $3, false)", [other.org, other.team, other.staff]);
  await q("insert into clients (id, org_id, name, code, aliases, domains, billable) values ($1, $2, 'Zebra client', 'ZEB', '{}', '{}', true)", [other.client, other.org]);
  await q("insert into projects (id, org_id, client_id, name, code, billable, keywords) values ($1, $2, $3, 'Zebra project', 'ZEB-1', true, '{}')", [other.project, other.org, other.client]);
  await q("insert into assignments (id, org_id, member_id, project_id) values ($1, $2, $3, $4)", [other.assignment, other.org, other.staff, other.project]);
  await q("insert into devices (id, org_id, member_id, platform, app_version, last_seen_at) values ($1, $2, $3, 'windows', '2.0', $4)", [other.device, other.org, other.staff, new Date(NOW)]);
  await q(`insert into blocks (id, org_id, member_id, device_id, revision, start, "end", kind, label, summary, project_id, client_id)
    values ('zebra-1', $1, $2, $3, 1, '2026-11-17T08:00:00Z', '2026-11-17T10:00:00Z', 'work', 'Zebra label', 'Zebra summary', $4, $5)`, [other.org, other.staff, other.device, other.project, other.client]);
  await q("insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds) values ($1, $2, '2026-11-17', $3, 7200, 7200, 7200, 0)", [other.org, other.staff, other.project]);
  await q("insert into timesheets (id, org_id, member_id, week_start, status, submitted_at) values ($1, $3, $4, $5, 'submitted', now()), ($2, $3, $4, '2026-11-09', 'submitted', now())", [other.sheet, other.approved, other.org, other.staff, week]);
  await q("insert into timesheet_lines (timesheet_id, date, project_id, hours, description) values ($1, '2026-11-17', $3, 2, 'Zebra note'), ($2, '2026-11-10', $3, 2, 'Zebra note')", [other.sheet, other.approved, other.project]);
  await q("update timesheets set status = 'approved', approved_by = $2, approved_at = now() where id = $1", [other.approved, other.owner]);
  await q("insert into leave (id, org_id, member_id, type, starts_on, ends_on) values ($1, $2, $3, 'Annual leave', '2026-11-18', '2026-11-18')", [other.leave, other.org, other.staff]);
  await q("insert into audit_log (org_id, actor_id, action, target, detail) values ($1, $2, 'member.added', $3, 'Zebra detail')", [other.org, other.owner, `member:${other.staff}`]);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("gives an owner and a team admin nothing of another firm and changes nothing in it, whatever ID they send", async () => {
  const { db, tables } = env;
  const member = (role: string, scope?: string) => tables.members.find((m) => m.role === role && m.status === "active" && (!scope || m.adminScope === scope))!;
  const employee = tables.members.find((m) => m.name === "Grace Mukamana")!;
  const mine = { project: tables.projects[0]!, client: tables.clients[0]!, team: tables.teams[0]! };
  const before = await otherFirm();
  const leave = { type: "Annual leave", startsOn: "2026-11-19", endsOn: "2026-11-19" };
  const seen = { id: other.sheet, version: 1 };

  for (const actor of [member("owner"), member("admin", "teams")]) {
    const s = { memberId: actor.id };
    const reads = (o: typeof other): [string, () => Promise<unknown>][] => [
      ["person", () => getPerson(s, { ...range, memberId: o.staff }, NOW, db)],
      ["person summary", () => getPersonSummary(s, { memberId: o.staff, kind: "week", date: week }, NOW, db)],
      ["people by team", () => getPeople(s, { ...range, teamId: o.team }, NOW, db)],
      ["people by client", () => getPeople(s, { ...range, clientId: o.client }, NOW, db)],
      ["overview by team", () => getOverview(s, { ...range, teamId: o.team }, NOW, db)],
      ["overview by project", () => getOverview(s, { ...range, clientId: o.client, projectId: o.project }, NOW, db)],
      ["attendance", () => getAttendance(s, { ...range, teamId: o.team }, NOW, db)],
      ["timesheets", () => getTimesheets(s, { weekStart: week, teamId: o.team }, db)],
      ["timesheet", () => getTimesheetReview(s, o.sheet, db)],
      ["client summary", () => getClientSummary(s, { clientId: o.client, ...range }, db)],
      ["digest", () => getDigest(s, { weekStart: week, teamId: o.team }, NOW, db)],
      ["reports by team", () => getReports(s, { weekStart: week, teamId: o.team }, db)],
      ["reports by client", () => getReports(s, { weekStart: week, clientId: o.client }, db)],
      ["report page by team", () => getReportPage(s, { date: week, teamId: o.team }, db, NOW)],
      ["report page by client", () => getReportPage(s, { date: week, clientId: o.client }, db, NOW)],
      ["audit", () => getAudit(s, { from: "2026-11-01", to: "2026-12-31", person: o.staff }, Infinity, db)],
      ["audit, everyone", () => getAudit(s, { from: "2020-01-01", to: "2030-12-31" }, Infinity, db)],
      ["catalog", () => getCatalog(s, range, db)],
      ["directory", () => getDirectory(s, db)],
      ["settings", () => getSettings(s, db)],
    ];
    // An ID that exists nowhere is the baseline, so a leak of the other firm's totals alone shows as a difference.
    const ghost = Object.fromEntries(Object.keys(other).map((k) => [k, randomUUID()])) as typeof other;
    const unknown = reads(ghost);
    for (const [i, [what, read]] of reads(other).entries()) {
      const result = JSON.stringify(await read().catch((e: Error) => ({ refused: e.constructor.name })));
      expect(result, `${actor.role} ${what}`).not.toMatch(/zebra/i);
      expect(result, `${actor.role} ${what}`).not.toContain(other.staff);
      expect(result, `${actor.role} ${what}`).toBe(JSON.stringify(await unknown[i]![1]().catch((e: Error) => ({ refused: e.constructor.name }))));
    }

    const writes: [string, () => Promise<unknown>][] = [
      ["approve", () => approveTimesheets(s, [seen], db)],
      ["send back", () => rejectTimesheet(s, seen, "Not ours", db)],
      ["reopen", () => reopenTimesheet(s, { id: other.approved, version: 2 }, "Not ours", db)],
      ["record leave", () => recordLeave(s, { memberId: other.staff, ...leave }, db)],
      ["update leave", () => updateLeave(s, other.leave, leave, db)],
      ["remove leave", () => removeLeave(s, other.leave, db)],
      ["update client", () => updateClient(s, other.client, { name: "Taken" }, db)],
      ["archive client", () => setClientArchived(s, other.client, true, db)],
      ["project for their client", () => createProject(s, { clientId: other.client, name: "Taken", code: "TAKEN", billable: true, keywords: [] }, db)],
      ["update project", () => updateProject(s, other.project, { name: "Taken" }, db)],
      ["move our project to their client", () => updateProject(s, mine.project.id, { clientId: other.client }, db)],
      ["archive project", () => setProjectArchived(s, other.project, true, db)],
      ["assign their project", () => assign(s, { projectId: other.project, memberId: employee.id }, db)],
      ["assign their person", () => assign(s, { projectId: mine.project.id, memberId: other.staff }, db)],
      ["assign their team", () => assign(s, { projectId: mine.project.id, teamId: other.team }, db)],
      ["update assignment", () => updateAssignment(s, other.assignment, { endsAt: "2026-11-20" }, db)],
      ["unassign", () => unassign(s, other.assignment, db)],
    ];
    // A team admin is refused these for their role before any ID is read, so only the owner's calls test the firm boundary.
    const firmWide: typeof writes = [
      ["change role", () => updateMember(s, other.staff, { role: "owner", adminScope: null, teamIds: [], adminTeamIds: [] }, db)],
      ["join their team", () => updateMember(s, employee.id, { role: "employee", adminScope: null, teamIds: [other.team], adminTeamIds: [] }, db)],
      ["admin of their team", () => updateMember(s, employee.id, { role: "admin", adminScope: "teams", teamIds: [], adminTeamIds: [other.team] }, db)],
      ["deactivate", () => setMemberActive(s, other.staff, false, db)],
      ["directory team", () => editDirectory(s, { kind: "team", memberId: other.staff, teamId: mine.team.id }, db)],
      ["directory their team", () => editDirectory(s, { kind: "team", memberId: employee.id, teamId: other.team }, db)],
      ["directory approver", () => editDirectory(s, { kind: "approver", memberId: employee.id, approverId: other.approver }, db)],
      ["directory approver of theirs", () => editDirectory(s, { kind: "approver", memberId: other.staff, approverId: null }, db)],
      ["directory client", () => editDirectory(s, { kind: "client", memberId: employee.id, clientId: other.client, assigned: true }, db)],
      ["directory client of theirs", () => editDirectory(s, { kind: "client", memberId: other.staff, clientId: mine.client.id, assigned: true }, db)],
    ];
    for (const [what, write] of actor.role === "owner" ? [...writes, ...firmWide] : writes) await expect(write(), `${actor.role} ${what}`).rejects.toThrow();
  }

  await expect(saveMyWeek({ memberId: employee.id }, { weekStart: "2026-12-07", version: 0, submit: false, lines: [{ date: "2026-12-07", projectId: other.project, hours: 1, description: "" }] }, db)).rejects.toThrow();
  expect(await otherFirm()).toBe(before);
  const { rows: [crossed] } = await env.pool.query(`select
    (select count(*) from assignments a join projects p on p.id = a.project_id where a.org_id <> p.org_id)
    + (select count(*) from assignments a join members m on m.id = a.member_id where a.org_id <> m.org_id)
    + (select count(*) from projects p join clients c on c.id = p.client_id where p.org_id <> c.org_id)
    + (select count(*) from team_members r join teams t on t.id = r.team_id where r.org_id <> t.org_id)
    + (select count(*) from client_assignments r join clients c on c.id = r.client_id where r.org_id <> c.org_id)
    + (select count(*) from timesheet_lines l join timesheets t on t.id = l.timesheet_id join projects p on p.id = l.project_id where t.org_id <> p.org_id)
    + (select count(*) from members m join members a on a.id = m.approver_id where a.org_id <> m.org_id) as n`);
  expect(Number(crossed.n)).toBe(0);
});
