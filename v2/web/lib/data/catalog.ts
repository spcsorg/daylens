import { and, eq, inArray, sql } from "drizzle-orm";
import type { Access } from "./access";
import { AccessError, dashboardAccess, mayList, requireAssignee, requirePower, type Session } from "./access";
import { appDb, asAdmin, LOOKING, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import { loadAssignments, loadOrg } from "../db/store";
import { CODE } from "../domain/lists";
import type { Tables } from "../domain/model";

/**
 * Writes to clients, projects and assignments, and the helpers every write shares. Each runs as daylens_app with the admin set, so row-level security
 * checks it again, and adds its audit_log row in the same transaction.
 */

export type Fields = Record<string, string>;

/** What's wrong with the form, by field, for the dialog to show beside each one. */
export class ValidationError extends Error {
  constructor(readonly fields: Fields) {
    super(Object.values(fields)[0]);
  }
}

export type ClientInput = { name: string; code: string; billable: boolean; aliases: string[]; domains: string[]; emailDomains: string[]; private?: boolean; teamIds?: string[] };
export type ProjectInput = { clientId: string; name: string; code: string; billable: boolean; keywords: string[]; odooName?: string };
export type AssignmentInput = { projectId: string; memberId?: string; teamId?: string; startsAt?: string; endsAt?: string };

export const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function list(values: string[], clean = (v: string) => v) {
  const seen = new Set<string>();
  return values.map((v) => clean(v.trim())).filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()));
}

const domain = (v: string) => v.toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "");
const emailDomain = (v: string) => v.toLowerCase().replace(/^.*@/, "");

function name(value: string, what: string, errors: Fields) {
  const v = value.trim();
  if (!v) errors.name = `Add the ${what}’s name.`;
  else if (v.length > 120) errors.name = "Keep the name under 120 characters.";
  return v;
}

function code(value: string, taken: { code: string; id: string }[], self: string | undefined, what: string, errors: Fields) {
  const v = value.trim().toUpperCase();
  if (!v) errors.code = `Add a code. It links the ${what} to Odoo.`;
  else if (!CODE.test(v)) errors.code = "Use letters, numbers and dashes, up to 32 characters.";
  else if (taken.some((x) => x.id !== self && x.code.toUpperCase() === v)) errors.code = `Another ${what} already uses ${v}.`;
  return v;
}

function domains(values: string[], clean: (v: string) => string, field: string, example: string, errors: Fields) {
  const out = list(values, clean);
  const bad = out.find((d) => !DOMAIN.test(d));
  if (bad) errors[field] = `“${bad}” isn’t a domain like ${example}.`;
  return out;
}

function checkClient(t: Tables, access: Access, input: ClientInput, self?: string) {
  const errors: Fields = {};
  const row = {
    name: name(input.name, "client", errors),
    code: code(input.code, t.clients.filter((c) => c.orgId === access.org.id), self, "client", errors),
    billable: input.billable,
    private: input.private ?? false,
    aliases: list(input.aliases),
    domains: domains(input.domains, domain, "domains", "client.com", errors),
    emailDomains: domains(input.emailDomains, emailDomain, "emailDomains", "client.com", errors),
  };
  const added = input.teamIds?.filter((id) => !t.clientTeams.some((x) => x.clientId === self && x.teamId === id)) ?? [];
  if (added.some((id) => !mayList(t, access, id))) errors.teamIds = access.teamIds ? "Pick from the teams you run." : "One of those teams is gone. Pick again.";
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return row;
}

function checkProject(t: Tables, access: Access, input: ProjectInput, self?: string) {
  const errors: Fields = {};
  const client = t.clients.find((c) => c.id === input.clientId && c.orgId === access.org.id);
  if (!client) errors.clientId = "Pick the client this project is for.";
  else if (client.archivedAt && client.id !== t.projects.find((p) => p.id === self)?.clientId) errors.clientId = `${client.name} is archived. Restore it first.`;
  const row = {
    clientId: input.clientId,
    name: name(input.name, "project", errors),
    code: code(input.code, t.projects.filter((p) => p.orgId === access.org.id), self, "project", errors),
    billable: input.billable,
    keywords: list(input.keywords),
    ...(input.odooName && { odooName: input.odooName }),
  };
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return row;
}

export const validDate = (d: string) => {
  const at = Date.parse(d + "T00:00:00Z");
  return DATE.test(d) && !Number.isNaN(at) && new Date(at).toISOString().startsWith(d);
};

function checkDates(startsAt: string | undefined, endsAt: string | undefined) {
  const errors: Fields = {};
  const valid = validDate;
  if (startsAt && !valid(startsAt)) errors.startsAt = "Pick a start date.";
  if (endsAt && !valid(endsAt)) errors.endsAt = "Pick an end date.";
  if (startsAt && endsAt && !errors.startsAt && !errors.endsAt && endsAt < startsAt) errors.endsAt = "The end date is before the start date.";
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { startsAt: startsAt || null, endsAt: endsAt || null };
}

/** The checked row, cut to the fields this call was given, so two admins changing different fields don't overwrite each other. */
function given<T extends object>(row: T, changes: Partial<T>): Partial<T> {
  return Object.fromEntries(Object.entries(row).filter(([k]) => k in changes)) as Partial<T>;
}

/** A unique-code race that slipped past the check above still reads as the form error. */
async function codeConflict<T>(what: "client" | "project", codeValue: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
    if (cause?.code === "23505") throw new ValidationError({ code: `Another ${what} already uses ${codeValue}.` });
    throw e;
  }
}

export async function audit(tx: Tx, access: { org: { id: string }; member: { id: string } }, action: string, target: string, detail?: string) {
  await tx.insert(s.auditLog).values({ orgId: access.org.id, actorId: access.member.id, action, target, detail });
}

type Lock = "create" | "clients" | { memberId: string };

/** `locks` hold other writes of their kind back until this one is saved. One that needs two takes "create" first. */
export function asWriter<T>(session: Session, db: Db, fn: (tx: Tx, t: Tables, access: Access) => Promise<T>, ...locks: (Lock | undefined)[] | ["snapshot"]) {
  return asAdmin(db, session.memberId, async (tx) => {
    // Only owners can lock org or member rows for update. Serialize before reading the directory.
    for (const lock of locks) {
      if (!lock || lock === "snapshot") continue;
      const key = lock === "create" ? ":teams" : lock === "clients" ? ":clients" : `:teams:${lock.memberId}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(app_org_id()::text || ${key}, 0))`);
    }
    const t = await loadOrg(tx, session.memberId);
    const access = dashboardAccess(t, session);
    // Some writes go on to Odoo or the server's own connection, so support that's only looking stops here, not at the first insert.
    if (access.member.support) {
      const { rows: [now] } = await tx.execute<{ looking: boolean }>(sql`select current_setting('transaction_read_only') = 'on' as looking`);
      if (now!.looking) throw new AccessError(LOOKING);
    }
    return fn(tx, t, access);
  }, locks[0] === "snapshot" ? { isolationLevel: "repeatable read" } : undefined);
}

/** asWriter, for someone who may add clients. */
export const asEditor: typeof asWriter = (session, db, fn, ...locks) =>
  asWriter(session, db, (tx, t, access) => {
    requirePower(access, "add");
    return fn(tx, t, access);
  }, ...locks);

function findClient(t: Tables, access: Access, id: string) {
  const client = t.clients.find((c) => c.id === id && c.orgId === access.org.id);
  if (!client) throw new ValidationError({ form: "That client no longer exists." });
  return client;
}

function findProject(t: Tables, access: Access, id: string) {
  const project = t.projects.find((p) => p.id === id && p.orgId === access.org.id);
  if (!project) throw new ValidationError({ form: "That project no longer exists." });
  return project;
}

/** Lists a client under these teams. The ones this person doesn't run stay as they are. */
async function setClientTeams(tx: Tx, t: Tables, access: Access, clientId: string, teamIds: string[]) {
  const orgId = access.org.id;
  const mine = t.teams.filter((x) => mayList(t, access, x.id)).map((x) => x.id);
  if (mine.length) await tx.delete(s.clientTeams).where(and(eq(s.clientTeams.clientId, clientId), eq(s.clientTeams.orgId, orgId), inArray(s.clientTeams.teamId, mine)));
  const listed = teamIds.filter((id) => mine.includes(id));
  if (listed.length) await tx.insert(s.clientTeams).values(listed.map((teamId) => ({ orgId, clientId, teamId }))).onConflictDoNothing();
}

/** Adds one client inside a write that is already open, and to the loaded rows, so the next one sees its name and code. */
export async function addClient(tx: Tx, t: Tables, access: Access, input: ClientInput, detail?: string) {
  const row = { ...checkClient(t, access, input), orgId: access.org.id };
  const [{ id }] = await codeConflict("client", row.code, () => tx.insert(s.clients).values(row).returning({ id: s.clients.id })) as [{ id: string }];
  await setClientTeams(tx, t, access, id, input.teamIds ?? []);
  await audit(tx, access, "client.created", `client:${id}`, detail ?? (row.private ? "private on" : undefined));
  const client = { ...row, id };
  t.clients.push(client);
  return client;
}

export function createClient(session: Session, input: ClientInput, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => (await addClient(tx, t, access, input)).id);
}

/** Takes every team off these projects, for a client that's private now. People added by name stay, and so do everyone's hours. */
async function takeTeamsOff(tx: Tx, t: Tables, access: Access, projectIds: string[]) {
  await loadAssignments(tx, t, access.org.id);
  const off = t.assignments.filter((a) => a.teamId && projectIds.includes(a.projectId));
  for (const a of off) {
    // Row-level security leaves a team this person doesn't run where it is, and then the client can't be private.
    const { rowCount } = await tx.delete(s.assignments).where(and(eq(s.assignments.id, a.id), eq(s.assignments.orgId, access.org.id)));
    if (!rowCount) throw new ValidationError({ form: "A team you don’t run is on this client. Ask an owner to make this change." });
    await audit(tx, access, "assignment.removed", `project:${a.projectId}/${assignee(a)}`);
  }
  t.assignments = t.assignments.filter((a) => !off.includes(a));
}

/** addClient, for changes to one. */
export async function changeClient(tx: Tx, t: Tables, access: Access, id: string, changes: Partial<ClientInput>) {
  const client = findClient(t, access, id);
  const row = checkClient(t, access, { ...client, ...changes }, id);
  const set = given(row, changes);
  if (Object.keys(set).length) await codeConflict("client", row.code, () => tx.update(s.clients).set(set).where(and(eq(s.clients.id, id), eq(s.clients.orgId, access.org.id))));
  if (changes.teamIds) await setClientTeams(tx, t, access, id, changes.teamIds);
  if (row.private && !client.private) await takeTeamsOff(tx, t, access, t.projects.filter((p) => p.clientId === id).map((p) => p.id));
  await audit(tx, access, "client.updated", `client:${id}`, row.private !== !!client.private ? `private ${row.private ? "on" : "off"}` : undefined);
}

export function updateClient(session: Session, id: string, changes: Partial<ClientInput>, db: Db = appDb()) {
  return asEditor(session, db, (tx, t, access) => changeClient(tx, t, access, id, changes), "clients");
}

export function setClientArchived(session: Session, id: string, archived: boolean, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    findClient(t, access, id);
    await tx.update(s.clients).set({ archivedAt: archived ? new Date() : null }).where(and(eq(s.clients.id, id), eq(s.clients.orgId, access.org.id)));
    await audit(tx, access, archived ? "client.archived" : "client.restored", `client:${id}`);
  });
}

/** addClient, for a project. */
export async function addProject(tx: Tx, t: Tables, access: Access, input: ProjectInput, detail?: string) {
  const row = { ...checkProject(t, access, input), orgId: access.org.id };
  const [{ id }] = await codeConflict("project", row.code, () => tx.insert(s.projects).values(row).returning({ id: s.projects.id })) as [{ id: string }];
  await audit(tx, access, "project.created", `project:${id}`, detail);
  const project = { ...row, id };
  t.projects.push(project);
  return project;
}

export function createProject(session: Session, input: ProjectInput, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => (await addProject(tx, t, access, input)).id);
}

export function updateProject(session: Session, id: string, changes: Partial<ProjectInput>, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const project = findProject(t, access, id);
    const row = checkProject(t, access, { ...project, ...changes }, id);
    await codeConflict("project", row.code, () => tx.update(s.projects).set(given(row, changes)).where(and(eq(s.projects.id, id), eq(s.projects.orgId, access.org.id))));
    if (row.clientId !== project.clientId && findClient(t, access, row.clientId).private) await takeTeamsOff(tx, t, access, [id]);
    await audit(tx, access, "project.updated", `project:${id}`);
  }, "clients");
}

export function setProjectTask(session: Session, projectId: string, value: string, archive: boolean, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const project = findProject(t, access, projectId);
    if (project.archivedAt || findClient(t, access, project.clientId).archivedAt) {
      throw new ValidationError({ form: "Restore this client and project before changing tasks." });
    }
    const name = value.trim().replace(/\s+/g, " ");
    if (!name || name.length > 120 || name.includes("\0")) throw new ValidationError({ form: "Use 1 to 120 characters for the task name." });
    const orgId = access.org.id;
    const [task] = await tx.select().from(s.projectTasks).where(and(eq(s.projectTasks.orgId, orgId),
      eq(s.projectTasks.projectId, projectId), sql`lower(btrim(${s.projectTasks.name})) = lower(${name})`));
    if (archive && (!task || task.archivedAt)) throw new ValidationError({ form: "That task has already been removed." });
    if (task && !archive && !task.archivedAt) throw new ValidationError({ form: "This project already has that task." });
    const [changed] = task
      ? await tx.update(s.projectTasks).set({ archivedAt: archive ? new Date() : null }).where(eq(s.projectTasks.id, task.id)).returning()
      : await tx.insert(s.projectTasks).values({ orgId, projectId, name }).returning();
    if (!changed) throw new ValidationError({ form: "That task changed. Refresh the project and try again." });
    await audit(tx, access, "project.updated", `project:${projectId}`, `${archive ? "Removed" : "Added"} task ${changed.id}`);
    return changed.id;
  }, "clients");
}

export function setProjectArchived(session: Session, id: string, archived: boolean, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    findProject(t, access, id);
    await tx.update(s.projects).set({ archivedAt: archived ? new Date() : null }).where(and(eq(s.projects.id, id), eq(s.projects.orgId, access.org.id)));
    await audit(tx, access, archived ? "project.archived" : "project.restored", `project:${id}`);
  });
}

const assignee = (a: { memberId?: string | null; teamId?: string | null }) => (a.teamId ? `team:${a.teamId}` : `member:${a.memberId}`);

export function assign(session: Session, input: AssignmentInput, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const project = findProject(t, access, input.projectId);
    if (project.archivedAt) throw new ValidationError({ form: `${project.name} is archived. Restore it to assign people.` });
    if (!input.memberId === !input.teamId) throw new ValidationError({ who: "Pick a person or a team." });
    requireAssignee(t, access, input, true);
    const dates = checkDates(input.startsAt, input.endsAt);
    const who = { memberId: input.memberId ?? null, teamId: input.teamId ?? null };
    const [{ id }] = (await tx.insert(s.assignments).values({ orgId: access.org.id, projectId: project.id, ...who, ...dates }).returning({ id: s.assignments.id })) as [{ id: string }];
    await audit(tx, access, "assignment.created", `project:${project.id}/${assignee(who)}`);
    return id;
  }, "clients");
}

/** Puts a person or a team on every open project of a client they aren't on yet. */
export function putOnClient(session: Session, clientId: string, who: { memberId?: string; teamId?: string }, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const client = findClient(t, access, clientId);
    if (!who.memberId === !who.teamId) throw new ValidationError({ who: "Pick a person or a team." });
    requireAssignee(t, access, who, true);
    await loadAssignments(tx, t, access.org.id);
    const open = t.projects.filter((p) => p.clientId === clientId && !p.archivedAt);
    if (client.archivedAt || !open.length) throw new ValidationError({ form: `Add a project to ${client.name} first, so there’s something to put hours on.` });
    for (const p of open) {
      if (t.assignments.some((a) => a.projectId === p.id && assignee(a) === assignee(who) && !a.startsAt && !a.endsAt)) continue;
      await tx.insert(s.assignments).values({ orgId: access.org.id, projectId: p.id, memberId: who.memberId ?? null, teamId: who.teamId ?? null });
      await audit(tx, access, "assignment.created", `project:${p.id}/${assignee(who)}`);
    }
  }, "clients");
}

/** The teams a client is for: the ones it's listed under that this person runs. Under none, it waits for someone to pick, unless it's the firm's own work, which is for every team. */
export function teamsFor(t: Tables, access: Access, clientId?: string) {
  const listed = t.clientTeams.flatMap((x) => (x.clientId === clientId ? [x.teamId] : []));
  const known = access.org.setup?.ownWork;
  const own = t.clients.some((c) => c.id === clientId && !c.billable && (!known || c.id === known));
  return (listed.length || !own ? listed : t.teams.map((x) => x.id)).filter((id) => mayList(t, access, id));
}

/**
 * Puts a client's teams on its open projects that have nobody yet, because staff only see and fill in projects they're on.
 * `joining` teams go on every open project. A private client waits for people to be added.
 * Needs loadAssignments first.
 */
export async function putTeamsOn(tx: Tx, t: Tables, access: Access, client: { id: string; private?: boolean }, joining: string[] = [], only?: Set<string>) {
  if (client.private) return;
  const teams = teamsFor(t, access, client.id);
  for (const p of t.projects.filter((x) => x.clientId === client.id && !x.archivedAt && (!only || only.has(x.id)))) {
    const on = t.assignments.filter((a) => a.projectId === p.id);
    for (const teamId of on.length ? joining.filter((id) => mayList(t, access, id) && !on.some((a) => a.teamId === id)) : teams) {
      const [{ id }] = (await tx.insert(s.assignments).values({ orgId: access.org.id, projectId: p.id, teamId }).returning({ id: s.assignments.id })) as [{ id: string }];
      t.assignments.push({ id, orgId: access.org.id, projectId: p.id, teamId });
      await audit(tx, access, "assignment.created", `project:${p.id}/team:${teamId}`);
    }
  }
}

/** Takes a person or a team off all of a client's projects. Their hours stay. */
export function takeOffClient(session: Session, clientId: string, who: { memberId?: string; teamId?: string }, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    findClient(t, access, clientId);
    if (!who.memberId === !who.teamId) throw new ValidationError({ who: "Pick a person or a team." });
    requireAssignee(t, access, who, false);
    await loadAssignments(tx, t, access.org.id);
    const own = new Set(t.projects.filter((p) => p.clientId === clientId).map((p) => p.id));
    for (const a of t.assignments.filter((x) => own.has(x.projectId) && assignee(x) === assignee(who))) {
      await tx.delete(s.assignments).where(and(eq(s.assignments.id, a.id), eq(s.assignments.orgId, access.org.id)));
      await audit(tx, access, "assignment.removed", `project:${a.projectId}/${assignee(a)}`);
    }
  }, "clients");
}

async function findAssignment(tx: Tx, t: Tables, access: Access, id: string) {
  await loadAssignments(tx, t, access.org.id);
  const a = t.assignments.find((x) => x.id === id);
  if (!a) throw new ValidationError({ form: "That assignment no longer exists." });
  requireAssignee(t, access, a, false);
  return a;
}

export function updateAssignment(session: Session, id: string, input: { startsAt?: string; endsAt?: string }, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const a = await findAssignment(tx, t, access, id);
    await tx.update(s.assignments).set(checkDates(input.startsAt, input.endsAt)).where(and(eq(s.assignments.id, id), eq(s.assignments.orgId, access.org.id)));
    await audit(tx, access, "assignment.updated", `project:${a.projectId}/${assignee(a)}`);
  });
}

export function unassign(session: Session, id: string, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const a = await findAssignment(tx, t, access, id);
    await tx.delete(s.assignments).where(and(eq(s.assignments.id, id), eq(s.assignments.orgId, access.org.id)));
    await audit(tx, access, "assignment.removed", `project:${a.projectId}/${assignee(a)}`);
  });
}
