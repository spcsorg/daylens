import "server-only";
import { appDb, asAdmin, type Db } from "../db/client";
import { loadLeave, loadOrg, loadRollups, loadTimesheets } from "../db/store";
import { addDays, datesBetween, isoWeekday, localDate, mondayOf } from "../domain/time";
import { dayRange, hrs } from "../format";
import type { Slots, SummaryRequest } from "../summary-provider";
import { AccessError, membersInScope, requireAdmin, type Session } from "./access";
import { validDate } from "./catalog";
import { overview, timesheetQueue } from "./queries";

/**
 * FR-44: a week for the admin's scope (the firm, their teams or one team) from stored rollups, timesheets and leave only,
 * worded by the same placeholders and provider as a person's summary (FR-46).
 */

type Change = { name: string; seconds: number; previousSeconds: number };
export type DigestFacts = {
  /** The org, scope and week, so cached rewrites never cross scopes. */
  key: string;
  /** Team names, or null for the whole firm. */
  scope: string[] | null;
  /** First names two or more people in scope share, so those people are written by full name. */
  sharedFirstNames: string[];
  from: string;
  to: string;
  current: boolean;
  /** People in scope who logged time that week. */
  people: number;
  workedSeconds: number;
  billableSeconds: number;
  unattributedSeconds: number;
  /** The whole week before, for a past week only. */
  previousWorkedSeconds: number | null;
  clients: { name: string; seconds: number; previousSeconds: number | null }[];
  otherClients: { count: number; seconds: number } | null;
  /** The biggest notable rises, then falls, from the week before. */
  clientChanges: Change[];
  peopleChanges: Change[];
  /** Full names of people whose timesheet is past its deadline and still owed, as Approvals marks them late. */
  overdue: string[];
  onLeave: { name: string; type: string; days: number }[];
};

const TOP = 3;
const CHANGES = 2;
/** A change is notable when it's at least 4 hours and at least a quarter of the week before. */
const isNotable = (c: Change) => {
  const diff = Math.abs(c.seconds - c.previousSeconds);
  return diff >= 4 * 3600 && diff >= c.previousSeconds / 4;
};
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "en");
export const first = (name: string) => name.split(" ")[0]!;
/** First names two or more of these people share. */
export const sharedFirstNames = (names: string[]) => [...new Set(names.map(first).filter((n, i, all) => all.indexOf(n) !== i))];
const sum = <T>(rows: T[], pick: (r: T) => number) => rows.reduce((a, r) => a + pick(r), 0);

function notable(rows: Change[]): Change[] {
  const diff = (c: Change) => c.seconds - c.previousSeconds;
  const big = rows.filter(isNotable);
  return [
    ...big.filter((c) => diff(c) > 0).sort((a, b) => diff(b) - diff(a) || byName(a, b)).slice(0, CHANGES),
    ...big.filter((c) => diff(c) < 0).sort((a, b) => diff(a) - diff(b) || byName(a, b)).slice(0, CHANGES),
  ];
}

export function getDigest(session: Session, args: { weekStart: string; teamId?: string }, now = Date.now(), db: Db = appDb()) {
  const from = args.weekStart;
  if (typeof from !== "string" || !validDate(from) || mondayOf(from) !== from) throw new AccessError("A digest week starts on a Monday");
  const to = addDays(from, 6);
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = requireAdmin(t, session);
    const { org } = access;
    if (args.teamId && !t.teams.some((x) => x.id === args.teamId)) throw new AccessError("That team doesn’t exist");
    if (access.teamIds?.length === 0) throw new AccessError("You don’t look after any teams yet");
    const members = membersInScope(t, access, args.teamId);
    const ids = members.map((m) => m.id);
    await loadRollups(tx, t, org.id, addDays(from, -7), to, ids);
    await loadTimesheets(tx, t, org.id, from, ids, false);
    await loadLeave(tx, t, org.id, addDays(from, -7), to, ids);
    const o = overview(t, session, { from, to, teamId: args.teamId }, now);
    const today = localDate(now, org.policy.timeZone);
    const current = today >= from && today <= to;

    const clientOf = new Map(t.projects.map((p) => [p.id, p.clientId]));
    const clientName = new Map(t.clients.map((c) => [c.id, c.name]));
    const memberName = new Map(members.map((m) => [m.id, m.name]));
    const byClient = new Map<string, Change>();
    const byMember = new Map<string, Change>(members.map((m) => [m.id, { name: m.name, seconds: 0, previousSeconds: 0 }]));
    for (const r of t.dailyRollups) {
      const key = r.date >= from ? "seconds" : "previousSeconds";
      byMember.get(r.memberId)![key] += r.seconds;
      const client = r.projectId && clientOf.get(r.projectId);
      if (!client) continue;
      const c = byClient.get(client) ?? { name: clientName.get(client) ?? "", seconds: 0, previousSeconds: 0 };
      c[key] += r.seconds;
      byClient.set(client, c);
    }
    const clients = [...byClient.values()].filter((c) => c.seconds > 0).sort((a, b) => b.seconds - a.seconds || byName(a, b));
    const rest = clients.slice(TOP);

    const leave = new Map<string, { name: string; type: string; days: number }>();
    const away = new Map<string, { days: number; previousDays: number }>();
    for (const date of datesBetween(addDays(from, -7), to)) {
      if (!org.policy.workingDays.includes(isoWeekday(date))) continue;
      for (const l of t.leave.filter((x) => x.startsOn <= date && x.endsOn >= date)) {
        const a = away.get(l.memberId) ?? { days: 0, previousDays: 0 };
        away.set(l.memberId, a);
        if (date < from) {
          a.previousDays++;
          continue;
        }
        a.days++;
        const key = `${l.memberId}\0${l.type}`;
        const e = leave.get(key) ?? { name: memberName.get(l.memberId) ?? "", type: l.type, days: 0 };
        e.days++;
        leave.set(key, e);
      }
    }
    const onLeave = [...leave.values()].sort((a, b) => byName(a, b) || a.type.localeCompare(b.type));
    const coreDay = (org.policy.coreEnd - org.policy.coreStart) * 60;
    // Leave explains a fall in hours, or a rise after it, up to a day's core hours for each working day of it.
    const unexplained = ([id, p]: [string, Change]) => {
      const a = away.get(id);
      const diff = p.seconds - p.previousSeconds;
      return diff >= 0 ? diff > (a?.previousDays ?? 0) * coreDay : -diff > (a?.days ?? 0) * coreDay;
    };
    const teams = args.teamId ? [args.teamId] : access.teamIds;

    return {
      key: `digest:${org.id}:${teams?.join(",") ?? "firm"}:${from}`,
      scope: teams && t.teams.filter((x) => teams.includes(x.id)).map((x) => x.name).sort(),
      sharedFirstNames: sharedFirstNames(members.map((m) => m.name)),
      from,
      to,
      current,
      people: [...byMember.values()].filter((p) => p.seconds > 0).length,
      workedSeconds: o.totalSeconds,
      billableSeconds: o.billableSeconds,
      unattributedSeconds: o.unattributedSeconds,
      previousWorkedSeconds: current ? null : o.previousTotalSeconds,
      clients: clients.slice(0, TOP).map((c) => ({ ...c, previousSeconds: current ? null : c.previousSeconds })),
      otherClients: rest.length ? { count: rest.length, seconds: sum(rest, (c) => c.seconds) } : null,
      clientChanges: current ? [] : notable([...byClient.values()]),
      peopleChanges: current ? [] : notable([...byMember].filter(unexplained).map(([, p]) => p)),
      overdue: timesheetQueue(t, access, { weekStart: from, teamId: args.teamId }, [], now).people.filter((p) => p.late).map((p) => p.name),
      onLeave,
    } satisfies DigestFacts;
  });
}

export const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
export const upper = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const lower = (s: string) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
/** How a summary names the admin's scope: the firm, or their teams by name. */
export const scopeName = (scope: string[] | null) => (scope ? `the ${list(scope)} team${scope.length > 1 ? "s" : ""}` : "the firm");
const against = (seconds: number, previous: number) => {
  const diff = Math.round((seconds - previous) / 360) / 10;
  return diff ? `${hrs(Math.abs(seconds - previous))} ${diff > 0 ? "more" : "less"} than the week before` : "the same as the week before";
};
/** A name with its hours and, for a past week, how they compare with the week before. */
const compared = (name: string, seconds: number, previous: number | null) =>
  previous === null ? `${name} (${hrs(seconds)})` : previous ? `${name} (${hrs(seconds)}, ${against(seconds, previous)})` : `${name}, new this week (${hrs(seconds)})`;

/** Each fact as the dashboard writes it, bound to its names: what the facts text says and what a provider's placeholders expand to. */
function slots(f: DigestFacts): Slots {
  const s: Slots = {};
  const name = (full: string) => (f.sharedFirstNames.includes(first(full)) ? full : first(full));
  s.who = scopeName(f.scope);
  s.when = f.current ? "so far this week" : `in the week of ${dayRange(f.from, addDays(f.from, 4))}`;
  if (Math.round(f.workedSeconds / 360)) {
    s.worked = hrs(f.workedSeconds);
    s.people = count(f.people, "person", "people");
    s.billable = Math.round(f.billableSeconds / 360) ? `${hrs(f.billableSeconds)} of it billable` : "none of it billable";
  }
  if (f.previousWorkedSeconds && Math.round((f.workedSeconds - f.previousWorkedSeconds) / 360)) s.change = against(f.workedSeconds, f.previousWorkedSeconds);
  f.clients.forEach((c, i) => (s[`c${i + 1}`] = compared(c.name, c.seconds, c.previousSeconds)));
  if (f.otherClients) s.otherClients = `${count(f.otherClients.count, "other client")} (${hrs(f.otherClients.seconds)})`;
  f.clientChanges.forEach((c, i) => {
    const up = c.seconds > c.previousSeconds;
    s[`x${i + 1}`] = c.previousSeconds ? `${c.name}, ${up ? "up" : "down"} ${hrs(Math.abs(c.seconds - c.previousSeconds))} to ${hrs(c.seconds)}` : `${c.name}, new this week (${hrs(c.seconds)})`;
  });
  f.peopleChanges.forEach((p, i) => (s[`m${i + 1}`] = compared(name(p.name), p.seconds, p.previousSeconds)));
  if (f.unattributedSeconds >= 3600) s.unassigned = `${hrs(f.unattributedSeconds)} without a project`;
  if (f.overdue.length) {
    const names = f.overdue.length > 6 ? [...f.overdue.slice(0, 5).map(name), `${f.overdue.length - 5} others`] : f.overdue.map(name);
    s.overdue = `${count(f.overdue.length, "person hasn’t", "people haven’t")} sent their timesheet for the week: ${list(names)}.`;
  }
  if (f.onLeave.length) s.onLeave = `On leave: ${list(f.onLeave.map((l) => `${name(l.name)} (${count(l.days, "day")} of ${lower(l.type)})`))}.`;
  return s;
}

/** The digest written from the facts alone, shown whenever no provider is set or its rewrite is refused. */
export function digestText(f: DigestFacts): string {
  const s = slots(f);
  const who = upper(s.who!);
  const have = f.scope && f.scope.length > 1 ? "have" : "has";
  const out: string[] = [];
  if (!s.worked) {
    out.push(f.current ? `${who} ${have}n’t recorded any work this week yet.` : `${who} recorded no work ${s.when}.`);
  } else {
    out.push(`${who} ${f.current ? `${have} logged` : "logged"} ${s.worked} ${s.when} across ${s.people}, ${s.billable}.`);
    if (s.change) out.push(`That’s ${s.change}.`);
    const clients = Object.keys(s).filter((k) => /^c\d+$/.test(k) || k === "otherClients").map((k) => s[k]!);
    if (clients.length) out.push(`Client work went to ${list(clients)}.`);
    const rises = Object.keys(s).filter((k) => /^x\d+$/.test(k)).map((k) => s[k]!);
    if (rises.length) out.push(`Notable changes by client: ${list(rises)}.`);
    const people = Object.keys(s).filter((k) => /^m\d+$/.test(k)).map((k) => s[k]!);
    if (people.length) out.push(`Notable changes by person: ${list(people)}.`);
    if (f.unattributedSeconds >= 3600) out.push(`${hrs(f.unattributedSeconds)} still needs a project.`);
  }
  if (s.overdue) out.push(s.overdue);
  if (s.onLeave) out.push(s.onLeave);
  return out.join(" ");
}

/** What the provider is asked to rewrite: the facts as placeholders, the scope bound to {who}, and the facts text to fall back on. */
export function digestRequest(f: DigestFacts): SummaryRequest {
  return {
    key: f.key,
    about: "Write about {who}, naming them only through that placeholder.",
    names: [],
    subject: "who",
    slots: slots(f),
    fallback: digestText(f),
  };
}
