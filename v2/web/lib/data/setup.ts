import { and, eq, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import { loadAssignments, loadOrg } from "../db/store";
import { projectsCalled, same, teamInUse } from "../domain/lists";
import { SETUP_STEPS, type AccessLevel, type Client, type Org, type SetupStep, type Tables } from "../domain/model";
import { approvesAll, roleNameOf, roleOf, type GivenRole } from "../domain/roles";
import { dashboardAccess, type Access, type Session } from "./access";
import { addDays, isoWeekday, localDate } from "../domain/time";
import { addClient, addProject as insertProject, asEditor, asWriter, audit, changeClient, createProject, putTeamsOn, validDate, ValidationError } from "./catalog";
import { inviteMember } from "./invite";
import { requireOwner, setAccess, updateMember } from "./settings";

/** Setting a firm up: the lists its owner checks, and which steps are finished. Every change saves as it's made, through the same writes as the dashboard. */

/** What the project of a client that has none is called. The desktop app never matches work on this name. */
export const DEFAULT_PROJECT = "Client work";

/** The firm's own work, such as training and admin: a client that isn't billable and is under no team. */
export const isOwnWork = (t: Tables, c: Client) => !c.billable && !t.clientTeams.some((x) => x.clientId === c.id);

/** Who is in a team or sees it, and the clients under it or that only it is on: what would lose something if it were removed. Needs loadAssignments. */
function teamUse(t: Tables, id: string) {
  const people = [
    ...t.teamMembers.flatMap((x) => (x.teamId === id ? [x.memberId] : [])),
    ...t.accessGrants.flatMap((x) => (x.teamId === id ? [x.memberId] : [])),
    ...t.teams.flatMap((x) => (x.departmentId === id && x.leadId ? [x.leadId] : [])),
  ];
  const on = new Set(t.assignments.flatMap((a) => (a.teamId === id ? [a.projectId] : [])));
  for (const a of t.assignments) if (a.teamId !== id) on.delete(a.projectId);
  const clients = new Set([
    ...t.clientTeams.flatMap((x) => (x.teamId === id ? [x.clientId] : [])),
    ...t.projects.flatMap((p) => (on.has(p.id) && !p.archivedAt ? [p.clientId] : [])),
  ]);
  return { people: new Set(people).size, clients: t.clients.filter((c) => clients.has(c.id) && !c.archivedAt).length };
}

export function setup(t: Tables, session: Session) {
  const access = dashboardAccess(t, session);
  requireOwner(access);
  const { org, member } = access;
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const teams = t.teams.filter((x) => x.orgId === org.id && !x.leadId).map(({ id, name }) => ({ id, name, ...teamUse(t, id) })).sort(byName);
  const listed = new Set(teams.map((x) => x.id));
  const active = t.members.filter((m) => m.orgId === org.id && m.status === "active");
  const approvers = new Set(active.filter((m) => m.role === "approver").map((m) => m.id));
  return {
    name: org.name,
    firm: org.shortName,
    done: org.setup?.done ?? [],
    you: member.name,
    firstDay: org.setup?.firstDay ?? null,
    timeZone: org.policy.timeZone,
    workingDays: org.policy.workingDays,
    teams,
    /** Archived ones count, so taking it off the list doesn't bring it back. */
    hasOwnWork: t.clients.some((c) => isOwnWork(t, c)),
    clients: t.clients.filter((c) => c.orgId === org.id && !c.archivedAt).map((c) => {
      const projects = t.projects.filter((p) => p.clientId === c.id && !p.archivedAt).map(({ id, name, billable, odooName }) => ({ id, name, billable, odooName })).sort(byName);
      const teamIds = t.clientTeams.filter((x) => x.clientId === c.id && listed.has(x.teamId)).map((x) => x.teamId);
      return {
        id: c.id,
        name: c.name,
        code: c.code,
        /** Hours follow the projects, so a client counts as billable when all of its projects are. */
        billable: projects.length ? projects.every((p) => p.billable) : c.billable,
        private: !!c.private,
        own: isOwnWork(t, c),
        teamIds,
        projects: projects.map(({ id, name, odooName }) => ({ id, name, ...(odooName && { odooName }) })),
      };
    }).sort(byName),
    /** Removed clients keep their codes, and one that comes back on a list comes back as it was. */
    archived: t.clients.filter((c) => c.orgId === org.id && c.archivedAt).map((c) => ({ name: c.name, code: c.code, private: !!c.private, billable: c.billable })),
    domains: org.domains.map((d) => d.trim().toLowerCase()),
    emails: active.map((m) => m.email.trim().toLowerCase()),
    deactivatedEmails: t.members.filter((m) => m.orgId === org.id && m.status === "deactivated").map((m) => m.email.trim().toLowerCase()),
    people: active.map((m) => ({
      id: m.id,
      /** Whoever is looking, whose own place nobody changes here. */
      ...(m.id === member.id && { you: true as const }),
      name: m.name,
      email: m.email,
      role: roleOf(t, m),
      teamId: t.teamMembers.find((r) => r.memberId === m.id && listed.has(r.teamId))?.teamId ?? null,
      approverId: m.approverId && approvers.has(m.approverId) ? m.approverId : null,
      managerId: m.managerId ?? null,
      ...(approvesAll(t, m) && { approvesAll: true as boolean }),
      /** The teams whose weeks they approve because they see everything there. */
      leads: m.role === "admin" && m.canApprove ? t.accessGrants.flatMap((g) => (g.memberId === m.id && g.level === "everything" && g.teamId ? [g.teamId] : [])) : [],
    })).sort(byName),
    /** Whoever couldn't fill in a week on the first day. */
    withoutProject: withoutProject(t, org.id, firstWorkDay(org)).map((m) => ({ name: m.name, email: m.email.trim().toLowerCase() })),
    checksAccess: othersSee(t),
    /** Whoever sees others' hours because the owner said so, and what they see. */
    seers: active.filter((m) => m.role === "admin").map((m) => ({ id: m.id, name: m.name, role: roleOf(t, m), roleName: roleNameOf(t, m), ...levelsOf(t, m.id) })).sort(byName),
    /** Everyone but the reader, with every team their hours show under. */
    seen: active.filter((m) => m.id !== member.id).map((m) => ({
      id: m.id,
      name: m.name,
      owner: m.role === "owner",
      teamIds: t.teamMembers.flatMap((r) => {
        const team = r.memberId === m.id && t.teams.find((x) => x.id === r.teamId);
        return team ? [team.id, ...(team.departmentId ? [team.departmentId] : [])] : [];
      }),
      approverId: m.approverId && approvers.has(m.approverId) ? m.approverId : null,
    })).sort(byName),
  };
}

/** Whether anyone but an owner sees other people's hours, now or once a week is sent. */
const othersSee = (t: Tables) => t.members.some((m) => m.status === "active" && (m.role === "admin" || m.role === "approver"));

const levelsOf = (t: Tables, id: string) => {
  const grants = t.accessGrants.filter((g) => g.memberId === id);
  return {
    firm: grants.find((g) => !g.teamId)?.level ?? null,
    teams: Object.fromEntries(grants.flatMap((g) => (g.teamId ? [[g.teamId, g.level]] : []))) as Record<string, AccessLevel>,
  };
};

export type Setup = ReturnType<typeof setup>;
export type SetupClient = Setup["clients"][number];
export type SetupPerson = Setup["people"][number];

export function getSetup(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    if (t.orgs[0]) await loadAssignments(tx, t, t.orgs[0].id);
    return setup(t, session);
  });
}

/** A code from these words that nothing in taken uses yet, and adds it there. */
export function freeCode(words: string, taken: Set<string>) {
  const base = words.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28).replace(/-+$/, "") || "X";
  let code = base;
  for (let n = 2; taken.has(code); n++) code = `${base}-${n}`;
  taken.add(code);
  return code;
}

export const codes = (rows: { code: string }[]) => new Set(rows.map((x) => x.code.toUpperCase()));

export async function addProject(session: Session, clientId: string, name: string, db: Db = appDb()) {
  const { code, billable } = await asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const client = t.clients.find((c) => c.id === clientId);
    return { code: freeCode(`${client?.code ?? ""} ${name}`, codes(t.projects)), billable: client?.billable ?? true };
  });
  return createProject(session, { clientId, name, code, billable, keywords: [] }, db);
}

export type NewClient = { name: string; code: string; billable: boolean; private: boolean; teamIds: string[]; projects: string[]; /** For a client the firm has: who goes on the projects added now, and never on its others. */ added?: "nobody" | "departments" };

/**
 * Adds a checked list: all of it or none. A client the firm has gets the teams and projects it lacks, a removed one
 * comes back, and one without a project gets one, because hours need somewhere to go.
 */
export function addClients(session: Session, rows: NewClient[], db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const orgId = access.org.id;
    const taken = codes(t.projects);
    await loadAssignments(tx, t, orgId);
    for (const { projects, added, ...fields } of rows) {
      const { name, billable } = fields;
      let client = t.clients.find((c) => same(c.name, name.trim()));
      if (!client) client = await addClient(tx, t, access, { ...fields, aliases: [], domains: [], emailDomains: [] });
      else if (client.archivedAt) {
        await tx.update(s.clients).set({ archivedAt: null }).where(and(eq(s.clients.id, client.id), eq(s.clients.orgId, orgId)));
        await audit(tx, access, "client.restored", `client:${client.id}`);
        const { id } = client;
        client.archivedAt = undefined;
        const hide = client.private || fields.private;
        await changeClient(tx, t, access, id, { ...fields, private: hide });
        client.private = hide;
        client.billable = billable;
        t.clientTeams = t.clientTeams.filter((x) => x.clientId !== id);
      } else {
        const { id } = client;
        const now = t.clientTeams.flatMap((x) => (x.clientId === id ? [x.teamId] : []));
        const hide = fields.private && !client.private;
        if (hide || fields.teamIds.some((x) => !now.includes(x))) await changeClient(tx, t, access, id, { teamIds: [...new Set([...now, ...fields.teamIds])], ...(hide && { private: true }) });
        client.private ||= hide;
      }
      const { id: clientId, code } = client;
      const before = new Set(t.clientTeams.flatMap((x) => (x.clientId === clientId ? [x.teamId] : [])));
      const joining = fields.teamIds.filter((x) => !before.has(x));
      t.clientTeams.push(...joining.map((teamId) => ({ orgId, clientId, teamId })));
      const open = t.projects.some((p) => p.clientId === clientId && !p.archivedAt);
      const made = new Set<string>();
      for (const title of projects.length || open ? projects : [DEFAULT_PROJECT]) {
        const [had] = projectsCalled(t.projects.filter((p) => p.clientId === clientId), title.trim());
        if (!had) made.add((await insertProject(tx, t, access, { clientId, name: title, code: freeCode(`${code} ${title}`, taken), billable, keywords: [] })).id);
        else if (had.archivedAt) {
          await tx.update(s.projects).set({ archivedAt: null, billable }).where(and(eq(s.projects.id, had.id), eq(s.projects.orgId, orgId)));
          await audit(tx, access, "project.restored", `project:${had.id}`);
          had.archivedAt = undefined;
        }
      }
      if (added !== "nobody") await putTeamsOn(tx, t, access, client, joining, added && made);
    }
  }, "clients");
}

/** Turns billing on or off for a client and every open project of theirs, which is what their hours follow. */
export function setClientBillable(session: Session, id: string, billable: boolean, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    const orgId = access.org.id;
    if (!t.clients.some((c) => c.id === id && c.orgId === orgId)) throw new ValidationError({ form: "That client no longer exists." });
    await tx.update(s.clients).set({ billable }).where(and(eq(s.clients.id, id), eq(s.clients.orgId, orgId)));
    await audit(tx, access, "client.updated", `client:${id}`);
    for (const p of t.projects.filter((x) => x.clientId === id && !x.archivedAt && x.billable !== billable)) {
      await tx.update(s.projects).set({ billable }).where(and(eq(s.projects.id, p.id), eq(s.projects.orgId, orgId)));
      await audit(tx, access, "project.updated", `project:${p.id}`);
    }
  });
}

/** Moves someone to one team, or to none. */
export async function setPersonTeam(session: Session, id: string, teamId: string | null, db: Db = appDb()) {
  const role = await asAdmin(db, session.memberId, async (tx) => (await loadOrg(tx, session.memberId)).members.find((m) => m.id === id)?.role);
  return updateMember(session, id, { role: role ?? "employee", teamIds: teamId ? [teamId] : [] }, db);
}

/** Directors start with the team they're in; which others they see comes from Settings. Nobody's teams change with their role. */
export async function setPersonRole(session: Session, id: string, role: GivenRole, teamId: string | null, db: Db = appDb()) {
  if (role === "admin") return setAccess(session, id, { firm: "everything", teams: {}, leave: true, approve: true, export: true, add: true }, db);
  if (role === "director") {
    if (!teamId) throw new ValidationError({ teamId: "Pick their team first." });
    return setAccess(session, id, { firm: null, teams: { [teamId]: "everything" }, leave: false, approve: true, export: false, add: false }, db);
  }
  const teamIds = await asAdmin(db, session.memberId, async (tx) => (await loadOrg(tx, session.memberId)).teamMembers.flatMap((r) => (r.memberId === id ? [r.teamId] : [])));
  return updateMember(session, id, { role: role === "approver" ? "approver" : "employee", teamIds }, db);
}

export type LevelEdits = { firm?: AccessLevel | null; teams: Record<string, AccessLevel | null> };

/** Changes what someone sees where it's given here. The rest of what they see, and what they may do, stays. */
export async function setWhoSees(session: Session, id: string, { firm, teams }: LevelEdits, db: Db = appDb()) {
  const now = await asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    requireOwner(dashboardAccess(t, session));
    const m = t.members.find((x) => x.id === id && x.role === "admin");
    if (!m) throw new ValidationError({ form: "They no longer see anyone else’s hours. Pick their role on People first." });
    return { ...levelsOf(t, id), leave: m.canLeave, approve: m.canApprove, export: m.canExport, add: m.canAdd };
  });
  const levels = Object.entries({ ...now.teams, ...teams }).filter((x): x is [string, AccessLevel] => !!x[1]);
  const next = { ...now, firm: firm === undefined ? now.firm : firm, teams: Object.fromEntries(levels) };
  if (!next.firm && !levels.length) throw new ValidationError({ form: "Pick at least one team." });
  return setAccess(session, id, next, db);
}

/** Adds someone with any role. Only an owner gives the ones that see other people's hours. */
export async function addPerson(session: Session, input: { name: string; email: string; role: GivenRole; teamId: string | null }, db: Db = appDb()) {
  const { role, teamId } = input;
  if (role !== "admin" && role !== "director") {
    return inviteMember(session, { ...input, role: role === "approver" ? "approver" : "employee" }, db);
  }
  if (role === "director" && !teamId) throw new ValidationError({ teamId: "Pick their team first." });
  await asAdmin(db, session.memberId, async (tx) => requireOwner(dashboardAccess(await loadOrg(tx, session.memberId), session)));
  // Only Staff and Approvers can be inserted. Keep the new membership private until its access is saved.
  return db.transaction(async (tx) => {
    const id = await inviteMember(session, { ...input, role: "employee" }, tx);
    await setPersonRole(session, id, role, teamId, tx);
    return id;
  });
}

/** Nobody can see or fill in a client until it has a project with them on it, and the firm's own hours need somewhere to go. */
async function fillGaps(tx: Tx, t: Tables, access: Access) {
  const { org } = access;
  const orgId = org.id;
  const taken = codes(t.projects);
  const project = async (clientId: string, name: string, code: string, billable: boolean) => {
    const [{ id }] = (await tx.insert(s.projects).values({ orgId, clientId, name, code: freeCode(code, taken), billable, keywords: [] }).returning({ id: s.projects.id })) as [{ id: string }];
    await audit(tx, access, "project.created", `project:${id}`);
    t.projects.push({ id, orgId, clientId, name, code, billable, keywords: [] });
    return id;
  };
  await loadAssignments(tx, t, orgId);
  const { emptied } = await takenOff(tx, orgId);
  for (const c of t.clients) {
    if (c.archivedAt) continue;
    if (!t.projects.some((p) => p.clientId === c.id && !p.archivedAt)) await project(c.id, DEFAULT_PROJECT, `${c.code} work`, c.billable);
    await putTeamsOn(tx, t, access, c, [], new Set(t.projects.flatMap((p) => (emptied.has(p.id) ? [] : [p.id]))));
  }
  if (t.clients.some((c) => isOwnWork(t, c))) return openOwnWork(tx, t, access);
  const name = `${org.shortName}’s own work`;
  const code = freeCode(`${org.shortName.slice(0, 20)} own`, codes(t.clients));
  const [{ id }] = (await tx.insert(s.clients).values({ orgId, name, code, billable: false, aliases: [], domains: [], emailDomains: [] }).returning({ id: s.clients.id })) as [{ id: string }];
  await audit(tx, access, "client.created", `client:${id}`);
  await project(id, name, `${org.shortName.slice(0, 20)} own`, false);
  t.clients.push({ id, orgId, name, code, billable: false, aliases: [], domains: [], emailDomains: [] });
  await openOwnWork(tx, t, access, { made: id });
}

/** Who was taken off which project by hand, and the projects that happened on. */
async function takenOff(tx: Tx, orgId: string) {
  const { rows } = await tx.execute<{ target: string }>(sql`select target from audit_log where org_id = ${orgId} and action = 'assignment.removed'`);
  return { removed: new Set(rows.map((r) => r.target)), emptied: new Set(rows.map((r) => r.target.split("/")[0]!.replace("project:", ""))) };
}

/**
 * The firm's own work is for everyone: each department, and by name whoever is in none. One taken off it stays off.
 * Which client that is gets saved the first time it's sure, because unbilled work for one person looks the same later.
 * `made`: the client setup just made for it. `staffed`: only one that already has the departments on it will do.
 */
async function openOwnWork(tx: Tx, t: Tables, access: Access, { made, staffed = false }: { made?: string; staffed?: boolean } = {}) {
  const { org } = access;
  const orgId = org.id;
  const { removed, emptied } = await takenOff(tx, orgId);
  const departments = t.teams.filter((x) => x.orgId === orgId && !x.leadId);
  const projects = (id: string) => t.projects.filter((p) => p.clientId === id && !p.archivedAt);
  const could = t.clients.filter((c) => c.orgId === orgId && !c.archivedAt && !c.private && isOwnWork(t, c) && projects(c.id).length);
  const everyones = (id: string) => projects(id).every((p) => {
    const on = t.assignments.filter((a) => a.projectId === p.id);
    if (!on.length) return !(staffed && departments.length) && !emptied.has(p.id);
    return on.some((a) => a.teamId) && departments.every((x) => on.some((a) => a.teamId === x.id) || removed.has(`project:${p.id}/team:${x.id}`));
  });
  let own = could.find((c) => c.id === (made ?? org.setup?.ownWork));
  if (made || !org.setup?.ownWork) {
    const sure = made ? could.filter((c) => c.id === made) : could.filter((c) => everyones(c.id));
    if (sure.length !== 1) return;
    own = sure[0]!;
    await tx.update(s.orgs).set({ setup: sql`jsonb_set(${s.orgs.setup}, '{ownWork}', to_jsonb(${own.id}::text))` }).where(eq(s.orgs.id, orgId));
  }
  if (!own) return;
  const people = t.members.filter((m) => m.orgId === orgId && m.status === "active" && !t.teamMembers.some((r) => r.memberId === m.id));
  const everyone = [...departments.map((x) => ({ teamId: x.id })), ...people.map((m) => ({ memberId: m.id }))];
  // A project the owner took everyone off stays empty, for whoever joins later too.
  const kept = projects(own.id).filter((p) => !emptied.has(p.id) || t.assignments.some((a) => a.projectId === p.id));
  for (const p of kept) for (const who of everyone) {
    const target = `project:${p.id}/${"teamId" in who ? `team:${who.teamId}` : `member:${who.memberId}`}`;
    if (removed.has(target) || t.assignments.some((a) => a.projectId === p.id && ("teamId" in who ? a.teamId === who.teamId : a.memberId === who.memberId))) continue;
    const [{ id }] = (await tx.insert(s.assignments).values({ orgId, projectId: p.id, ...who }).returning({ id: s.assignments.id })) as [{ id: string }];
    t.assignments.push({ id, orgId, projectId: p.id, ...who });
    await audit(tx, access, "assignment.created", target);
  }
}

/** The same around an import: before it, so a firm's own work is known by what's there now, and after it for whoever joined. */
export function openOwnWorkToAll(session: Session, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    await loadAssignments(tx, t, access.org.id);
    await openOwnWork(tx, t, access, { staffed: true });
  }, "clients");
}

/** Who couldn't add a line to their timesheet on this day, because no open project has them on it. Needs loadAssignments first. */
export function withoutProject(t: Tables, orgId: string, day: string) {
  const open = new Set(t.projects.filter((p) => p.orgId === orgId && !p.archivedAt && t.clients.some((c) => c.id === p.clientId && !c.archivedAt)).map((p) => p.id));
  const now = t.assignments.filter((a) => open.has(a.projectId) && (!a.startsAt || a.startsAt <= day) && (!a.endsAt || a.endsAt >= day));
  return t.members.filter((m) => m.orgId === orgId && m.status === "active" && !now.some((a) => a.memberId === m.id || t.teamMembers.some((r) => r.memberId === m.id && r.teamId === a.teamId)));
}
/** The day people start, or the next one the firm works. */
function firstWorkDay({ policy, setup }: Org) {
  let day = localDate(Date.now(), policy.timeZone);
  if (setup?.firstDay && setup.firstDay > day) return setup.firstDay;
  do day = addDays(day, 1); while (policy.workingDays.length && !policy.workingDays.includes(isoWeekday(day)));
  return day;
}
const NO_PROJECT = (names: string[]) => `${names.join(", ")} ${names.length === 1 ? "has" : "have"} no project.`;

async function markDone(tx: Tx, access: Access, step: SetupStep) {
  if (access.org.setup?.done.includes(step)) return;
  await tx.update(s.orgs).set({ setup: sql`jsonb_set(${s.orgs.setup}, '{done}', (${s.orgs.setup}->'done') || to_jsonb(${step}::text))` }).where(eq(s.orgs.id, access.org.id));
}

export function finishStep(session: Session, step: SetupStep, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    if (step === "clients") await fillGaps(tx, t, access);
    if (step === "share") {
      await loadAssignments(tx, t, access.org.id);
      await openOwnWork(tx, t, access);
      const left = withoutProject(t, access.org.id, firstWorkDay(access.org));
      if (left.length) throw new ValidationError({ people: NO_PROJECT(left.map((m) => m.name)) });
    }
    await markDone(tx, access, step);
    // With nobody but the owner seeing anyone's hours, there's nothing to check about who sees whom.
    if (step === "people" && !othersSee(t)) await markDone(tx, access, "access");
  }, "create", "clients");
}

export type FirmEdits = { name?: string; shortName?: string; teams: { renamed: Record<string, string>; removed: string[]; added: string[] } };

/** Saves what the owner changed about their firm, and finishes the step. The names, the teams and the step are saved together or not at all. */
export function saveFirm(session: Session, { name, shortName, teams }: FirmEdits, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    const { org } = access;
    const next = { name: name?.trim() ?? org.name, shortName: shortName?.trim() ?? org.shortName };
    if (!next.name || next.name.length > 120) throw new ValidationError({ name: "Enter your firm’s name, up to 120 characters." });
    if (!next.shortName || next.shortName.length > 40) throw new ValidationError({ shortName: "Enter a short name of up to 40 characters." });
    if (next.name !== org.name || next.shortName !== org.shortName) {
      await tx.update(s.orgs).set(next).where(eq(s.orgs.id, org.id));
      await audit(tx, access, "org.renamed", `org:${org.id}`, `${org.name} (${org.shortName}) to ${next.name} (${next.shortName})`);
    }

    const ordinary = (id: string) => t.teams.find((x) => x.id === id && !x.leadId);
    const names = new Map(t.teams.map((x) => [x.id, x.name]));
    if (teams.removed.length) await loadAssignments(tx, t, org.id);
    for (const id of teams.removed) {
      const team = ordinary(id);
      if (!team) continue;
      const used = teamInUse({ name: team.name, ...teamUse(t, id) });
      if (used) throw new ValidationError({ teams: used });
      const { rowCount } = await tx.delete(s.teams).where(and(eq(s.teams.id, id), eq(s.teams.orgId, org.id)));
      if (!rowCount) throw new ValidationError({ teams: `${team.name} is in use. Reload the page and try again.` });
      await audit(tx, access, "team.removed", `team:${id}`, team.name);
      names.delete(id);
      t.assignments = t.assignments.filter((a) => a.teamId !== id);
    }
    const renamed = Object.entries(teams.renamed).flatMap(([id, to]) => (names.has(id) && ordinary(id) && names.get(id) !== to.trim() ? [{ id, to: to.trim() }] : []));
    for (const { id } of renamed) names.delete(id);
    const taken = new Set([...names.values()].map((x) => x.trim().toLowerCase()));
    const added = teams.added.map((x) => x.trim());
    for (const to of [...renamed.map((x) => x.to), ...added]) {
      if (!to || to.length > 120) throw new ValidationError({ teams: "Enter a team name of up to 120 characters." });
      if (taken.has(to.toLowerCase())) throw new ValidationError({ teams: `Two teams are called ${to}. Change one.` });
      taken.add(to.toLowerCase());
    }
    for (const { id, to } of renamed) {
      await tx.update(s.teams).set({ name: to }).where(and(eq(s.teams.id, id), eq(s.teams.orgId, org.id)));
      await audit(tx, access, "team.renamed", `team:${id}`, `${ordinary(id)!.name} to ${to}`);
    }
    for (const to of added) {
      const { rows } = await tx.execute<{ id: string }>(sql`insert into teams (org_id, name) values (${org.id}, ${to}) returning id`);
      await audit(tx, access, "team.created", `team:${rows[0]!.id}`, to);
    }
    if (!added.length && ![...names.keys(), ...renamed.map((x) => x.id)].some(ordinary)) throw new ValidationError({ teams: "Add at least one team." });
    await markDone(tx, access, "firm");
  }, "create");
}

/** The day staff start using Daylens. It goes in the owner's message; nothing starts or stops on it. */
export function setFirstDay(session: Session, date: string, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    if (!validDate(date) || date < localDate(Date.now(), access.org.policy.timeZone)) throw new ValidationError({ firstDay: "Pick today or a day after it." });
    await tx.update(s.orgs).set({ setup: sql`jsonb_set(${s.orgs.setup}, '{firstDay}', to_jsonb(${date}::text))` }).where(eq(s.orgs.id, access.org.id));
  });
}

/** For the operator, on the server's own connection: marks a firm that needs no setup as set up, so its owner lands on the Firm page. */
export function markSetUp(db: Db, name: string, { apply = false, who = false } = {}) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string; done: SetupStep[] }>(sql`select id, setup->'done' as done from orgs where name = ${name} ${apply ? sql`for update` : sql``}`);
    if (rows.length !== 1) throw new ValidationError({ name: rows.length ? `${rows.length} firms are named “${name}”. Rename one first.` : `No firm is named “${name}”.` });
    const { id, done } = rows[0]!;
    const left = SETUP_STEPS.filter((x) => !done.includes(x));
    if (left.length) {
      const { rows: idle } = await tx.execute<{ name: string }>(sql`select m.name from members m join orgs o on o.id = m.org_id where m.org_id = ${id} and m.status = 'active' and not m.support and not exists (
        select 1 from assignments a join projects p on p.id = a.project_id join clients c on c.id = p.client_id
        where a.org_id = m.org_id and p.archived_at is null and c.archived_at is null and (a.ends_at is null or a.ends_at >= current_date)
          and (a.starts_at is null or a.starts_at <= greatest(current_date, (o.setup->>'firstDay')::date))
          and (a.member_id = m.id or a.team_id in (select r.team_id from team_members r where r.member_id = m.id))) order by m.name`);
      if (idle.length) throw new ValidationError({ people: who ? NO_PROJECT(idle.map((m) => m.name)) : `${idle.length} ${idle.length === 1 ? "person has" : "people have"} no project to put hours on. Add --who to see who.` });
    }
    if (apply && left.length) {
      await tx.update(s.orgs).set({ setup: sql`jsonb_set(${s.orgs.setup}, '{done}', ${JSON.stringify(SETUP_STEPS)}::jsonb)` }).where(eq(s.orgs.id, id));
      await tx.insert(s.auditLog).values({ orgId: id, action: "org.set_up", target: `org:${id}`, detail: left.join(", ") });
    }
    return left;
  }, apply ? undefined : { accessMode: "read only" });
}
