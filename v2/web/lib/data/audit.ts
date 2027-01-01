import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db } from "../db/client";
import * as s from "../db/schema";
import { loadOrg } from "../db/store";
import type { Tables } from "../domain/model";
import { dayEnd, dayStart, localDate } from "../domain/time";
import { clock, shortDate } from "../format";
import { leaveMembers, requireAdmin, requirePower, type Access, type Session } from "./access";
import { asWriter, audit } from "./catalog";

/**
 * The audit log screen (FR-11): who did what, to what, and when, newest first. A team-scoped admin sees the rows about
 * people in their teams and about the firm itself; drizzle/0020_audit_scope.sql checks the same in the database.
 */

export const AUDIT_ACTIONS: Record<string, string> = {
  "org.created": "Firm set up",
  "org.renamed": "Firm renamed",
  "org.set_up": "Setup marked as finished",
  "org.seeded": "Sample data loaded",
  "org.policy_changed": "Policy changed",
  "org.ai_changed": "AI for Chat changed",
  "org.chat_cap_changed": "Chat’s monthly limit changed",
  "org.odoo_changed": "Odoo connection changed",
  "org.odoo_key_rotated": "Odoo key secret rotated",
  "org.pruned": "Old data deleted",
  "org.totals_rebuilt": "Daily totals rebuilt",
  "org.leave_synced": "Leave brought in from Odoo",
  "org.photos_loaded": "Photos added",
  "support.opened": "Opened the firm",
  "support.changes_on": "Turned on making changes",
  "support.left": "Left the firm",
  "member.added": "Person added",
  "member.role_changed": "Role changed",
  "member.access_changed": "Access changed",
  "member.teams_changed": "Teams changed",
  "member.manager_changed": "Manager changed",
  "member.approver_changed": "Approver changed",
  "member.deactivated": "Person deactivated",
  "member.reactivated": "Person reactivated",
  "team.created": "Team created",
  "team.renamed": "Team renamed",
  "team.removed": "Team removed",
  "table.exported": "Exported",
  "client.created": "Client added",
  "client.updated": "Client changed",
  "client.archived": "Client archived",
  "client.removed": "Client removed",
  "client.restored": "Client restored",
  "client.assigned": "Client assigned",
  "client.unassigned": "Client unassigned",
  "project.created": "Project added",
  "project.updated": "Project changed",
  "project.archived": "Project archived",
  "project.restored": "Project restored",
  "project.requested": "Project requested",
  "project.request_assign": "Project request approved",
  "project.request_forward": "Project request sent to admin",
  "project.request_decline": "Project request declined",
  "assignment.created": "Added to a project",
  "assignment.updated": "Project dates changed",
  "assignment.removed": "Removed from a project",
  "leave.recorded": "Leave recorded",
  "leave.updated": "Leave changed",
  "leave.removed": "Leave removed",
  "timesheet.saved": "Timesheet saved",
  "timesheet.submitted": "Timesheet sent",
  "timesheet.resubmitted": "Timesheet sent again",
  "timesheet.approved": "Timesheet approved",
  "timesheet.change_requested": "Timesheet change requested",
  "timesheet.rejected": "Timesheet sent back",
  "timesheet.reopened": "Timesheet reopened",
  "timesheet.sent_to_odoo": "Timesheet sent to Odoo",
  "report.asked": "Asked Daylens",
  "claude.connected": "Claude connected",
  "claude.read": "Asked through Claude",
  "claude.disconnected": "Claude disconnected",
  "client_list.sent": "Client list sent by Claude",
  "client_list.approved": "Client list added",
  "client_list.discarded": "Client list discarded",
};

/** The most rows the screen lists; the export carries every row that matches. */
export const AUDIT_SHOWN = 500;

export type AuditArgs = { from: string; to: string; person?: string; action?: string };
export type AuditRecord = { id: string; actorId: string | null; action: string; target: string; detail: string | null; at: number };
export type AuditSheet = { id: string; memberId: string; weekStart: string };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const OUTSIDE = "someone outside your teams";

type Subject = { member?: string; leave?: boolean; team?: string; sheet?: string; ask?: boolean };

/** Who or what a row is about, read from its target. Anything else is about the firm, its clients or its projects. */
function subject(target: string): Subject {
  if (new RegExp(`^ask:${UUID}$`).test(target)) return { ask: true };
  let m = new RegExp(`^member:(${UUID})(/leave:${UUID})?$`).exec(target);
  if (m) return { member: m[1], leave: !!m[2] };
  m = new RegExp(`^timesheet:(${UUID})$`).exec(target);
  if (m) return { sheet: m[1] };
  m = new RegExp(`^project:${UUID}/member:(${UUID})$`).exec(target);
  if (m) return { member: m[1] };
  m = new RegExp(`^project:${UUID}/team:(${UUID})$`).exec(target);
  if (m) return { team: m[1] };
  return {};
}

export function auditView(t: Tables, session: Session | null, args: AuditArgs, records: AuditRecord[], sheets: AuditSheet[], shown = AUDIT_SHOWN, tasks = new Map<string, string>()) {
  const access = requireAdmin(t, session);
  const tz = access.org.policy.timeZone;
  const inScope = scopeOf(t, access);
  const away = new Set(leaveMembers(t, access, undefined, true).map((m) => m.id));
  const sheetOf = new Map(sheets.map((x) => [x.id, x]));
  const people = t.members.filter((m) => m.orgId === access.org.id && inScope(m.id)).sort((a, b) => a.name.localeCompare(b.name));
  const known = !args.person || people.some((m) => m.id === args.person);

  const about = (r: AuditRecord) => {
    const sub = subject(r.target);
    const member = sub.member ?? (sub.sheet ? sheetOf.get(sub.sheet)?.memberId : undefined);
    const visible = sub.ask ? access.member.role === "owner" || r.actorId === access.member.id : sub.leave ? away.has(sub.member!) : access.teamIds === null
      || (sub.member ? inScope(sub.member) : sub.sheet ? !!member && inScope(member) : sub.team ? access.teamIds.includes(sub.team) : true);
    return { member, visible };
  };

  const name = (id: string) =>
    t.members.find((m) => m.id === id && inScope(m.id))?.name
    ?? t.teams.find((x) => x.id === id)?.name
    ?? t.clients.find((x) => x.id === id)?.name
    ?? projectName(t, id)
    ?? tasks.get(id);
  const person = (id: string | null | undefined) => (!id ? "Daylens" : t.support?.some((m) => m.id === id) ? "Daylens support" : (t.members.find((m) => m.id === id && (inScope(m.id) || away.has(m.id) || m.id === access.member.id))?.name ?? "Someone outside your teams"));

  const target = (r: AuditRecord) => {
    const [head, tail] = r.target.split("/");
    const [kind, id = ""] = (head ?? "").split(":");
    if (kind === "member") return tail ? `${person(id)}’s leave` : person(id);
    if (kind === "timesheet") {
      const sheet = sheetOf.get(id);
      return sheet ? `${person(sheet.memberId)}’s timesheet, week of ${shortDate(sheet.weekStart)}` : "A timesheet no longer kept";
    }
    if (kind === "project") {
      const project = projectName(t, id) ?? "A project";
      const [what, who = ""] = (tail ?? "").split(":");
      if (what === "member") return `${person(who)} on ${project}`;
      if (what === "team") return `${t.teams.find((x) => x.id === who)?.name ?? "A team"} team on ${project}`;
      return project;
    }
    if (kind === "client") return t.clients.find((x) => x.id === id)?.name ?? "A client";
    if (kind === "team") return t.teams.find((x) => x.id === id)?.name ?? "A team";
    if (kind === "org") return access.org.name;
    if (kind === "ask") return "Reports";
    return r.target;
  };

  const matching = records
    .map((r) => ({ r, ...about(r) }))
    .filter(({ r, member, visible }) => visible && known && (!args.action || r.action === args.action) && (!args.person || r.actorId === args.person || member === args.person))
    .sort((a, b) => b.r.at - a.r.at || b.r.id.localeCompare(a.r.id));

  return {
    total: matching.length,
    rows: matching.slice(0, shown).map(({ r }) => ({
      id: r.id,
      at: r.at,
      when: `${shortDate(localDate(r.at, tz))}, ${clock(r.at, tz)}`,
      date: localDate(r.at, tz),
      who: person(r.actorId),
      what: AUDIT_ACTIONS[r.action] ?? r.action,
      target: target(r),
      detail: (r.detail ?? "").replace(new RegExp(UUID, "g"), (id) => name(id) ?? OUTSIDE),
    })),
    people: people.map((m) => ({ id: m.id, name: m.name })),
    actions: Object.entries(AUDIT_ACTIONS).map(([value, label]) => ({ value, label })),
  };
}

export type AuditView = ReturnType<typeof auditView>;

function projectName(t: Tables, id: string) {
  const p = t.projects.find((x) => x.id === id);
  return p ? `${p.code} ${p.name}` : undefined;
}

/** Whether the admin may see this person: everyone in the org, or the members of their teams, active or not. */
function scopeOf(t: Tables, access: Access) {
  const ids = new Set(
    t.members.filter((m) => m.orgId === access.org.id && (access.teamIds === null || t.teamMembers.some((r) => r.memberId === m.id && access.teamIds!.includes(r.teamId)))).map((m) => m.id),
  );
  return (id: string) => ids.has(id);
}

export function getAudit(session: Session, args: AuditArgs, shown = AUDIT_SHOWN, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const { org, member } = requireAdmin(t, session);
    const tz = org.policy.timeZone;
    // A visit whose hour ran out after the browser was closed is written down here, at the time it ended.
    if (!t.support?.includes(member)) await tx.execute(sql`select app_end_visits()`);
    const records = (await tx
      .select({ id: s.auditLog.id, actorId: s.auditLog.actorId, action: s.auditLog.action, target: s.auditLog.target, detail: s.auditLog.detail, at: s.auditLog.at })
      .from(s.auditLog)
      .where(and(
        eq(s.auditLog.orgId, org.id),
        gte(s.auditLog.at, new Date(dayStart(args.from, tz))),
        lt(s.auditLog.at, new Date(dayEnd(args.to, tz))),
        args.action ? eq(s.auditLog.action, args.action) : undefined,
      ))
      .orderBy(desc(s.auditLog.at), desc(s.auditLog.id))).map((r) => ({ ...r, at: r.at.getTime() }));
    const ids = [...new Set(records.map((r) => subject(r.target).sheet).filter((x): x is string => !!x))];
    const sheets = ids.length
      ? await tx.select({ id: s.timesheets.id, memberId: s.timesheets.memberId, weekStart: s.timesheets.weekStart }).from(s.timesheets).where(and(eq(s.timesheets.orgId, org.id), inArray(s.timesheets.id, ids)))
      : [];
    const taskPattern = new RegExp(`task (${UUID})`, "g");
    const taskIds = [...new Set(records.flatMap((r) => Array.from((r.detail ?? "").matchAll(taskPattern), (match) => match[1]!)))];
    const tasks = taskIds.length ? await tx.select({ id: s.projectTasks.id, name: s.projectTasks.name }).from(s.projectTasks)
      .where(and(eq(s.projectTasks.orgId, org.id), sql`${s.projectTasks.id} = any(${sql.param(taskIds)}::uuid[])`)) : [];
    return auditView(t, session, args, records, sheets, shown, new Map(tasks.map(({ id, name }) => [id, name])));
  });
}

/** Every download goes in the audit log, about the person who took it. Refuses anyone who may not export. */
export function logExport(session: Session, what: string, db: Db = appDb()) {
  return asWriter(session, db, async (tx, _t, access) => {
    requirePower(access, "export");
    await audit(tx, access, "table.exported", `member:${access.member.id}`, what);
  });
}
