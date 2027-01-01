import { and, eq, inArray } from "drizzle-orm";
import { clientTones } from "../colors";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import { loadAssignments, loadOrg } from "../db/store";
import { alike, finds, nameKey } from "../domain/alike";
import { madeCode } from "../domain/lists";
import { TEAM_STEPS, type Client, type Tables, type Team, type TeamStep } from "../domain/model";
import { roleNameOf, roleOf } from "../domain/roles";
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

/** What's left for a director to do, or null for anyone without a team of their own to set up. */
export async function teamSetupOf(tx: Tx, t: Tables, access: Access) {
  const team = ownTeam(t, access);
  if (!team) return null;
  const { done, added } = await saved(tx, access);
  const tone = clientTones(t.clients.filter((c) => !c.archivedAt));
  const inTeam = (id: string) => t.teamMembers.some((r) => r.memberId === id && r.teamId === team.id);
  return {
    team: team.name,
    firm: access.org.shortName,
    begun: done.length > 0 || Object.keys(added).length > 0,
    left: TEAM_STEPS.filter((x) => !done.includes(x)),
    clients: t.clients
      .filter((c) => !c.private && !c.archivedAt && t.clientTeams.some((x) => x.clientId === c.id && x.teamId === team.id))
      .map((c) => ({ id: c.id, name: c.name, projects: projectNames(t, c.id), added: c.id in added, tone: tone(c.id) }))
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

/** A client someone can find. `teams` are the ones it's in, and one that's in none can be added. */
export type Found = { key: string; name: string; project?: string; odoo?: boolean; teams: string[]; removed?: boolean };
type Known = Found & { names: string[]; person?: boolean; unsure?: boolean; partner?: number; projectOdooName?: string | null };

/** As alike as "Bolton Estates" and "Balaton Estates Ltd": near enough to ask first. */
const CLOSE = 0.75;
/** Most of a person's name. */
const MOST = 0.65;
const ODOO = "odoo:";

/**
 * Every client this director may be told about: the firm's, then the companies in Odoo it doesn't have yet. A private client isn't here, and
 * neither is a company in Odoo that could be one, so looking for it ends the same way as looking for a name nobody has heard of.
 */
function known(t: Tables, access: Access, { added }: Saved, rows: OdooClient[]): Known[] {
  const { org } = access;
  const firm = t.clients.filter((c) => c.orgId === org.id);
  const secret = firm.filter((c) => c.private);
  const hidden = (c: Client) => !!c.private || c.id === org.setup?.ownWork || isOwnWork(t, c);
  const byName = new Map<string, Client[]>();
  for (const c of firm) for (const key of new Set([c.name, ...c.aliases].map(nameKey))) if (key) byName.set(key, [...(byName.get(key) ?? []), c]);
  const companies = new Map<number, OdooClient[]>();
  for (const r of rows) companies.set(r.shownAs, [...(companies.get(r.shownAs) ?? []), r]);

  const alsoCalled = new Map<string, string[]>();
  const out: Known[] = [];
  for (const [id, records] of companies) {
    const held = [...new Set(records.flatMap((r) => [...firm.filter((c) => c.odooPartnerId === r.odooId), ...(byName.get(nameKey(r.name)) ?? [])]))];
    const names = records.map((r) => r.name);
    if (held.some(hidden) || secret.some((c) => names.some((name) => alike(name, c.name) >= CLOSE))) continue;
    for (const c of held) alsoCalled.set(c.id, [...(alsoCalled.get(c.id) ?? []), ...names]);
    if (held.length) continue;
    const shown = records.find((r) => r.odooId === id) ?? records[0]!;
    out.push({
      key: `${ODOO}${shown.odooId}`, name: shown.name, project: shown.projectName ?? undefined, odoo: true, teams: [],
      names, person: records.every((r) => r.maybePerson), unsure: !records.some((r) => r.isClient), partner: shown.odooId, projectOdooName: shown.projectOdooName,
    });
  }
  for (const c of firm) {
    if (hidden(c)) continue;
    const teams = t.teams.filter((x) => !x.leadId && t.clientTeams.some((r) => r.clientId === c.id && r.teamId === x.id)).map((x) => x.name).sort((a, b) => a.localeCompare(b));
    // One this director added and then removed can be added again.
    const back = !!c.archivedAt && c.id in added;
    out.push({
      key: c.id, name: c.name, project: projectNames(t, c.id).join(", ") || undefined, teams: back ? [] : teams, ...(c.archivedAt && !back && { removed: true }),
      names: [c.name, ...c.aliases, c.code, ...(alsoCalled.get(c.id) ?? [])],
    });
  }
  return out;
}

const shownOf = ({ key, name, project, odoo, teams, removed }: Known): Found => ({ key, name, teams, ...(project && { project }), ...(odoo && { odoo }), ...(removed && { removed }) });
const best = (names: string[], fit: (name: string) => number) => Math.max(...names.map(fit));
const most = 6;

/** The clients that match what's typed, the likeliest first. */
function matches(all: Known[], q: string) {
  const fit = all
    .map((c) => ({ c, fit: best(c.names, (x) => finds(q, x)) }))
    .filter((x) => x.fit >= 0.6 && (!x.c.person || best(x.c.names, (n) => alike(q, n)) >= MOST))
    .map((x) => ({ ...x, rank: x.fit - (x.c.unsure ? 0.15 : 0) }))
    .sort((a, b) => b.rank - a.rank || a.c.name.localeCompare(b.c.name));
  const top = Math.max(...fit.map((x) => x.fit));
  return fit.filter((x) => x.fit >= top - 0.25).slice(0, most).map((x) => x.c);
}

/** The client a new name may already be. `same` when it's that name, whatever its capitals or ending. */
function already(all: Known[], name: string) {
  const exact = all.find((c) => c.names.some((x) => nameKey(x) === nameKey(name)));
  if (exact) return { client: exact, same: true };
  const near = all
    .map((c) => ({ c, like: best(c.names, (x) => alike(name, x)), part: c.person ? 0 : best(c.names, (x) => finds(name, x)) }))
    .filter((x) => x.like >= (x.c.person ? MOST : CLOSE) || x.part >= 0.9)
    .sort((a, b) => Math.max(b.like, b.part) - Math.max(a.like, a.part))[0];
  return near && { client: near.c, same: false };
}

async function open(tx: Tx, t: Tables, access: Access) {
  const team = ownTeam(t, access);
  if (!team) throw new AccessError("You don’t have a team to set up");
  const now = await saved(tx, access);
  const rows = await tx.select().from(s.odooClients).where(eq(s.odooClients.orgId, access.org.id));
  return { team, now, all: known(t, access, now, rows) };
}

const typed = (q: string) => q.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, 120);

/** What a director sees as they type. `near` is what a new client of that name may already be, and there's nothing to create when it's `same`. */
export function findClients(session: Session, q: string, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const { all } = await open(tx, t, dashboardAccess(t, session));
    const name = typed(q);
    if (nameKey(name).length < 2) return { found: [], create: false };
    const was = already(all, name);
    const found = matches(all, name);
    if (was && !found.includes(was.client)) found.unshift(was.client);
    return { found: found.map(shownOf), create: !was?.same, ...(was && !was.same && { near: shownOf(was.client) }) };
  });
}

export type Search = Awaited<ReturnType<typeof findClients>>;

const where = (c: Found) => (c.removed ? `${c.name} was removed.` : `${c.name} is in ${c.teams.join(" and ")}.`);

/**
 * Puts a client in the director's team: one they found, by its key, or a new one, by its name. A new one that's close to a client they could
 * have found isn't made until they say it's another (`sure`). Each has a project with the team on it, so there's somewhere to put hours.
 */
export function addToTeam(session: Session, what: { key: string } | { name: string; sure?: boolean }, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access): Promise<{ id: string } | { near: Found }> => {
    const { team, now, all } = await open(tx, t, access);
    let pick: Known | undefined;
    let name = "";
    if ("key" in what) {
      pick = all.find((c) => c.key === what.key);
      if (!pick) throw new ValidationError({ form: "That client isn’t there any more. Search again." });
      if (pick.removed || pick.teams.length) throw new ValidationError({ form: where(pick) });
      name = pick.name;
    } else {
      name = typed(what.name);
      if (nameKey(name).length < 2) throw new ValidationError({ name: "Enter the client’s name." });
      const was = already(all, name);
      if (was && (was.same || !what.sure)) return { near: shownOf(was.client) };
    }
    await loadAssignments(tx, t, access.org.id);
    const had = pick && !pick.odoo ? t.clients.find((c) => c.id === pick.key)! : undefined;
    if (had?.archivedAt) {
      await tx.update(s.clients).set({ archivedAt: null }).where(and(eq(s.clients.id, had.id), eq(s.clients.orgId, access.org.id)));
      await audit(tx, access, "client.restored", `client:${had.id}`);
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
    await putTeamsOn(tx, t, access, client, [team.id]);
    await save(tx, access, { ...now, added: { ...now.added, [client.id]: had ? "picked" : "new" } });
    return { id: client.id };
  }, "clients");
}

/** Takes back a client the director added here. One that was new leaves the firm's lists, and one the firm had goes back to having no team. */
export function takeBack(session: Session, clientId: string, db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const { team, now } = await open(tx, t, access);
    const client = t.clients.find((c) => c.id === clientId && !c.private);
    const how = now.added[clientId];
    if (!client || !how) throw new ValidationError({ form: "You can only remove clients you added." });
    const orgId = access.org.id;
    const others = t.teams.filter((x) => x.id !== team.id && t.clientTeams.some((r) => r.clientId === clientId && r.teamId === x.id)).map((x) => x.name);
    if (others.length) throw new ValidationError({ form: `${client.name} is in ${others.join(" and ")} too.` });
    if (how === "new") {
      await tx.update(s.clients).set({ archivedAt: new Date() }).where(and(eq(s.clients.id, clientId), eq(s.clients.orgId, orgId)));
      return audit(tx, access, "client.archived", `client:${clientId}`);
    }
    const projects = t.projects.filter((p) => p.clientId === clientId).map((p) => p.id);
    await tx.delete(s.clientTeams).where(and(eq(s.clientTeams.orgId, orgId), eq(s.clientTeams.clientId, clientId), eq(s.clientTeams.teamId, team.id)));
    const off = projects.length ? await tx.delete(s.assignments).where(and(eq(s.assignments.orgId, orgId), eq(s.assignments.teamId, team.id), inArray(s.assignments.projectId, projects))).returning({ projectId: s.assignments.projectId }) : [];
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
