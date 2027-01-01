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
 * The billable hours and the weeks in follow the same rule over the people behind them, and are left out where they'd break it.
 */
export const FEWEST = 4;

type Shown = {
  hidden: false; seconds: number;
  /** Null when too few people's billable or non-billable time is behind it. */
  billableSeconds: number | null;
  /** Weeks sent or approved, of everyone active in it. Null when too few of them are strangers to the viewer. */
  weeks: { sent: number; people: number } | null;
  clients: { name: string; seconds: number; billable: boolean }[];
};
export type TotalsScope = { id: string | null; name: string } & ({ hidden: true } | Shown);
export type Totals = { orgName: string; weekStart: string; earlier: string; later: string | null; scopes: TotalsScope[] };

const NONE = "none";
const OTHER = "other";

type Scope = { id: string | null; name: string; ids: Set<string> };

/**
 * The scopes a figure can show for, and the groups those make: people in exactly the same scopes. Leaves out the smallest scope
 * around any group the figure would come down to fewer than FEWEST people in, until there's none.
 */
function enough(scopes: Scope[], people: string[], count: (group: string[]) => number) {
  const size = (x: Scope) => people.filter((id) => x.ids.has(id)).length;
  let shown = scopes;
  for (;;) {
    const byKey = new Map<string, string[]>();
    for (const id of people) {
      const key = shown.map((x) => Number(x.ids.has(id))).join("");
      if (key.includes("1")) byKey.set(key, [...(byKey.get(key) ?? []), id]);
    }
    const groups = [...byKey.values()];
    const small = groups.find((g) => count(g) > 0 && count(g) < FEWEST);
    if (!small) return { shown, groups };
    const candidates = shown.filter((x) => x.id);
    const around = candidates.filter((x) => x.ids.has(small[0]!));
    const smallest = (around.length ? around : candidates).sort((a, b) => size(a) - size(b))[0];
    shown = shown.filter((x) => (smallest ? x !== smallest : x.id));
  }
}

export function totals(t: Tables, access: Access, weekStart: string): TotalsScope[] {
  const { org, member, teamIds, totalTeamIds } = access;
  const everyone = t.members.filter((m) => m.orgId === org.id);
  const inTeam = (teamId: string) => new Set(t.teamMembers.filter((r) => r.teamId === teamId).map((r) => r.memberId));
  const teams = t.teams
    .filter((x) => x.orgId === org.id && teamIds !== null && !teamIds.includes(x.id) && (totalTeamIds === null || totalTeamIds.includes(x.id)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((x): Scope => ({ id: x.id, name: x.name, ids: inTeam(x.id) }));
  const firm: Scope[] = teamIds !== null && totalTeamIds === null ? [{ id: null, name: "Whole firm", ids: new Set(everyone.map((m) => m.id)) }] : [];

  const clientOf = new Map(t.projects.map((p) => [p.id, p.clientId]));
  const work = t.dailyRollups
    .filter((r) => r.seconds > 0 && r.date >= weekStart && r.date <= addDays(weekStart, 6))
    .map((r) => ({ ...r, client: (r.projectId ? clientOf.get(r.projectId) : r.clientId) ?? NONE }));
  const known = new Set([member.id, ...membersInScope(t, access, undefined, true).map((m) => m.id)]);
  const strangers = [...new Set(work.map((r) => r.memberId))].filter((id) => !known.has(id));
  const size = (ids: Set<string>) => strangers.filter((id) => ids.has(id)).length;

  const { shown, groups } = enough([...firm, ...teams].filter((x) => size(x.ids) >= FEWEST), strangers, (g) => g.length);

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

  // Taking the client lines from the billable hours leaves, for each line that mixes both, its billable or its non-billable people.
  // So a group adds as many people as its best-covered mixed line has on its smaller side, and none when no line mixes them.
  const mixed = new Map(named.map(({ ids, names }) => {
    const lines = new Map<string, [Set<string>, Set<string>]>();
    for (const r of work) if (ids.includes(r.memberId)) {
      const key = names.has(r.client) ? r.client : OTHER;
      const [billable, not] = lines.get(key) ?? lines.set(key, [new Set(), new Set()]).get(key)!;
      if (r.billableSeconds > 0) billable.add(r.memberId);
      if (r.billableSeconds < r.seconds) not.add(r.memberId);
    }
    return [ids[0]!, Math.max(...[...lines.values()].map(([a, b]) => Math.min(a.size, b.size)))];
  }));
  const billable = enough(shown, strangers, (g) => g.reduce((a, id) => a + (mixed.get(id) ?? 0), 0)).shown;
  const active = everyone.filter((m) => m.status === "active" && !known.has(m.id)).map((m) => m.id);
  const weeks = enough(shown, active, (g) => g.length).shown;

  const clients = new Map(t.clients.map((c) => [c.id, c]));
  const sheets = new Set(t.timesheets.filter((x) => x.weekStart === weekStart && (x.status === "submitted" || x.status === "approved")).map((x) => x.memberId));
  return [...firm, ...teams].map((scope): TotalsScope => {
    const { id, name, ids } = scope;
    if (!shown.includes(scope)) return { id, name, hidden: true };
    const inside = named.filter((g) => ids.has(g.ids[0]!));
    const rows = work.filter((r) => ids.has(r.memberId));
    const byClient = new Map<string, number>();
    for (const r of rows) {
      const key = !unnamed.has(r.client) && inside.every((g) => !g.clients.has(r.client) || g.names.has(r.client)) ? r.client : OTHER;
      byClient.set(key, (byClient.get(key) ?? 0) + r.seconds);
    }
    const people = everyone.filter((m) => m.status === "active" && ids.has(m.id));
    return {
      id, name, hidden: false,
      seconds: rows.reduce((a, r) => a + r.seconds, 0),
      billableSeconds: billable.includes(scope) ? rows.reduce((a, r) => a + r.billableSeconds, 0) : null,
      weeks: weeks.includes(scope) && active.some((x) => ids.has(x)) ? { sent: people.filter((m) => sheets.has(m.id)).length, people: people.length } : null,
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
    const t = await loadOrg(tx, session.memberId, "projects");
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
