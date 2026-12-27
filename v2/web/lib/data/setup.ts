import { and, eq, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import { loadOrg } from "../db/store";
import { same } from "../domain/lists";
import { SETUP_STEPS, type Client, type SetupStep, type Tables } from "../domain/model";
import { roleOf, type GivenRole } from "../domain/roles";
import { dashboardAccess, type Access, type Session } from "./access";
import { localDate } from "../domain/time";
import { addClient, addProject as insertProject, asEditor, asWriter, audit, changeClient, createProject, validDate, ValidationError } from "./catalog";
import { inviteMember } from "./invite";
import { requireOwner, setAccess, updateMember } from "./settings";

/** Setting a firm up: the lists its owner checks, and which steps are finished. Every change saves as it's made, through the same writes as the dashboard. */

/** What the project of a client that has none is called. The desktop app never matches work on this name. */
export const DEFAULT_PROJECT = "Client work";

/** The firm's own work, such as training and admin: a client that isn't billable and is under no team. */
const isOwnWork = (t: Tables, c: Client) => !c.billable && !t.clientTeams.some((x) => x.clientId === c.id);

export function setup(t: Tables, session: Session) {
  const access = dashboardAccess(t, session);
  requireOwner(access);
  const { org, member } = access;
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const teams = t.teams.filter((x) => x.orgId === org.id && !x.leadId).map(({ id, name }) => ({ id, name })).sort(byName);
  const listed = new Set(teams.map((x) => x.id));
  const active = t.members.filter((m) => m.orgId === org.id && m.status === "active");
  const approvers = new Set(active.filter((m) => m.role === "approver").map((m) => m.id));
  return {
    firm: org.shortName,
    done: org.setup?.done ?? [],
    you: member.name,
    firstDay: org.setup?.firstDay ?? null,
    timeZone: org.policy.timeZone,
    workingDays: org.policy.workingDays,
    dueDay: org.policy.deadlineDay,
    teams,
    /** Archived ones count, so taking it off the list doesn't bring it back. */
    hasOwnWork: t.clients.some((c) => isOwnWork(t, c)),
    clients: t.clients.filter((c) => c.orgId === org.id && !c.archivedAt).map((c) => {
      const projects = t.projects.filter((p) => p.clientId === c.id && !p.archivedAt).map(({ id, name, billable }) => ({ id, name, billable })).sort(byName);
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
        projects: projects.map(({ id, name }) => ({ id, name })),
      };
    }).sort(byName),
    /** Removed clients keep their codes, and one that comes back on a list takes its own again. */
    archived: t.clients.filter((c) => c.orgId === org.id && c.archivedAt).map(({ name, code }) => ({ name, code })),
    domains: org.domains.map((d) => d.trim().toLowerCase()),
    emails: t.members.filter((m) => m.orgId === org.id).map((m) => m.email.trim().toLowerCase()),
    people: active.filter((m) => m.id !== member.id).map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      role: roleOf(t, m),
      teamId: t.teamMembers.find((r) => r.memberId === m.id && listed.has(r.teamId))?.teamId ?? null,
      approverId: m.approverId && approvers.has(m.approverId) ? m.approverId : null,
      /** The teams whose weeks they approve because they see everything there. */
      leads: m.role === "admin" && m.canApprove ? t.accessGrants.flatMap((g) => (g.memberId === m.id && g.level === "everything" && g.teamId ? [g.teamId] : [])) : [],
    })).sort(byName),
  };
}

export type Setup = ReturnType<typeof setup>;
export type SetupClient = Setup["clients"][number];
export type SetupPerson = Setup["people"][number];

export function getSetup(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => setup(await loadOrg(tx, session.memberId), session));
}

/** A code from these words that nothing in taken uses yet, and adds it there. */
function freeCode(words: string, taken: Set<string>) {
  const base = words.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28).replace(/-+$/, "") || "X";
  let code = base;
  for (let n = 2; taken.has(code); n++) code = `${base}-${n}`;
  taken.add(code);
  return code;
}

const codes = (rows: { code: string }[]) => new Set(rows.map((x) => x.code.toUpperCase()));

export async function addProject(session: Session, clientId: string, name: string, db: Db = appDb()) {
  const { code, billable } = await asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const client = t.clients.find((c) => c.id === clientId);
    return { code: freeCode(`${client?.code ?? ""} ${name}`, codes(t.projects)), billable: client?.billable ?? true };
  });
  return createProject(session, { clientId, name, code, billable, keywords: [] }, db);
}

export type NewClient = { name: string; code: string; billable: boolean; private: boolean; teamIds: string[]; projects: string[] };

/**
 * Adds a checked list: all of it or none. A client the firm has gets the teams and projects it lacks, a removed one
 * comes back, and one without a project gets one, because hours need somewhere to go.
 */
export function addClients(session: Session, rows: NewClient[], db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const orgId = access.org.id;
    const taken = codes(t.projects);
    for (const { projects, ...fields } of rows) {
      const { name, billable } = fields;
      let client = t.clients.find((c) => same(c.name, name.trim()));
      if (!client) client = await addClient(tx, t, access, { ...fields, aliases: [], domains: [], emailDomains: [] });
      else if (client.archivedAt) {
        await tx.update(s.clients).set({ archivedAt: null }).where(and(eq(s.clients.id, client.id), eq(s.clients.orgId, orgId)));
        await audit(tx, access, "client.restored", `client:${client.id}`);
        client.archivedAt = undefined;
        await changeClient(tx, t, access, client.id, fields);
      } else {
        const { id } = client;
        const now = t.clientTeams.flatMap((x) => (x.clientId === id ? [x.teamId] : []));
        if (fields.teamIds.some((x) => !now.includes(x))) await changeClient(tx, t, access, id, { teamIds: [...new Set([...now, ...fields.teamIds])] });
      }
      const { id: clientId, code } = client;
      const open = t.projects.some((p) => p.clientId === clientId && !p.archivedAt);
      for (const title of projects.length || open ? projects : [DEFAULT_PROJECT]) {
        const had = t.projects.find((p) => p.clientId === clientId && same(p.name, title.trim()));
        if (!had) await insertProject(tx, t, access, { clientId, name: title, code: freeCode(`${code} ${title}`, taken), billable, keywords: [] });
        else if (had.archivedAt) {
          await tx.update(s.projects).set({ archivedAt: null, billable }).where(and(eq(s.projects.id, had.id), eq(s.projects.orgId, orgId)));
          await audit(tx, access, "project.restored", `project:${had.id}`);
          had.archivedAt = undefined;
        }
      }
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

/** Adds someone with any role. Only an owner gives the ones that see other people's hours. */
export async function addPerson(session: Session, input: { name: string; email: string; role: GivenRole; teamId: string | null }, db: Db = appDb()) {
  const { role, teamId } = input;
  const sees = role === "admin" || role === "director";
  if (sees) await asAdmin(db, session.memberId, async (tx) => requireOwner(dashboardAccess(await loadOrg(tx, session.memberId), session)));
  if (role === "director" && !teamId) throw new ValidationError({ teamId: "Pick their team first." });
  const id = await inviteMember(session, { ...input, role: role === "approver" ? "approver" : "employee" }, db);
  if (sees) {
    await setPersonRole(session, id, role, teamId, db).catch(() => {
      throw new ValidationError({ role: `${input.name.trim()} was added as Staff. Open them in the list and pick the role again.` });
    });
  }
  return id;
}

/** Nobody can fill in a week for a client without a project, and the firm's own hours need somewhere to go. */
async function fillGaps(tx: Tx, t: Tables, access: Access) {
  const { org } = access;
  const orgId = org.id;
  const taken = codes(t.projects);
  const project = async (clientId: string, name: string, code: string, billable: boolean) => {
    const [{ id }] = (await tx.insert(s.projects).values({ orgId, clientId, name, code: freeCode(code, taken), billable, keywords: [] }).returning({ id: s.projects.id })) as [{ id: string }];
    await audit(tx, access, "project.created", `project:${id}`);
    return id;
  };
  for (const c of t.clients) {
    if (c.archivedAt || t.projects.some((p) => p.clientId === c.id && !p.archivedAt)) continue;
    await project(c.id, DEFAULT_PROJECT, `${c.code} work`, c.billable);
  }
  if (t.clients.some((c) => isOwnWork(t, c))) return;
  const name = `${org.shortName}’s own work`;
  const [{ id }] = (await tx.insert(s.clients).values({ orgId, name, code: freeCode(`${org.shortName.slice(0, 20)} own`, codes(t.clients)), billable: false, aliases: [], domains: [], emailDomains: [] }).returning({ id: s.clients.id })) as [{ id: string }];
  await audit(tx, access, "client.created", `client:${id}`);
  const projectId = await project(id, name, `${org.shortName.slice(0, 20)} own`, false);
  for (const team of t.teams.filter((x) => !x.leadId)) {
    await tx.insert(s.assignments).values({ orgId, projectId, teamId: team.id });
    await audit(tx, access, "assignment.created", `project:${projectId}/team:${team.id}`);
  }
}

export function finishStep(session: Session, step: SetupStep, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    if (step === "clients") await fillGaps(tx, t, access);
    if (access.org.setup?.done.includes(step)) return;
    await tx.update(s.orgs).set({ setup: sql`jsonb_set(${s.orgs.setup}, '{done}', (${s.orgs.setup}->'done') || to_jsonb(${step}::text))` }).where(eq(s.orgs.id, access.org.id));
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
export function markSetUp(db: Db, name: string, { apply = false } = {}) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string; done: SetupStep[] }>(sql`select id, setup->'done' as done from orgs where name = ${name} ${apply ? sql`for update` : sql``}`);
    if (rows.length !== 1) throw new ValidationError({ name: rows.length ? `${rows.length} firms are named “${name}”. Rename one first.` : `No firm is named “${name}”.` });
    const { id, done } = rows[0]!;
    const left = SETUP_STEPS.filter((x) => !done.includes(x));
    if (apply && left.length) {
      await tx.update(s.orgs).set({ setup: sql`jsonb_set(${s.orgs.setup}, '{done}', ${JSON.stringify(SETUP_STEPS)}::jsonb)` }).where(eq(s.orgs.id, id));
      await tx.insert(s.auditLog).values({ orgId: id, action: "org.set_up", target: `org:${id}`, detail: left.join(", ") });
    }
    return left;
  }, apply ? undefined : { accessMode: "read only" });
}
