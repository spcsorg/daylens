import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import { loadAssignments, loadOrg } from "../db/store";
import { projectsCalled } from "../domain/lists";
import type { Tables } from "../domain/model";
import { dashboardAccess, requireAssignee, requirePower, type Access, type Session } from "./access";
import { addClient, addProject, asEditor, audit, teamsFor, ValidationError } from "./catalog";

/**
 * What Claude can read and send, and the list a person then checks. Claude sees team and client names and nothing else, and
 * what it sends waits in waiting_clients: only the person it was sent for turns it into clients, in Daylens.
 */

/** The most clients in one list, and the most that can wait for one person. */
export const LIST_MOST = 100;
export const WAITING_MOST = 200;
/** The most client names Claude is given at once. */
const NAMES_MOST = 1000;
const NAME_MOST = 120;
/** The project a client gets when it came without one, since hours and teams go on projects, not on clients. */
export const FIRST_PROJECT = "Client work";

const key = (name: string) => name.toLowerCase();

/** The teams this person can add to a project: every team, or the ones whose people they see. */
const teamsOf = (t: Tables, access: Access) => t.teams.filter((x) => x.orgId === access.org.id && (!access.teamIds || access.teamIds.includes(x.id)));

/** The clients whose names this person sees in Daylens. */
const clientsOf = (t: Tables, access: Access) => t.clients.filter((c) => c.orgId === access.org.id);

const findClient = (t: Tables, access: Access, name: string) => clientsOf(t, access).find((c) => [c.name, ...c.aliases].some((x) => key(x) === key(name)));
const findProject = (t: Tables, clientId: string, name: string) => projectsCalled(t.projects.filter((p) => p.clientId === clientId), name)[0];

/**
 * What adding a waiting row makes: its project, and the teams that go on it. Without a team the client is for the same teams as one added in setup,
 * unless someone is on that project already. A private client gets no team, not even one the row names. Needs loadAssignments, and never looks at the other rows, so what a person was shown is what Add makes.
 */
function planOf(t: Tables, access: Access, row: { name: string; project: string; teamId: string | null }) {
  const client = findClient(t, access, row.name);
  const open = t.projects.some((p) => p.clientId === client?.id && !p.archivedAt);
  if (client?.private) return { name: row.project || (open ? null : FIRST_PROJECT), teamIds: [] };
  const name = row.project || (row.teamId || !open ? FIRST_PROJECT : null);
  if (row.teamId) return { name, teamIds: [row.teamId] };
  const project = client && name && findProject(t, client.id, name);
  const taken = !!project && t.assignments.some((a) => a.projectId === project.id);
  return { name, teamIds: name && !taken ? teamsFor(t, access, client?.id) : [] };
}

const read = <T>(session: Session, db: Db, fn: (t: Tables, access: Access, tx: Tx) => T | Promise<T>) =>
  asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = dashboardAccess(t, session);
    requirePower(access, "add");
    return fn(t, access, tx);
  });

export function listTeams(session: Session, db: Db = appDb()) {
  return read(session, db, (t, access) => teamsOf(t, access).map((x) => x.name).sort((a, b) => a.localeCompare(b)));
}

export function listClients(session: Session, db: Db = appDb()) {
  return read(session, db, (t, access) => {
    const names = clientsOf(t, access).filter((c) => !c.archivedAt).map((c) => c.name).sort((a, b) => a.localeCompare(b));
    return { clients: names.slice(0, NAMES_MOST), total: names.length };
  });
}

type Sent = { name: string; project: string; team: string };

/** One line of plain text: no control or invisible characters that could make a name read as something else. */
function line(value: unknown, what: string) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new ValidationError({ clients: `${what} has to be text.` });
  const text = value.normalize("NFC").replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/gu, "").trim();
  if (text.length > NAME_MOST) throw new ValidationError({ clients: `${what} is longer than ${NAME_MOST} characters.` });
  return text;
}

function readList(input: unknown): Sent[] {
  if (!Array.isArray(input) || !input.length) throw new ValidationError({ clients: "Send at least one client." });
  if (input.length > LIST_MOST) throw new ValidationError({ clients: `Send up to ${LIST_MOST} clients at a time.` });
  const sent = new Map<string, Sent>();
  input.forEach((item: unknown, i) => {
    const row = (typeof item === "object" && item ? item : {}) as Record<string, unknown>;
    const [name, project, team] = [line(row.name, `The name of client ${i + 1}`), line(row.project, `The project of client ${i + 1}`), line(row.team, `The team of client ${i + 1}`)];
    if (!name) throw new ValidationError({ clients: `Client ${i + 1} has no name.` });
    sent.set(JSON.stringify([key(name), key(project)]), { name, project, team });
  });
  return [...sent.values()];
}

/** Keeps a list Claude sent, for this person to check. Sending one again changes its teams and adds nothing twice. */
export function sendClients(session: Session, input: unknown, db: Db = appDb()) {
  const sent = readList(input);
  return asEditor(session, db, async (tx, t, access) => {
    const teams = new Map(teamsOf(t, access).map((x) => [key(x.name), x.id]));
    // A name that isn't a team is sent back instead of read as none.
    const unknown = sent.find((x) => x.team && !teams.has(key(x.team)));
    if (unknown) throw new ValidationError({ clients: `“${unknown.team}” isn’t a team this person can pick. Use a name from list_teams, or ask the person.` });
    const isHere = ({ name, project }: Sent) => {
      const client = findClient(t, access, name);
      return !!client && (!project || !!findProject(t, client.id, project));
    };
    const here = sent.filter(isHere);
    const sentAt = new Date();
    for (const row of sent.filter((x) => !isHere(x))) {
      const teamId = teams.get(key(row.team)) ?? null;
      await tx.delete(s.waitingClients).where(and(
        eq(s.waitingClients.memberId, access.member.id),
        sql`lower(${s.waitingClients.name}) = lower(${row.name})`,
        sql`lower(${s.waitingClients.project}) = lower(${row.project})`,
      ));
      await tx.insert(s.waitingClients).values({ orgId: access.org.id, memberId: access.member.id, name: row.name, project: row.project, teamId, sentAt });
    }
    const waiting = await tx.$count(s.waitingClients, eq(s.waitingClients.memberId, access.member.id));
    if (waiting > WAITING_MOST) throw new ValidationError({ clients: `Up to ${WAITING_MOST} clients can wait at once. Check the ones in Daylens first.` });
    await audit(tx, access, "client_list.sent", `member:${access.member.id}`, `${count(sent.length, "client")}${here.length ? `, ${here.length} already in Daylens` : ""}`);
    return {
      waiting,
      alreadyInDaylens: [...new Set(here.map((x) => x.name))],
    };
  }, "clients");
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

export function countWaiting(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const access = dashboardAccess(await loadOrg(tx, session.memberId, "people"), session);
    requirePower(access, "add");
    return tx.$count(s.waitingClients, and(eq(s.waitingClients.orgId, access.org.id), eq(s.waitingClients.memberId, access.member.id)));
  });
}

/** This person's waiting list, with what adding each row would make. */
export function getWaiting(session: Session, db: Db = appDb()) {
  return read(session, db, async (t, access, tx) => {
    const lists = t.teams.filter((x) => x.orgId === access.org.id && !x.leadId);
    const rows = await tx.select().from(s.waitingClients).where(eq(s.waitingClients.memberId, access.member.id))
      .orderBy(asc(sql`lower(${s.waitingClients.name})`), asc(sql`lower(${s.waitingClients.project})`));
    if (rows.length) await loadAssignments(tx, t, access.org.id);
    return rows.map((row) => {
      const { name: project, teamIds } = planOf(t, access, row);
      const shown = teamsOf(t, access).filter((x) => teamIds.includes(x.id)).sort((a, b) => a.name.localeCompare(b.name));
      return {
        id: row.id,
        name: row.name,
        isNew: !findClient(t, access, row.name),
        project,
        /** Only the teams named on screen, so one the person has lost can't come back unseen. */
        teamIds: shown.map((x) => x.id),
        team: !row.teamId && shown.length > 0 && shown.length === lists.length ? "Everyone" : shown.map((x) => x.name).join(", ") || null,
      };
    });
  });
}

export type WaitingClient = Awaited<ReturnType<typeof getWaiting>>[number];
/** A row as its person saw it: what adding it was going to make. */
export type Seen = Pick<WaitingClient, "id" | "project" | "teamIds">;

const CHANGED = "That list has changed. Look at it again.";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Takes the rows a person picked off their list, all or none, so the same ones can't be added twice from two windows. */
async function take(tx: Tx, access: Access, ids: string[]) {
  const picked = [...new Set(ids)].filter((id) => UUID.test(id));
  const rows = picked.length
    ? await tx.delete(s.waitingClients).where(and(eq(s.waitingClients.memberId, access.member.id), inArray(s.waitingClients.id, picked))).returning()
    : [];
  if (!rows.length || rows.length !== picked.length) throw new ValidationError({ form: CHANGED });
  return rows;
}

function free(taken: { code: string }[], make: (n: number) => string) {
  const used = new Set(taken.map((x) => x.code.toUpperCase()));
  for (let n = 1; ; n++) if (!used.has(make(n))) return make(n);
}

/** Adds the rows a person picked as clients, projects and team assignments. All of them or none, and only if they'd still make what the person saw. */
export function approveWaiting(session: Session, seen: Seen[], db: Db = appDb()) {
  return asEditor(session, db, async (tx, t, access) => {
    const rows = await take(tx, access, seen.map((x) => x.id));
    await loadAssignments(tx, t, access.org.id);
    const added = { clients: 0, projects: 0 };
    // Worked out before anything is added, so one row can't change what another was shown to make.
    const plans = rows.map((row) => ({ row, ...planOf(t, access, row) }));
    for (const { row } of plans) if (row.teamId) requireAssignee(t, access, { teamId: row.teamId }, true);
    const same = (x: Seen, name: string | null, teamIds: string[]) => x.project === name && [...x.teamIds].sort().join() === [...teamIds].sort().join();
    if (!plans.every((p) => seen.some((x) => x.id === p.row.id && same(x, p.name, p.teamIds)))) throw new ValidationError({ form: CHANGED });
    for (const { row, name, teamIds } of plans) {
      const from = "From Claude’s list";
      let client = findClient(t, access, row.name);
      if (!client) {
        const letters = row.name.normalize("NFKD").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3) || "C";
        const code = free(clientsOf(t, access), (n) => `${letters}${n}`);
        client = await addClient(tx, t, access, { name: row.name, code, billable: true, aliases: [], domains: [], emailDomains: [] }, from);
        added.clients++;
      }
      if (!name) continue;
      let project = findProject(t, client.id, name);
      if (!project) {
        const stem = client.code.slice(0, 26);
        const code = free(t.projects.filter((p) => p.orgId === access.org.id), (n) => `${stem}-${n}`.toUpperCase());
        project = await addProject(tx, t, access, { clientId: client.id, name, code, billable: client.billable, keywords: [] }, from);
        added.projects++;
      }
      if (row.teamId && teamIds.length) {
        // The client goes on that team's list too, unless it's a lead's own team, which has none.
        const link = { orgId: access.org.id, clientId: client.id, teamId: row.teamId };
        if (t.teams.some((x) => x.id === row.teamId && !x.leadId) && !t.clientTeams.some((x) => x.clientId === client.id && x.teamId === row.teamId)) {
          await tx.insert(s.clientTeams).values(link).onConflictDoNothing();
          t.clientTeams.push(link);
        }
      }
      for (const teamId of teamIds) {
        if (t.assignments.some((a) => a.projectId === project.id && a.teamId === teamId && !a.endsAt)) continue;
        if (project.archivedAt) throw new ValidationError({ form: `${project.name} is archived. Restore it to assign people.` });
        const [made] = await tx.insert(s.assignments).values({ orgId: access.org.id, projectId: project.id, teamId }).returning({ id: s.assignments.id });
        t.assignments.push({ id: made!.id, orgId: access.org.id, projectId: project.id, teamId });
        await audit(tx, access, "assignment.created", `project:${project.id}/team:${teamId}`, from);
      }
    }
    await audit(tx, access, "client_list.approved", `member:${access.member.id}`, `${count(added.clients, "client")}, ${count(added.projects, "project")}`);
    return added;
  }, "clients");
}

/** Removes the rows a person picked from their list. */
export function discardWaiting(session: Session, ids: string[], db: Db = appDb()) {
  return asEditor(session, db, async (tx, _t, access) => {
    const rows = await take(tx, access, ids);
    await audit(tx, access, "client_list.discarded", `member:${access.member.id}`, count(rows.length, "client"));
  });
}
