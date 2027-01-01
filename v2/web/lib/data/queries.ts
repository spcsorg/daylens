import type { AccessLevel, Block, DailyRollup, Tables, TimesheetStatus } from "../domain/model";
import { withoutProject } from "../../../app/shared/weekTasks";
import { roleNameOf, roleOf, weeksGoTo } from "../domain/roles";
import { countOnce, rollupDay } from "../domain/rollup";
import { ACTIVE_DAY_SECONDS, addDays, dayEnd, dayStart, datesBetween, isoWeekday, localDate, mondayOf, timesheetDue } from "../domain/time";
import { timeline, totalsBy } from "../domain/timeline";
import { AccessError, dashboardAccess, leaveMembers, mayList, membersInScope, requireAdmin, requireAssignee, requireMemberInScope, requirePower, seesPeople, type Session } from "./access";
import type { ReviewAccess } from "./review";

/** The desktop checks in every 15 minutes, so the window outlasts one. */
export const ACTIVE_WINDOW_MS = 20 * 60_000;

export type Range = { from: string; to: string };

function checkRange({ from, to }: Range) {
  const date = /^\d{4}-\d{2}-\d{2}$/;
  if (!date.test(from) || !date.test(to) || from > to) throw new AccessError("That date range isn’t valid");
  if (datesBetween(from, to).length > 62) throw new AccessError("Pick a range of two months or less");
}

const sum = <T>(rows: T[], pick: (r: T) => number) => rows.reduce((a, r) => a + pick(r), 0);
const isWeek = ({ from, to }: Range) => mondayOf(from) === from && addDays(from, 6) === to;

function rollups(t: Tables, orgId: string, { from, to }: Range, members: Set<string>) {
  return t.dailyRollups.filter((r) => r.orgId === orgId && r.date >= from && r.date <= to && members.has(r.memberId));
}

function teamsByMember(t: Tables, orgId: string, teamIds: string[] | null = null) {
  const names = new Map(t.teams.filter((x) => x.orgId === orgId && (!teamIds || teamIds.includes(x.id))).map((x) => [x.id, x.name]));
  const out = new Map<string, string[]>();
  for (const l of t.teamMembers) if (names.has(l.teamId)) out.set(l.memberId, [...(out.get(l.memberId) ?? []), names.get(l.teamId)!]);
  return out;
}

function projectLabel(t: Tables, projectId: string) {
  const p = t.projects.find((x) => x.id === projectId);
  const c = p && t.clients.find((x) => x.id === p.clientId);
  return { name: p?.name ?? "", code: p?.code ?? "", clientId: p?.clientId ?? "", clientName: c?.name ?? "", internal: c?.billable === false, billable: p?.billable ?? false };
}

export type ProjectLabel = ReturnType<typeof projectLabel>;

/** The signed-in admin, their org, what they may do, and what the filter menus offer within their scope. */
export function me(t: Tables, session: Session | null) {
  const access = dashboardAccess(t, session);
  const { org, member, teamIds, totalTeamIds, can } = access;
  const people = seesPeople(access);
  const teams = t.teams.filter((x) => x.orgId === org.id && (!teamIds || teamIds.includes(x.id)));
  return {
    support: !!member.support,
    roster: member.hr || member.role === "owner",
    member: { name: member.name, title: member.title, role: member.role, scope: teamIds ? teams.map((x) => x.name) : null },
    can,
    /** An owner who hasn't opened setup yet goes there first. */
    settingUp: member.role === "owner" && !member.support && org.setup?.done.length === 0,
    /** Whether they see anyone's days, and whether some team or the firm shows them only its totals. */
    sees: { people, totals: teamIds !== null && (totalTeamIds === null || totalTeamIds.length > teamIds.length) },
    leads: t.teams.some((x) => x.leadId === member.id && (!teamIds || teamIds.includes(x.id))),
    org: { name: org.name, shortName: org.shortName, timeZone: org.policy.timeZone, coreStart: org.policy.coreStart, coreEnd: org.policy.coreEnd, workingDays: org.policy.workingDays },
    teams: teams.map((x) => ({ id: x.id, name: x.name })),
    clients: t.clients.filter((c) => people && c.orgId === org.id && !c.archivedAt).map((c) => ({ id: c.id, name: c.name, code: c.code, billable: c.billable })),
    projects: t.projects
      .filter((p) => people && p.orgId === org.id && !p.archivedAt && !t.clients.find((c) => c.id === p.clientId)?.archivedAt)
      .map((p) => ({ id: p.id, name: p.name, clientId: p.clientId })),
  };
}

export type Me = ReturnType<typeof me>;

/** Direct client assignments are independent of project work and team membership. */
export function directory(t: Tables, session: Session) {
  const access = requireAdmin(t, session);
  const { org, teamIds, can } = access;
  const members = membersInScope(t, access).sort((a, b) => a.name.localeCompare(b.name));
  const canManage = teamIds === null && can.add;
  const approvers = members.filter((m) => m.role === "approver").map(({ id, name }) => ({ id, name }));
  const ownTeams = t.teams.filter((x) => x.orgId === org.id && (!teamIds || teamIds.includes(x.id))).sort((a, b) => a.name.localeCompare(b.name));
  // A lead's team sits inside a department, so moving someone picks among departments only.
  const teams = ownTeams.filter((x) => !x.leadId).map(({ id, name }) => ({ id, name }));
  const joined = new Map(members.map((m) => [m.id, new Set<string>()]));
  for (const r of t.teamMembers) if (r.orgId === org.id) joined.get(r.memberId)?.add(r.teamId);
  const assigned = new Map(members.map((m) => [m.id, new Set<string>()]));
  for (const a of t.clientAssignments) if (a.orgId === org.id) assigned.get(a.memberId)?.add(a.clientId);
  const visible = new Set([...assigned.values()].flatMap((ids) => [...ids]));
  const clients = t.clients
    .filter((c) => c.orgId === org.id && !c.archivedAt && (!teamIds || visible.has(c.id)))
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  // Client tones come from the whole firm's list, so a client looks the same on every screen and to every admin.
  const firmClients = t.clients.filter((c) => c.orgId === org.id && !c.archivedAt).map(({ id, code, billable }) => ({ id, code, billable }));
  const owner = t.members.find((m) => m.orgId === org.id && m.role === "owner" && m.status === "active");
  const people = members.map((m) => {
    const inTeams = ownTeams.filter((x) => joined.get(m.id)?.has(x.id));
    const approver = approvers.find((a) => a.id === m.approverId);
    const role = roleOf(t, m);
    const department = teams.find((x) => joined.get(m.id)?.has(x.id));
    // Someone who sees only some teams may not see who approves a week, so nobody is named instead of the wrong person.
    const usual = role === "staff" || role === "approver" ? weeksGoTo(t, m, department?.id, owner) : owner;
    const weeksTo = role === "owner" ? "Nobody" : approver?.name ?? (m.approverId && teamIds ? null : usual?.name ?? null);
    return {
      id: m.id,
      name: m.name,
      email: m.email,
      role,
      roleName: roleNameOf(t, m),
      /** Whoever gets their week: the approver they name, the person they report to, whoever leads their team, or an owner. */
      weeksTo,
      /** The same with no approver named. */
      usually: role === "owner" ? null : usual?.name ?? null,
      editable: canManage && (m.role === "employee" || m.role === "approver"),
      teams: inTeams.map((x) => x.name),
      teamIds: inTeams.filter((x) => !x.leadId).map((x) => x.id),
      ...(m.managerId && joined.has(m.managerId) && { managerId: m.managerId }),
      approver: approver?.name ?? null,
      approverId: approver?.id ?? null,
      clients: clients.filter((c) => assigned.get(m.id)?.has(c.id)),
    };
  });
  return { orgName: org.name, people, clients, firmClients, canManage, givesRoles: access.member.role === "owner", teams, approvers };
}

export type OverviewArgs = Range & { teamId?: string; clientId?: string; projectId?: string; billable?: boolean };

export function overview(t: Tables, session: Session | null, args: OverviewArgs, now: number) {
  checkRange(args);
  const access = requireAdmin(t, session);
  const { org } = access;
  const everyone = membersInScope(t, access, args.teamId, true);
  const people = everyone.filter((m) => m.status === "active");
  const ids = new Set(everyone.map((m) => m.id));
  const projects = new Map(t.projects.filter((p) => p.orgId === org.id).map((p) => [p.id, p]));
  const clients = new Map(t.clients.filter((c) => c.orgId === org.id).map((c) => [c.id, c]));
  const filtered = args.clientId !== undefined || args.projectId !== undefined || args.billable !== undefined;
  const keep = (r: DailyRollup) => {
    if (!filtered) return true;
    const p = r.projectId ? projects.get(r.projectId) : undefined;
    const client = clients.get(p?.clientId ?? r.clientId ?? "");
    if (!client) return false;
    if (args.projectId && p?.id !== args.projectId) return false;
    if (args.clientId && client.id !== args.clientId) return false;
    return args.billable === undefined || (p ?? client).billable === args.billable;
  };
  const scopedRows = rollups(t, org.id, args, ids);
  const rows = scopedRows.filter(keep);
  const withProject = rows.filter((r) => r.projectId);

  const byClient = new Map<string, number>();
  for (const r of rows) {
    const id = r.projectId ? projects.get(r.projectId)?.clientId : r.clientId;
    if (id) byClient.set(id, (byClient.get(id) ?? 0) + r.seconds);
  }

  const activeIds = new Set(t.devices.filter((d) => d.orgId === org.id && d.lastSeenAt >= now - ACTIVE_WINDOW_MS && ids.has(d.memberId)).map((d) => d.memberId));
  const today = localDate(now, org.policy.timeZone);
  const active = people
    .filter((m) => activeIds.has(m.id))
    .flatMap((m) => {
      const work = t.blocks.filter((b) => b.memberId === m.id && b.kind === "work" && !b.deleted && b.start <= now);
      const latest = work.at(-1);
      // A computer left on still checks in, so only recent work counts as working.
      if (!latest || Math.max(...work.map((b) => b.end)) < now - ACTIVE_WINDOW_MS) return [];
      return [{
        memberId: m.id,
        name: m.name,
        project: latest.projectId ? projectLabel(t, latest.projectId) : null,
        since: latest.start,
        seconds: sum(rollupDay(work, today, org.policy, () => false), (r) => r.seconds),
      }];
    })
    .sort((a, b) => b.since - a.since);

  const recorded = new Set(scopedRows.filter((r) => r.seconds > 0).map((r) => r.memberId));
  const tracked = everyone.filter((m) => recorded.has(m.id));

  return {
    people: people.length,
    /** People who recorded time in the period, those who have left since included. */
    tracked: tracked.length,
    /** People with time in the period and filters, as opposed to everyone in scope. */
    logged: new Set(rows.filter((r) => r.seconds > 0).map((r) => r.memberId)).size,
    totalSeconds: sum(rows, (r) => r.seconds),
    withProjectSeconds: sum(withProject, (r) => r.seconds),
    billableSeconds: sum(rows, (r) => r.billableSeconds),
    unattributedSeconds: sum(rows.filter((r) => !r.projectId), (r) => r.seconds),
    byClient: [...byClient]
      .filter(([, s]) => s > 0)
      .map(([id, seconds]) => ({ id, name: clients.get(id)?.name ?? "", billable: clients.get(id)?.billable ?? false, seconds }))
      .sort((a, b) => b.seconds - a.seconds),
    active: active.slice(0, 9),
    activeCount: active.length,
  };
}

export type Overview = ReturnType<typeof overview>;
export type PeopleArgs = Range & { teamId?: string; clientId?: string };

export function people(t: Tables, session: Session | null, args: PeopleArgs) {
  checkRange(args);
  const access = requireAdmin(t, session);
  const { org } = access;
  const members = membersInScope(t, access, args.teamId);
  const rows = rollups(t, org.id, args, new Set(members.map((m) => m.id)));
  const clientOf = new Map(t.projects.map((p) => [p.id, p.clientId]));
  const teams = teamsByMember(t, org.id);
  const sheets = isWeek(args) ? new Map(t.timesheets.filter((s) => s.orgId === org.id && s.weekStart === args.from).map((s) => [s.memberId, s.status])) : null;
  return members
    .filter((m) => !args.clientId || rows.some((r) => r.memberId === m.id && (r.projectId ? clientOf.get(r.projectId) : r.clientId) === args.clientId && r.seconds > 0))
    .map((m) => {
      const own = rows.filter((r) => r.memberId === m.id);
      const seconds = sum(own, (r) => r.seconds);
      const withProject = sum(own.filter((r) => r.projectId), (r) => r.seconds);
      return {
        memberId: m.id,
        name: m.name,
        title: m.title,
        teams: teams.get(m.id) ?? [],
        seconds,
        billableShare: seconds > 0 ? sum(own, (r) => r.billableSeconds) / seconds : null,
        idleSeconds: sum(own, (r) => r.idleSeconds),
        unattributedSeconds: seconds - withProject,
        timesheet: sheets ? ((sheets.get(m.id) ?? "missing") as TimesheetStatus | "missing") : null,
      };
    });
}

export type PersonRow = ReturnType<typeof people>[number];

export function person(t: Tables, session: Session | null, args: Range & { memberId: string }) {
  checkRange(args);
  const access = requireAdmin(t, session);
  const { org } = access;
  const member = requireMemberInScope(t, access, args.memberId, true);
  const rows = t.dailyRollups.filter((r) => r.memberId === member.id && r.date >= args.from && r.date <= args.to);
  const short = datesBetween(args.from, args.to).length <= 7;
  const from = dayStart(args.from, org.policy.timeZone);
  const to = dayEnd(args.to, org.policy.timeZone);
  const own = short ? t.blocks.filter((b) => b.memberId === member.id && !b.deleted && b.end > from && b.start < to) : [];
  // Resolve overlapping devices by their original start times before clipping to the requested day or week.
  const clip = (b: Block) => ({ ...b, start: Math.max(from, b.start), end: Math.min(to, b.end) });
  const work = countOnce(own.filter((b) => b.kind === "work")).filter((b) => b.end > from && b.start < to).map(clip);
  const blocks = [...work, ...own.filter((b) => b.kind !== "work").map(clip)].sort((a, b) => a.start - b.start);

  const byProject = new Map<string | null, number>();
  const byClient = new Map<string | null, number>();
  const projectClients = new Map(t.projects.map((p) => [p.id, p.clientId]));
  const clients = new Map(t.clients.map((c) => [c.id, c]));
  for (const r of rows) {
    const clientId = (r.projectId ? projectClients.get(r.projectId) : r.clientId) ?? null;
    byProject.set(r.projectId ?? null, (byProject.get(r.projectId ?? null) ?? 0) + r.seconds);
    byClient.set(clientId, (byClient.get(clientId) ?? 0) + r.seconds);
  }
  const referenced = new Set([...rows, ...work].flatMap((r) => (r.projectId ? [r.projectId] : [])));
  const seconds = sum(rows, (r) => r.seconds);
  const withProject = sum(rows.filter((r) => r.projectId), (r) => r.seconds);
  const sheet = isWeek(args) ? t.timesheets.find((s) => s.memberId === member.id && s.weekStart === args.from) : undefined;
  const lines = sheet ? t.timesheetLines.filter((l) => l.timesheetId === sheet.id) : [];

  return {
    member: { id: member.id, name: member.name, title: member.title, teams: teamsByMember(t, org.id).get(member.id) ?? [] },
    projects: Object.fromEntries([...referenced].map((id) => [id, projectLabel(t, id)])) as Record<string, ProjectLabel>,
    totals: {
      seconds,
      billableSeconds: sum(rows, (r) => r.billableSeconds),
      withProjectSeconds: withProject,
      idleSeconds: sum(rows, (r) => r.idleSeconds),
    },
    byClient: [...byClient].filter(([, s]) => s > 0).map(([clientId, seconds]) => {
      const client = clientId ? clients.get(clientId) : null;
      return { clientId, name: client?.name ?? "No client", internal: client?.billable === false, seconds };
    }).sort((a, b) => b.seconds - a.seconds),
    byProject: [...byProject].filter(([, s]) => s > 0).map(([projectId, s]) => ({ projectId, seconds: s })).sort((a, b) => b.seconds - a.seconds),
    days: datesBetween(args.from, args.to).map((date) => {
      const day = rows.filter((r) => r.date === date);
      const top = day.filter((r) => r.projectId).sort((a, b) => b.seconds - a.seconds)[0];
      return { date, seconds: sum(day, (r) => r.seconds), topProjectId: top?.projectId ?? null };
    }),
    entries: timeline(blocks),
    firstSeen: work[0]?.start ?? null,
    lastSeen: work.at(-1)?.end ?? null,
    apps: totalsBy(work, (b) => b.app, Infinity),
    sites: totalsBy(work, (b) => b.siteDomain, 5),
    documents: totalsBy(work, (b) => (b.siteDomain ? undefined : b.title), 5).map((d) => ({ ...d, app: work.find((b) => b.title === d.name)?.app ?? "" })),
    timesheet: sheet
      ? { status: sheet.status, submittedAt: sheet.submittedAt ?? null, hours: sum(lines, (l) => l.hours), projects: new Set(lines.map((l) => l.projectId)).size }
      : null,
  };
}

export type Person = ReturnType<typeof person>;


/** Clients with their projects, each project's hours in the range from rollups, and who it's assigned to, within the admin's scope. Someone who sees only totals gets the list without hours or names. */
export function catalog(t: Tables, session: Session | null, range: Range, tasks: { projectId: string; name: string }[] = []) {
  const byProject = Map.groupBy(tasks, (task) => task.projectId);
  checkRange(range);
  const access = dashboardAccess(t, session);
  if (access.member.hr) throw new AccessError("HR can open the staff list and weekly totals.");
  const { org } = access;
  const people = membersInScope(t, access);
  const everyone = membersInScope(t, access, undefined, true);
  const rows = rollups(t, org.id, range, new Set(everyone.map((m) => m.id)));
  const names = new Map([access.member, ...everyone].map((m) => [m.id, m.name]));
  const teams = new Map(t.teams.filter((x) => x.orgId === org.id).map((x) => [x.id, x.name]));
  const mayAssign = (a: { memberId?: string; teamId?: string }) => {
    if (!access.can.add) return false;
    try {
      requireAssignee(t, access, a, false);
      return true;
    } catch {
      return false;
    }
  };
  const projects = t.projects
    .filter((p) => p.orgId === org.id)
    .map((p) => {
      const own = rows.filter((r) => r.projectId === p.id);
      return {
        id: p.id,
        clientId: p.clientId,
        name: p.name,
        code: p.code,
        ...(p.odooName && { odooName: p.odooName }),
        billable: p.billable,
        keywords: p.keywords,
        tasks: byProject.get(p.id)?.map((task) => task.name) ?? [],
        archived: !!p.archivedAt,
        seconds: sum(own, (r) => r.seconds),
        people: new Set(own.filter((r) => r.seconds > 0).map((r) => r.memberId)).size,
        assignments: t.assignments
          .filter((a) => a.projectId === p.id)
          .map((a) => ({
            id: a.id,
            who: a.teamId ? `team:${a.teamId}` : `member:${a.memberId}`,
            past: !!a.endsAt && a.endsAt < range.from,
            team: !!a.teamId,
            known: !!a.teamId || names.has(a.memberId!),
            name: a.teamId ? (teams.get(a.teamId) ?? "A team") : (names.get(a.memberId!) ?? "Someone outside your teams"),
            startsAt: a.startsAt ?? null,
            endsAt: a.endsAt ?? null,
            editable: mayAssign(a),
          }))
          .sort((a, b) => Number(b.team) - Number(a.team) || a.name.localeCompare(b.name)),
      };
    })
    .sort((a, b) => Number(a.archived) - Number(b.archived) || b.seconds - a.seconds || a.name.localeCompare(b.name));
  const clients = t.clients
    .filter((c) => c.orgId === org.id)
    .map((c) => {
      const own = projects.filter((p) => p.clientId === c.id);
      return {
        id: c.id,
        name: c.name,
        code: c.code,
        billable: c.billable,
        aliases: c.aliases,
        domains: c.domains,
        emailDomains: c.emailDomains,
        private: !!c.private,
        teamIds: t.clientTeams.filter((x) => x.clientId === c.id).map((x) => x.teamId),
        archived: !!c.archivedAt,
        seconds: sum(own, (p) => p.seconds),
        projects: own,
      };
    })
    .sort((a, b) => Number(a.archived) - Number(b.archived) || Number(b.billable) - Number(a.billable) || b.seconds - a.seconds || a.name.localeCompare(b.name));
  const assignTeams = t.teams.filter((x) => x.orgId === org.id && (!access.teamIds || access.teamIds.includes(x.id)));
  return {
    firm: org.shortName,
    you: access.member.name,
    canEdit: access.can.add,
    showsHours: seesPeople(access),
    clients,
    /** The teams clients are listed under. A lead's own team isn't one. */
    teamLists: t.teams.filter((x) => x.orgId === org.id && !x.leadId).map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name)),
    /** The teams this person can list a client under. */
    teams: t.teams.filter((x) => access.can.add && mayList(t, access, x.id)).map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name)),
    assignable: {
      teams: assignTeams.map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name)),
      members: people.map((m) => ({ id: m.id, name: m.name })).sort((a, b) => a.name.localeCompare(b.name)),
    },
  };
}

export type Catalog = ReturnType<typeof catalog>;
export type CatalogClient = Catalog["clients"][number];
export type CatalogProject = CatalogClient["projects"][number];

export type Waiting = { weekStart: string; count: number }[];

/** Everyone in scope for one week, with their timesheet's status, the hours they claimed and the time Daylens tracked. */
export function timesheetQueue(t: Tables, access: ReviewAccess, args: { weekStart: string; teamId?: string }, waiting: Waiting) {
  const week = { from: args.weekStart, to: addDays(args.weekStart, 6) };
  checkRange(week);
  if (mondayOf(args.weekStart) !== args.weekStart) throw new AccessError("A timesheet week starts on a Monday");
  const { org } = access;
  // Someone who has since left keeps the weeks they sent, so an export still bills their time.
  const sent = (id: string) => t.timesheets.some((s) => s.memberId === id && s.weekStart === args.weekStart && (s.status === "submitted" || s.status === "approved"));
  const members = "details" in access
    ? access.details.map((d) => ({ id: d.memberId, name: d.name }))
    : membersInScope(t, access, args.teamId, true).filter((m) => m.status === "active" || sent(m.id));
  const rows = rollups(t, org.id, week, new Set(members.map((m) => m.id)));
  const billable = new Map(t.projects.map((p) => [p.id, p.billable]));
  const teams = teamsByMember(t, org.id);
  const due = timesheetDue(org.policy, args.weekStart);
  return {
    people: members
      .map((m) => {
        const sheet = t.timesheets.find((s) => s.memberId === m.id && s.weekStart === args.weekStart);
        const detail = "details" in access ? access.details.find((d) => d.memberId === m.id) : undefined;
        const lines = sheet ? t.timesheetLines.filter((l) => l.timesheetId === sheet.id) : [];
        const own = detail?.tracked ?? rows.filter((r) => r.memberId === m.id).map((r) => ({ date: r.date, seconds: r.seconds, unassigned: !r.projectId }));
        const status = (sheet?.status ?? "missing") as TimesheetStatus | "missing";
        const trackedSeconds = sum(own, (r) => r.seconds);
        return {
          memberId: m.id,
          name: m.name,
          teams: detail?.teams ?? teams.get(m.id) ?? [],
          ...(sheet?.changeRequest && { changeRequested: true }),
          sheet: sheet ? { id: sheet.id, version: sheet.version, submittedAt: sheet.submittedAt ?? null } : null,
          status,
          /** Nobody is late any more. The desktop app may still read it. */
          late: false,
          hours: sum(lines, (l) => l.hours),
          billableHours: sum(lines.filter((l) => detail?.projects?.[l.projectId]?.billable ?? billable.get(l.projectId)), (l) => l.hours),
          trackedSeconds,
          unattributedSeconds: sum([...new Set(own.map((r) => r.date))], (date) => {
            const day = own.filter((r) => r.date === date);
            return withoutProject(sum(day, (r) => r.seconds), sum(day.filter((r) => r.unassigned), (r) => r.seconds), sum(lines.filter((l) => l.date === date), (l) => l.hours) * 3600);
          }),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    waitingElsewhere: waiting.filter((w) => w.weekStart !== args.weekStart),
    due,
  };
}

export type TimesheetQueue = ReturnType<typeof timesheetQueue>;
export type QueueRow = TimesheetQueue["people"][number];

/** Each line of the sent timesheets (waiting or approved) among these people, the way a bill reads it: when, which client and project, and what the work was. */
export function sentLines(t: Tables, access: ReviewAccess, people: QueueRow[]) {
  return people.flatMap((p) => {
    if (!p.sheet || (p.status !== "submitted" && p.status !== "approved")) return [];
    const detail = "details" in access ? access.details.find((d) => d.memberId === p.memberId) : undefined;
    return t.timesheetLines
      .filter((l) => l.timesheetId === p.sheet!.id)
      .map((l) => {
        const project = detail?.projects?.[l.projectId] ?? projectLabel(t, l.projectId);
        return { memberId: p.memberId, date: l.date, projectId: l.projectId, ...(l.taskId && { taskId: l.taskId }), projectCode: project.code, client: project.clientName, project: [project.name, l.taskName].filter(Boolean).join(" · "), hours: l.hours, billable: project.billable, description: l.description.trim() };
      })
      .sort((a, b) => a.date.localeCompare(b.date) || a.client.localeCompare(b.client) || a.project.localeCompare(b.project));
  });
}

export type SentLine = ReturnType<typeof sentLines>[number];

/** One timesheet for review: hours by project and day with the descriptions, beside what Daylens tracked each day. */
export function timesheetReview(t: Tables, access: ReviewAccess, id: string, last: { action: string; actorId: string | null; at: number } | null) {
  const sheet = t.timesheets.find((s) => s.id === id && s.orgId === access.org.id);
  if (!sheet) throw new AccessError("That timesheet is outside your admin scope");
  if ("teamIds" in access) requireAssignee(t, access, { memberId: sheet.memberId }, false);
  const detail = "details" in access ? access.details[0] : undefined;
  const member = detail ? { id: detail.memberId, name: detail.name } : t.members.find((m) => m.id === sheet.memberId);
  if (!member) throw new AccessError("That timesheet isn't assigned to you.");
  const lines = t.timesheetLines.filter((l) => l.timesheetId === sheet.id);
  const tracked: { date: string; seconds: number }[] = detail?.tracked ?? t.dailyRollups.filter((r) => r.memberId === member.id);
  const week = datesBetween(sheet.weekStart, addDays(sheet.weekStart, 6));
  const days = week.filter((d) => access.org.policy.workingDays.includes(isoWeekday(d)) || lines.some((l) => l.date === d) || tracked.some((r) => r.date === d && r.seconds > 0));
  const trackedSeconds = days.map((d) => sum(tracked.filter((r) => r.date === d), (r) => r.seconds));
  const byProject = [...Map.groupBy(lines, (l) => l.projectId + (l.taskId ?? "")).values()].map((own) => {
    const { projectId, taskId, taskName } = own[0]!;
    own.sort((a, b) => a.date.localeCompare(b.date));
    return {
      projectId, ...(taskId && { taskId, taskName }),
      project: detail?.projects?.[projectId] ?? projectLabel(t, projectId),
      hours: days.map((d) => sum(own.filter((l) => l.date === d), (l) => l.hours)),
      descriptions: [...new Set(own.map((l) => l.description.trim()).filter(Boolean))],
      total: sum(own, (l) => l.hours),
    };
  });
  const name = (who: string | null | undefined) => (!who ? null : who === access.member.id ? "you" : ([...t.members, ...(t.support ?? [])].find((m) => m.id === who)?.name ?? "another admin"));
  return {
    id: sheet.id,
    version: sheet.version,
    status: sheet.status,
    weekStart: sheet.weekStart,
    member: { id: member.id, name: member.name, teams: detail?.teams ?? teamsByMember(t, access.org.id).get(member.id) ?? [] },
    submittedAt: sheet.submittedAt ?? null,
    approved: sheet.approvedAt ? { by: name(sheet.approvedBy), at: sheet.approvedAt } : null,
    note: sheet.reviewNote ?? null,
    ...(sheet.changeRequest && { changeRequest: sheet.changeRequest }),
    lastReview: last && { reopened: last.action === "timesheet.reopened", by: name(last.actorId), at: last.at },
    days,
    rows: byProject.sort((a, b) => b.total - a.total),
    claimed: days.map((d) => sum(lines.filter((l) => l.date === d), (l) => l.hours)),
    trackedSeconds,
    // Older desktop versions read recorded hours.
    tracked: trackedSeconds.map((seconds) => seconds / 3600),
  };
}

export type TimesheetReview = ReturnType<typeof timesheetReview>;

/**
 * worked; leave (a working day inside recorded leave); off (a past day with neither, which says nothing about them);
 * later (today so far, or after); before (before the person's first day in Daylens, so nothing to compare).
 */
export type AttendanceKind = "worked" | "leave" | "off" | "later" | "before";

export type AttendanceArgs = Range & { teamId?: string };

/** Each person in scope by day: time active and leave recorded (FR-23). */
export function attendance(t: Tables, session: Session | null, args: AttendanceArgs, firstDays: Map<string, string>, now: number) {
  checkRange(args);
  const access = dashboardAccess(t, session);
  if (!seesPeople(access)) requirePower(access, "leave");
  const { org } = access;
  const today = localDate(now, org.policy.timeZone);
  const reaches = (teamIds: string[] | null) => !args.teamId || teamIds === null || teamIds.includes(args.teamId);
  if (!reaches(access.teamIds) && !(access.can.leave && reaches(access.totalTeamIds))) throw new AccessError("That team is outside your admin scope");
  // Someone who looks after leave sees who is away in every team they see anything of, and hours only where they see people.
  const seen = new Set((reaches(access.teamIds) ? membersInScope(t, access, args.teamId) : []).map((m) => m.id));
  const looksAfter = new Set(leaveMembers(t, access, args.teamId).map((m) => m.id));
  const members = t.members.filter((m) => seen.has(m.id) || looksAfter.has(m.id)).sort((a, b) => a.name.localeCompare(b.name));
  const ids = new Set(members.map((m) => m.id));
  const rows = rollups(t, org.id, args, seen);
  const seconds = new Map<string, number>();
  for (const r of rows) seconds.set(`${r.memberId}|${r.date}`, (seconds.get(`${r.memberId}|${r.date}`) ?? 0) + r.seconds);
  const isWorking = (date: string) => org.policy.workingDays.includes(isoWeekday(date));
  const days = datesBetween(args.from, args.to).map((date) => ({ date, working: isWorking(date), today: date === today }));
  const leave = t.leave
    .filter((l) => l.orgId === org.id && ids.has(l.memberId) && l.startsOn <= args.to && l.endsOn >= args.from)
    .sort((a, b) => a.startsOn.localeCompare(b.startsOn) || a.endsOn.localeCompare(b.endsOn));
  const names = new Map(members.map((m) => [m.id, m.name]));

  const people = members.map((m) => {
    let daysWorked = 0;
    let leaveDays = 0;
    const cells = days.map(({ date, working }) => {
      const s = seconds.get(`${m.id}|${date}`) ?? 0;
      const active = s >= ACTIVE_DAY_SECONDS;
      const on = working ? leave.find((l) => l.memberId === m.id && l.startsOn <= date && l.endsOn >= date) : undefined;
      if (active) daysWorked++;
      if (on) leaveDays++;
      const first = firstDays.get(m.id);
      const kind: AttendanceKind = on ? "leave" : !seen.has(m.id) ? "before" : active ? "worked" : date >= today ? "later" : !first || date < first ? "before" : "off";
      return { date, kind, seconds: s, leaveType: on?.type ?? null };
    });
    return { memberId: m.id, name: m.name, title: m.title, cells, daysWorked: seen.has(m.id) ? daysWorked : null, leaveDays, canLeave: looksAfter.has(m.id) };
  });

  return {
    days,
    people,
    leave: leave.map((l) => ({
      id: l.id,
      memberId: l.memberId,
      name: names.get(l.memberId)!,
      editable: looksAfter.has(l.memberId) && !l.fromOdoo,
      fromOdoo: !!l.fromOdoo,
      type: l.type,
      startsOn: l.startsOn,
      endsOn: l.endsOn,
      days: datesBetween(l.startsOn, l.endsOn).filter(isWorking).length,
    })),
    leaveTypes: org.policy.leaveTypes,
    showsHours: seen.size > 0,
    teams: t.teams.filter((x) => access.teamIds === null || access.teamIds.includes(x.id) || (access.can.leave && (access.totalTeamIds === null || access.totalTeamIds.includes(x.id))))
      .map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export type Attendance = ReturnType<typeof attendance>;
export type AttendanceLeave = Attendance["leave"][number];

/** The org's policy and its people with their role, access, teams and status, for Settings. Only owners may change them. */
export function settings(t: Tables, session: Session | null) {
  const access = requireAdmin(t, session);
  const { org } = access;
  const teams = t.teams.filter((x) => x.orgId === org.id).sort((a, b) => a.name.localeCompare(b.name));
  const inScope = new Set(t.teamMembers.filter((r) => access.teamIds === null || access.teamIds.includes(r.teamId)).map((r) => r.memberId));
  return {
    canEdit: access.member.role === "owner",
    selfId: access.member.id,
    policy: org.policy,
    retention: org.retention,
    teams: teams.map((x) => ({ id: x.id, name: x.name, lead: t.members.find((m) => m.id === x.leadId)?.name ?? null })),
    members: t.members
      .filter((m) => m.orgId === org.id && (access.teamIds === null || inScope.has(m.id)))
      .map((m) => {
        const links = t.teamMembers.filter((r) => r.memberId === m.id && teams.some((x) => x.id === r.teamId));
        const grants = m.role === "admin" ? t.accessGrants.filter((g) => g.memberId === m.id) : [];
        return {
          id: m.id,
          name: m.name,
          email: m.email,
          title: m.title,
          role: m.role,
          teamIds: links.map((r) => r.teamId),
          access: {
            hr: !!m.hr,
            firm: grants.find((g) => !g.teamId)?.level ?? null,
            teams: Object.fromEntries(grants.flatMap((g) => (g.teamId ? [[g.teamId, g.level]] : []))) as Record<string, AccessLevel>,
            leave: m.canLeave,
            approve: m.canApprove,
            export: m.canExport,
            add: m.canAdd,
          },
          active: m.status === "active",
        };
      })
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name)),
  };
}

export type Settings = ReturnType<typeof settings>;
export type SettingsMember = Settings["members"][number];
