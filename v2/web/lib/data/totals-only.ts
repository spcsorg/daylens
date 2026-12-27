import { appDb, type Db } from "../db/client";
import { loadOrg, loadRollups, loadTimesheets, splitClientTime } from "../db/store";
import type { Tables } from "../domain/model";
import { addDays, localDate, mondayOf } from "../domain/time";
import { AccessError, dashboardAccess, membersInScope, type Access, type Session } from "./access";
import { validDate } from "./catalog";

/**
 * What Statistics shows (FR-8): a team's or the firm's totals for a finished week, with nobody's name, day or app.
 *
 * Every figure is built from groups of at least FEWEST people the viewer doesn't already see, so no sum or difference of figures
 * comes down to fewer. Teams that would allow it are hidden, whichever team or total it takes. Within a group, a client fewer people
 * worked on goes under "Other clients", and so does the client in any total that includes that group. A private client always does.
 */
export const FEWEST = 4;

type Shown = {
  hidden: false; seconds: number; billableSeconds: number;
  /** Weeks sent or approved, of everyone in it. */
  sent: number; people: number;
  clients: { name: string; seconds: number; billable: boolean }[];
};
export type TotalsScope = { id: string | null; name: string } & ({ hidden: true } | Shown);
export type Totals = { orgName: string; weekStart: string; earlier: string; later: string | null; scopes: TotalsScope[] };

const NONE = "none";
const OTHER = "other";

export function totals(t: Tables, access: Access, weekStart: string): TotalsScope[] {
  const { org, member, teamIds, totalTeamIds } = access;
  const everyone = t.members.filter((m) => m.orgId === org.id);
  const inTeam = (teamId: string) => new Set(t.teamMembers.filter((r) => r.teamId === teamId).map((r) => r.memberId));
  const teams = t.teams
    .filter((x) => x.orgId === org.id && teamIds !== null && !teamIds.includes(x.id) && (totalTeamIds === null || totalTeamIds.includes(x.id)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((x) => ({ id: x.id as string | null, name: x.name, ids: inTeam(x.id) }));
  const firm = teamIds !== null && totalTeamIds === null ? [{ id: null, name: "Whole firm", ids: new Set(everyone.map((m) => m.id)) }] : [];

  const clientOf = new Map(t.projects.map((p) => [p.id, p.clientId]));
  const work = t.dailyRollups
    .filter((r) => r.seconds > 0 && r.date >= weekStart && r.date <= addDays(weekStart, 6))
    .map((r) => ({ ...r, client: (r.projectId ? clientOf.get(r.projectId) : r.clientId) ?? NONE }));
  const known = new Set([member.id, ...membersInScope(t, access, undefined, true).map((m) => m.id)]);
  const strangers = [...new Set(work.map((r) => r.memberId))].filter((id) => !known.has(id));
  const size = (ids: Set<string>) => strangers.filter((id) => ids.has(id)).length;

  // People in exactly the same shown totals form a group. Hide the smallest total around any group that's too small, until none is.
  let shown = [...firm, ...teams].filter((x) => size(x.ids) >= FEWEST);
  let groups: string[][];
  for (;;) {
    const byKey = new Map<string, string[]>();
    for (const id of strangers) {
      const key = shown.map((x) => Number(x.ids.has(id))).join("");
      if (key.includes("1")) byKey.set(key, [...(byKey.get(key) ?? []), id]);
    }
    groups = [...byKey.values()];
    const small = groups.find((g) => g.length < FEWEST);
    if (!small) break;
    const candidates = shown.filter((x) => x.id);
    const around = candidates.filter((x) => x.ids.has(small[0]!));
    const smallest = (around.length ? around : candidates).sort((a, b) => size(a.ids) - size(b.ids))[0];
    shown = shown.filter((x) => (smallest ? x !== smallest : x.id));
  }

  const unnamed = new Set(t.clients.filter((c) => c.private).map((c) => c.id));
  // The clients each group can name: enough people on each, and enough on what's left over.
  const named = groups.map((ids) => {
    const people = new Map<string, Set<string>>();
    for (const r of work) if (ids.includes(r.memberId)) people.set(r.client, (people.get(r.client) ?? new Set()).add(r.memberId));
    const ranked = [...people].sort((a, b) => b[1].size - a[1].size);
    const names = ranked.filter(([c, who]) => who.size >= FEWEST && !unnamed.has(c));
    const rest = ranked.filter((x) => !names.includes(x));
    for (;;) {
      const left = new Set(rest.flatMap(([, who]) => [...who]));
      if (!left.size || left.size >= FEWEST || !names.length) break;
      rest.push(names.pop()!);
    }
    return { ids, names: new Set(names.map(([c]) => c)), clients: new Set(people.keys()) };
  });

  const clients = new Map(t.clients.map((c) => [c.id, c]));
  const sheets = new Set(t.timesheets.filter((x) => x.weekStart === weekStart && (x.status === "submitted" || x.status === "approved")).map((x) => x.memberId));
  return [...firm, ...teams].map(({ id, name, ids }): TotalsScope => {
    if (!shown.some((x) => x.id === id)) return { id, name, hidden: true };
    const inside = named.filter((g) => ids.has(g.ids[0]!));
    const rows = work.filter((r) => ids.has(r.memberId));
    const byClient = new Map<string, number>();
    for (const r of rows) {
      const key = inside.every((g) => !g.clients.has(r.client) || g.names.has(r.client)) ? r.client : OTHER;
      byClient.set(key, (byClient.get(key) ?? 0) + r.seconds);
    }
    const people = everyone.filter((m) => m.status === "active" && ids.has(m.id));
    return {
      id, name, hidden: false,
      seconds: rows.reduce((a, r) => a + r.seconds, 0),
      billableSeconds: rows.reduce((a, r) => a + r.billableSeconds, 0),
      sent: people.filter((m) => sheets.has(m.id)).length,
      people: people.length,
      clients: [...byClient].map(([key, seconds]) => ({
        name: key === OTHER ? "Other clients" : clients.get(key)?.name ?? "No client", seconds, billable: key === OTHER || !!clients.get(key)?.billable, last: key === OTHER || key === NONE,
      })).sort((a, b) => Number(a.last) - Number(b.last) || b.seconds - a.seconds).map(({ name, seconds, billable }) => ({ name, seconds, billable })),
    };
  });
}

/**
 * Reads the firm's rows on the server's own connection, because row-level security refuses them to someone with Statistics,
 * and returns only what totals() makes of them.
 */
export function getTotals(session: Session, args: { date?: string }, now = Date.now(), db: Db = appDb()): Promise<Totals> {
  return db.transaction(async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = dashboardAccess(t, session);
    const { org, teamIds, totalTeamIds } = access;
    if (teamIds === null || (totalTeamIds !== null && totalTeamIds.length === teamIds.length)) throw new AccessError("You already see these teams in full");
    const last = addDays(mondayOf(localDate(now, org.policy.timeZone)), -7);
    const asked = args.date && validDate(args.date) ? mondayOf(args.date) : last;
    const weekStart = asked > last ? last : asked;
    const ids = t.members.map((m) => m.id);
    await loadRollups(tx, t, org.id, weekStart, addDays(weekStart, 6), ids);
    await splitClientTime(tx, t, org, weekStart, addDays(weekStart, 6));
    await loadTimesheets(tx, t, org.id, weekStart, ids, false);
    return { orgName: org.name, weekStart, earlier: addDays(weekStart, -7), later: weekStart < last ? addDays(weekStart, 7) : null, scopes: totals(t, access, weekStart) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
