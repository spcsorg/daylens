import { and, eq, inArray, sql } from "drizzle-orm";
import { clientTones } from "../colors";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import { loadAssignments, loadOrg } from "../db/store";
import { alike, finds, nameKey, within } from "../domain/alike";
import { madeCode } from "../domain/lists";
import { TEAM_STEPS, type AddedClient, type Client, type Tables, type Team, type TeamStep } from "../domain/model";
import { roleNameOf, roleOf } from "../domain/roles";
import { localDate } from "../domain/time";
import { AccessError, dashboardAccess, mayList, type Access, type Session } from "./access";
import { addClient, addProject, asEditor, audit, putTeamsOn, ValidationError } from "./catalog";
import { codes, DEFAULT_PROJECT, freeCode, isOwnWork } from "./setup";

/** A director sets up their own team: they check its clients and people, and add the clients that are missing. Nothing here changes what the firm's owner chose. */

type Saved = Pick<typeof s.teamSetups.$inferSelect, "done" | "added">;
type OdooClient = typeof s.odooClients.$inferSelect;

/** The team someone runs and works in, or the one they were given. None for the owner, who sets up the whole firm, or for anyone who can't add clients. */
function ownTeam(t: Tables, access: Access): Team | undefined {
  const { org, member } = access;
  const ready = TEAM_STEPS.every((x) => org.setup?.done.includes(x));
  if (!ready || member.role !== "admin" || member.hr || member.support || !access.can.add) return;
  const runs = t.teams.filter((x) => mayList(t, access, x.id)).sort((a, b) => a.name.localeCompare(b.name));
  return runs.find((x) => t.teamMembers.some((r) => r.memberId === member.id && r.teamId === x.id)) ?? (access.teamIds ? runs[0] : undefined);
}

async function saved(tx: Tx, access: Access): Promise<Saved> {
  const [row] = await tx.select({ done: s.teamSetups.done, added: s.teamSetups.added }).from(s.teamSetups).where(eq(s.teamSetups.memberId, access.member.id));
  return row ?? { done: [], added: {} };
}

const save = (tx: Tx, access: Access, now: Saved) =>
  tx.insert(s.teamSetups).values({ memberId: access.member.id, orgId: access.org.id, ...now }).onConflictDoUpdate({ target: s.teamSetups.memberId, set: now });

const projectNames = (t: Tables, clientId: string) => t.projects.filter((p) => p.clientId === clientId && !p.archivedAt).map((p) => p.name).sort((a, b) => a.localeCompare(b));

/** The firm's own work, which everyone is on. */
const isFirms = (t: Tables, access: Access, c: Client) => (access.org.setup?.ownWork ? c.id === access.org.setup.ownWork : isOwnWork(t, c));

/** The teams a client belongs to: the ones it's listed under, and the ones on a project of it. A lead's own people count as their team. Needs loadAssignments. */
function teamsOf(t: Tables, access: Access, clientId: string) {
  const today = localDate(Date.now(), access.org.policy.timeZone);
  const open = new Set(t.projects.filter((p) => p.clientId === clientId && !p.archivedAt).map((p) => p.id));
  const ids = new Set(t.clientTeams.flatMap((x) => (x.clientId === clientId ? [x.teamId] : [])));
  for (const a of t.assignments) if (a.teamId && open.has(a.projectId) && !(a.endsAt && a.endsAt < today)) ids.add(a.teamId);
  return new Set(t.teams.filter((x) => ids.has(x.id)).map((x) => (x.leadId ? x.departmentId! : x.id)));
}

/** Whether a client this director made is still as they made it: only their team is on it, with its one project, and nobody has time on it. */
async function untouched(tx: Tx, t: Tables, access: Access, team: Team, client: Client, how: AddedClient) {
  const projects = t.projects.filter((p) => p.clientId === client.id);
  const on = t.assignments.filter((a) => projects.some((p) => p.id === a.projectId));
  if (projects.length !== 1 || on.some((a) => !how.on.includes(a.id)) || [...teamsOf(t, access, client.id)].some((id) => id !== team.id)) return false;
  const { rows } = await tx.execute<{ used: boolean }>(sql`select app_client_used(${client.id}) as used`);
  return !rows[0]!.used;
}

/** What's left for a director to do, or null for anyone without a team of their own to set up. */
export async function teamSetupOf(tx: Tx, t: Tables, access: Access) {
  const team = ownTeam(t, access);
  if (!team) return null;
  const { done, added } = await saved(tx, access);
  await loadAssignments(tx, t, access.org.id);
  const theirs = t.clients.filter((c) => c.orgId === access.org.id && !c.private && !c.archivedAt && !isFirms(t, access, c) && teamsOf(t, access, c.id).has(team.id));
  const removable = new Set<string>();
  for (const c of theirs) {
    const how = added[c.id];
    if (how && !how.removed && (!how.new || (await untouched(tx, t, access, team, c, how)))) removable.add(c.id);
  }
  const tone = clientTones(t.clients.filter((c) => !c.archivedAt));
  const inTeam = (id: string) => t.teamMembers.some((r) => r.memberId === id && r.teamId === team.id);
  return {
    team: team.name,
    firm: access.org.shortName,
    left: TEAM_STEPS.filter((x) => !done.includes(x)),
    clients: theirs
      .map((c) => ({ id: c.id, name: c.name, projects: projectNames(t, c.id), added: !!added[c.id], removable: removable.has(c.id), tone: tone(c.id) }))
      .sort((a, b) => Number(b.added) - Number(a.added) || a.name.localeCompare(b.name)),
    people: t.members
      .filter((m) => m.status === "active" && inTeam(m.id))
      .map((m) => ({ id: m.id, name: m.name, email: m.email, role: roleOf(t, m) === "staff" ? null : roleNameOf(t, m), you: m.id === access.member.id }))
      .sort((a, b) => Number(b.you) - Number(a.you) || a.name.localeCompare(b.name)),
  };
}

export type TeamSetup = NonNullable<Awaited<ReturnType<typeof teamSetupOf>>>;

export function getTeamSetup(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const member = t.members.find((m) => m.id === session.memberId);
    if (member?.role !== "admin" || !t.accessGrants.some((g) => g.memberId === member.id)) return null;
    return teamSetupOf(tx, t, dashboardAccess(t, session));
  });
}

/** A client someone can find. `teams` are the ones it's in, `everyone` is the firm's own work, and one that's neither can be added. */
export type Found = { key: string; name: string; project?: string; odoo?: boolean; teams: string[]; everyone?: boolean; removed?: boolean };
type Known = Found & { names: string[]; code?: string; person?: boolean; unsure?: boolean; partner?: number; projectOdooName?: string | null };

/** As alike as "Bolton Estates" and "Balaton Estates Ltd": near enough to ask first. */
const CLOSE = 0.75;
/** Most of a person's name. */
const MOST = 0.65;
const ODOO = "odoo:";

/** Near enough to be one company: spelled alike, or one name inside the other. */
const nearly = (a: string, b: string) => alike(a, b) >= CLOSE || within(a, b) || within(b, a);

/**
 * Every client this director may be told about: the firm's, then the companies in Odoo it doesn't have yet. A private client isn't here, and
 * neither is a company in Odoo that could be one, so looking for it ends the same way as looking for a name nobody has heard of.
 */
function known(t: Tables, access: Access, team: Team, { added }: Saved, rows: OdooClient[]) {
  const { org } = access;
  const firm = t.clients.filter((c) => c.orgId === org.id);
  const secret = firm.filter((c) => c.private);
  const byName = new Map<string, Client[]>();
  for (const c of firm) for (const key of new Set([c.name, ...c.aliases].map(nameKey))) if (key) byName.set(key, [...(byName.get(key) ?? []), c]);
  const companies = new Map<number, OdooClient[]>();
  for (const r of rows) companies.set(r.shownAs, [...(companies.get(r.shownAs) ?? []), r]);

  const alsoCalled = new Map<string, string[]>();
  const out: Known[] = [];
  for (const [id, records] of companies) {
    const held = [...new Set(records.flatMap((r) => [...firm.filter((c) => c.odooPartnerId === r.odooId), ...(byName.get(nameKey(r.name)) ?? [])]))];
    const names = records.map((r) => r.name);
    if (held.some((c) => c.private)) continue;
    for (const c of held) alsoCalled.set(c.id, [...(alsoCalled.get(c.id) ?? []), ...names]);
    if (held.length) continue;
    const shown = records.find((r) => r.odooId === id) ?? records[0]!;
    out.push({
      key: `${ODOO}${shown.odooId}`, name: shown.name, project: shown.projectName ?? undefined, odoo: true, teams: [],
      names, person: records.every((r) => r.maybePerson), unsure: !records.some((r) => r.isClient), partner: shown.odooId, projectOdooName: shown.projectOdooName,
    });
  }
  for (const c of firm) {
    if (c.private) continue;
    const ids = teamsOf(t, access, c.id);
    // One this director added and then removed can be added again, while nobody has touched it since.
    const back = !!c.archivedAt && c.archivedAt === added[c.id]?.removed && ids.size === 1 && ids.has(team.id);
    out.push({
      key: c.id, name: c.name, project: projectNames(t, c.id).join(", ") || undefined,
      teams: back ? [] : t.teams.filter((x) => ids.has(x.id)).map((x) => x.name).sort((a, b) => a.localeCompare(b)),
      ...(isFirms(t, access, c) && { everyone: true }), ...(c.archivedAt && !back && { removed: true }),
      names: [c.name, ...c.aliases, ...(alsoCalled.get(c.id) ?? [])], code: c.code,
    });
  }
  /** Comparing is slow, so it's asked only about a company that's about to be shown. */
  const shows = (c: Known) => !c.odoo || !secret.some((x) => [x.name, ...x.aliases].some((a) => c.names.some((b) => nearly(a, b))));
  return { all: out, shows };
}
type Clients = ReturnType<typeof known>;

const shownOf = ({ key, name, project, odoo, teams, everyone, removed }: Known): Found => ({ key, name, teams, ...(project && { project }), ...(odoo && { odoo }), ...(everyone && { everyone }), ...(removed && { removed }) });
const best = (names: string[], fit: (name: string) => number) => Math.max(...names.map(fit));
const most = 6;

/** The clients that match what's typed, the likeliest first. */
function matches({ all, shows }: Clients, q: string) {
  const fit = all
    .map((c) => ({ c, fit: best(c.code ? [...c.names, c.code] : c.names, (x) => finds(q, x)) }))
    .filter((x) => x.fit >= 0.6 && (!x.c.person || best(x.c.names, (n) => alike(q, n)) >= MOST))
    .map((x) => ({ ...x, rank: x.fit - (x.c.unsure ? 0.15 : 0) }))
    .sort((a, b) => b.rank - a.rank || a.c.name.localeCompare(b.c.name))
    .slice(0, 5 * most)
    .filter((x) => shows(x.c));
  const top = Math.max(...fit.map((x) => x.fit));
  return fit.filter((x) => x.fit >= top - 0.25).slice(0, most).map((x) => x.c);
}

/** The client a new name may already be. `same` when it's that name, whatever its capitals or ending. */
function already({ all, shows }: Clients, name: string) {
  const exact = all.find((c) => c.names.some((x) => nameKey(x) === nameKey(name)) && shows(c));
  if (exact) return { client: exact, same: true };
  const near = all
    .map((c) => ({ c, like: best(c.names, (x) => alike(name, x)), part: c.person ? 0 : best(c.names, (x) => Math.max(finds(name, x), within(x, name) ? 0.9 : 0)) }))
    .filter((x) => x.like >= (x.c.person ? MOST : CLOSE) || x.part >= 0.9)
    .sort((a, b) => Math.max(b.like, b.part) - Math.max(a.like, a.part))
    .find((x) => shows(x.c));
  return near && { client: near.c, same: false };
}

async function open(tx: Tx, t: Tables, access: Access) {
  const team = ownTeam(t, access);
  if (!team) throw new AccessError("You don’t have a team to set up");
  const now = await saved(tx, access);
  await loadAssignments(tx, t, access.org.id);
  const rows = await tx.select().from(s.odooClients).where(eq(s.odooClients.orgId, access.org.id));
  return { team, now, clients: known(t, access, team, now, rows) };
}

const typed = (q: string) => q.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, 120);

/** What a director sees as they type. `near` is what a new client of that name may already be, and there's nothing to create when it's `same`. */
export function findClients(session: Session, q: string, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const { clients } = await open(tx, t, dashboardAccess(t, session));
    const name = typed(q);
    if (nameKey(name).length < 2) return { found: [], create: false };
    const was = already(clients, name);
    const found = matches(clients, name);
    if (was && !found.includes(was.client)) found.unshift(was.client);
    return { found: found.map(shownOf), create: !was?.same, ...(was && !was.same && { near: shownOf(was.client) }) };
  });
}

export type Search = Awaited<ReturnType<typeof findClients>>;

const where = (c: Found) => (c.removed ? `${c.name} was removed.` : `${c.name} is in ${c.everyone ? "every team" : c.teams.join(" and ")}.`);

/**
 * Puts a client in the director's team: one they found, by its key, or a new one, by its name. One that's new to the firm and close to a client
 * they could have found isn't made until they say it's another (`sure`). Each has a project with the team on it, so there's somewhere to put hours.
 */
export function addToTeam(session: Session, what: ({ key: string } | { name: string }) & { sure?: boolean }, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access): Promise<{ id: string } | { near: Found }> => {
    const { team, now, clients } = await open(tx, t, access);
    let pick: Known | undefined;
    let name = "";
    if ("key" in what) {
      pick = clients.all.find((c) => c.key === what.key);
      if (!pick || !clients.shows(pick)) throw new ValidationError({ form: "That client isn’t there any more. Search again." });
      if (pick.removed || pick.everyone || pick.teams.length) throw new ValidationError({ form: where(pick) });
      if (pick.odoo && !what.sure) {
        // The other companies in Odoo were there to pick. What may be this one is a client the firm has.
        const firms = { ...clients, all: clients.all.filter((c) => !c.odoo) };
        const was = pick.names.map((x) => already(firms, x)).find((x) => x);
        if (was) return { near: shownOf(was.client) };
      }
      name = pick.name;
    } else {
      name = typed(what.name);
      if (nameKey(name).length < 2) throw new ValidationError({ name: "Enter the client’s name." });
      const was = already(clients, name);
      if (was && (was.same || !what.sure)) return { near: shownOf(was.client) };
    }
    const had = pick && !pick.odoo ? t.clients.find((c) => c.id === pick.key)! : undefined;
    if (had?.archivedAt) {
      await tx.update(s.clients).set({ archivedAt: null }).where(and(eq(s.clients.id, had.id), eq(s.clients.orgId, access.org.id)));
      await audit(tx, access, "client.restored", `client:${had.id}`);
      const { new: made, on } = now.added[had.id]!;
      await save(tx, access, { ...now, added: { ...now.added, [had.id]: { new: made, on } } });
      return { id: had.id };
    }
    const client = had ?? await addClient(tx, t, access, { name, code: madeCode(name, t.clients.map((c) => c.code)), billable: true, aliases: [], domains: [], emailDomains: [], teamIds: [team.id] });
    const row = { orgId: access.org.id, clientId: client.id, teamId: team.id };
    if (had) {
      await tx.insert(s.clientTeams).values(row);
      await audit(tx, access, "client.updated", `client:${client.id}`);
    } else if (pick?.partner) await tx.update(s.clients).set({ odooPartnerId: pick.partner }).where(and(eq(s.clients.id, client.id), eq(s.clients.orgId, access.org.id)));
    t.clientTeams.push(row);
    if (!t.projects.some((p) => p.clientId === client.id && !p.archivedAt)) {
      const title = (pick?.odoo && pick.project) || DEFAULT_PROJECT;
      await addProject(tx, t, access, {
        clientId: client.id, name: title, code: freeCode(`${client.code} ${title}`, codes(t.projects)), billable: client.billable, keywords: [],
        ...(pick?.odoo && pick.projectOdooName && { odooName: pick.projectOdooName }),
      });
    }
    const before = new Set(t.assignments.map((a) => a.id));
    await putTeamsOn(tx, t, access, client, [team.id]);
    const on = t.assignments.filter((a) => !before.has(a.id)).map((a) => a.id);
    await save(tx, access, { ...now, added: { ...now.added, [client.id]: { ...(!had && { new: true }), on } } });
    return { id: client.id };
  }, "clients");
}

/** Takes back a client the director added here. One that was new leaves the firm's lists, unless it's in use by now. One the firm had goes back to how it was. */
export function takeBack(session: Session, clientId: string, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const { team, now } = await open(tx, t, access);
    const client = t.clients.find((c) => c.id === clientId && !c.private);
    const how = now.added[clientId];
    if (!client || !how || how.removed) throw new ValidationError({ form: "You can only remove clients you added." });
    const orgId = access.org.id;
    if (how.new) {
      if (!(await untouched(tx, t, access, team, client, how))) throw new ValidationError({ form: `${client.name} is in use, so it can’t be removed here.` });
      const at = new Date();
      await tx.update(s.clients).set({ archivedAt: at }).where(and(eq(s.clients.id, clientId), eq(s.clients.orgId, orgId)));
      await save(tx, access, { ...now, added: { ...now.added, [clientId]: { ...how, removed: at.getTime() } } });
      return audit(tx, access, "client.archived", `client:${clientId}`);
    }
    await tx.delete(s.clientTeams).where(and(eq(s.clientTeams.orgId, orgId), eq(s.clientTeams.clientId, clientId), eq(s.clientTeams.teamId, team.id)));
    const off = how.on.length ? await tx.delete(s.assignments).where(and(eq(s.assignments.orgId, orgId), eq(s.assignments.teamId, team.id), inArray(s.assignments.id, how.on))).returning({ projectId: s.assignments.projectId }) : [];
    for (const { projectId } of off) await audit(tx, access, "assignment.removed", `project:${projectId}/team:${team.id}`);
    await audit(tx, access, "client.updated", `client:${clientId}`);
    await save(tx, access, { ...now, added: Object.fromEntries(Object.entries(now.added).filter(([id]) => id !== clientId)) });
  }, "clients");
}

export function finishTeamStep(session: Session, step: TeamStep, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const { now } = await open(tx, t, access);
    if (!now.done.includes(step)) await save(tx, access, { ...now, done: [...now.done, step] });
  }, "clients");
}
