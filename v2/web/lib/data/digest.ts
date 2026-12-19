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
  from: string;
  to: string;
  current: boolean;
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
const sum = <T>(rows: T[], pick: (r: T) => number) => rows.reduce((a, r) => a + pick(r), 0);

function notable(rows: Change[]): Change[] {
  const diff = (c: Change) => c.seconds - c.previousSeconds;
  const big = rows.filter(isNotable);
  return [
    ...big.filter((c) => diff(c) > 0).sort((a, b) => diff(b) - diff(a)).slice(0, CHANGES),
    ...big.filter((c) => diff(c) < 0).sort((a, b) => diff(a) - diff(b)).slice(0, CHANGES),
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
    const members = membersInScope(t, access, args.teamId);
    const ids = members.map((m) => m.id);
    await loadRollups(tx, t, org.id, addDays(from, -7), to, ids);
    await loadTimesheets(tx, t, org.id, from, ids, false);
    await loadLeave(tx, t, org.id, from, to, ids);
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
    const clients = [...byClient.values()].filter((c) => c.seconds > 0).sort((a, b) => b.seconds - a.seconds);
    const rest = clients.slice(TOP);

    const leave = new Map<string, { name: string; type: string; days: number }>();
    for (const date of datesBetween(from, to)) {
      if (!org.policy.workingDays.includes(isoWeekday(date))) continue;
      for (const l of t.leave.filter((x) => x.startsOn <= date && x.endsOn >= date)) {
        const e = leave.get(l.memberId + l.type) ?? { name: memberName.get(l.memberId) ?? "", type: l.type, days: 0 };
        e.days++;
        leave.set(l.memberId + l.type, e);
      }
    }
    const onLeave = [...leave.values()].sort((a, b) => a.name.localeCompare(b.name));
    const away = new Set(onLeave.map((l) => l.name));
    const teams = args.teamId ? [args.teamId] : access.teamIds;

    return {
      key: `digest:${org.id}:${teams?.join(",") ?? "firm"}:${from}`,
      scope: teams && t.teams.filter((x) => teams.includes(x.id)).map((x) => x.name).sort(),
      from,
      to,
      current,
      people: o.people,
      workedSeconds: o.totalSeconds,
      billableSeconds: o.billableSeconds,
      unattributedSeconds: o.unattributedSeconds,
      previousWorkedSeconds: current ? null : o.previousTotalSeconds,
      clients: clients.slice(0, TOP).map((c) => ({ ...c, previousSeconds: current ? null : c.previousSeconds })),
      otherClients: rest.length ? { count: rest.length, seconds: sum(rest, (c) => c.seconds) } : null,
      clientChanges: current ? [] : notable([...byClient.values()]),
      // Fewer hours over recorded leave are the leave, not a change worth naming.
      peopleChanges: current ? [] : notable([...byMember.values()].filter((p) => p.seconds >= p.previousSeconds || !away.has(p.name))),
      overdue: timesheetQueue(t, access, { weekStart: from, teamId: args.teamId }, [], now).people.filter((p) => p.late).map((p) => p.name),
      onLeave,
    } satisfies DigestFacts;
  });
}

const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
const upper = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const lower = (s: string) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
const scopeName = (f: DigestFacts) => (f.scope ? `the ${list(f.scope).toLowerCase()} team${f.scope.length > 1 ? "s" : ""}` : "the firm");
const against = (seconds: number, previous: number) => {
  const diff = Math.round((seconds - previous) / 360) / 10;
  if (!previous) return "none the week before";
  return diff ? `${hrs(Math.abs(seconds - previous))} ${diff > 0 ? "more" : "less"} than the week before` : "the same as the week before";
};

/** First names, or the full name where two people in the digest share one. */
function shortNames(f: DigestFacts) {
  const all = [...new Set([...f.peopleChanges.map((p) => p.name), ...f.overdue, ...f.onLeave.map((l) => l.name)])];
  const first = (name: string) => name.split(" ")[0]!;
  return (name: string) => (all.filter((n) => first(n) === first(name)).length > 1 ? name : first(name));
}

/** Each fact as the dashboard writes it, bound to its names: what the facts text says and what a provider's placeholders expand to. */
function slots(f: DigestFacts): Slots {
  const s: Slots = {};
  const name = shortNames(f);
  s.when = f.current ? "so far this week" : `in the week of ${dayRange(f.from, addDays(f.from, 4))}`;
  if (Math.round(f.workedSeconds / 360)) {
    s.worked = hrs(f.workedSeconds);
    s.people = count(f.people, "person", "people");
    s.billable = Math.round(f.billableSeconds / 360) ? `${hrs(f.billableSeconds)} of it billable` : "none of it billable";
  }
  if (f.previousWorkedSeconds !== null && Math.round((f.workedSeconds - f.previousWorkedSeconds) / 360)) s.change = against(f.workedSeconds, f.previousWorkedSeconds);
  f.clients.forEach((c, i) => (s[`c${i + 1}`] = `${c.name} (${hrs(c.seconds)}${c.previousSeconds === null ? "" : `, ${against(c.seconds, c.previousSeconds)}`})`));
  if (f.otherClients) s.otherClients = `${count(f.otherClients.count, "other client")} (${hrs(f.otherClients.seconds)})`;
  f.clientChanges.forEach((c, i) => {
    const up = c.seconds > c.previousSeconds;
    s[`x${i + 1}`] = `${c.name}, ${up ? "up" : "down"} ${hrs(Math.abs(c.seconds - c.previousSeconds))} to ${hrs(c.seconds)}`;
  });
  f.peopleChanges.forEach((p, i) => (s[`m${i + 1}`] = `${name(p.name)} (${hrs(p.seconds)}, ${against(p.seconds, p.previousSeconds)})`));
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
  const who = upper(scopeName(f));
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

/** What the provider is asked to rewrite: the facts as placeholders, the scope's name, and the facts text to fall back on. */
export function digestRequest(f: DigestFacts): SummaryRequest {
  const name = scopeName(f);
  return {
    key: f.key,
    about: `Write about ${name}: call ${f.scope ? "them" : "it"} ${name} or your ${f.scope ? "team" : "firm"}.`,
    names: f.scope ? [...f.scope.flatMap((x) => x.match(/\p{L}+/gu) ?? []), "team", "teams"] : ["firm"],
    extra: ["your"],
    slots: slots(f),
    fallback: digestText(f),
  };
}
