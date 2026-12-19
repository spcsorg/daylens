import { sql } from "drizzle-orm";
import { appDb, asAdmin, type Db } from "../db/client";
import { loadLeave, loadOrg, loadRollups, loadTimesheets } from "../db/store";
import type { DailyRollup, TimesheetStatus } from "../domain/model";
import { addDays, datesBetween, isoWeekday, localDate, mondayOf } from "../domain/time";
import { dayRange, hm, longDate } from "../format";
import { writeSummary, type FactSheet, type Written } from "../summary-provider";
import { AccessError, requireAdmin, requireMemberInScope, type Session } from "./access";
import { validDate } from "./catalog";

/**
 * FR-43: one person's day or week, by client and project, from stored rollups, leave and timesheets only.
 * The facts are the whole input: the plain text below is written from them, and so is anything the provider rewrites.
 */

type SummaryKind = "day" | "week";
type Share = { name: string; seconds: number };
type Others = { count: number; seconds: number } | null;

export type SummaryFacts = {
  memberId: string;
  /** First name, or null when the summary is written to the person themself. */
  person: string | null;
  kind: SummaryKind;
  from: string;
  to: string;
  /** The period includes today, so it's still running. */
  current: boolean;
  workedSeconds: number;
  billableSeconds: number;
  unattributedSeconds: number;
  idleSeconds: number;
  outsideCoreSeconds: number;
  clients: { name: string; internal: boolean; seconds: number; projects: Share[]; otherProjects: Others }[];
  otherClients: Others;
  leave: { type: string; days: number }[];
  timesheet: TimesheetStatus | "missing" | null;
  /** The whole week before, for a past week only. */
  previousWorkedSeconds: number | null;
};

type Rollup = Pick<DailyRollup, "date" | "projectId" | "seconds" | "billableSeconds" | "coreSeconds" | "idleSeconds">;
type Source = {
  memberId: string;
  person: string | null;
  kind: SummaryKind;
  from: string;
  today: string;
  workingDays: number[];
  rollups: Rollup[];
  projects: Map<string, { name: string; clientId: string; clientName: string; internal: boolean }>;
  leave: { type: string; startsOn: string; endsOn: string }[];
  timesheets: { weekStart: string; status: TimesheetStatus }[];
};

const TOP = 3;
/** Smaller side facts (time without a project, outside core hours, idle) aren't worth a sentence. */
const NOTABLE = 900;

const sum = <T>(rows: T[], pick: (r: T) => number) => rows.reduce((a, r) => a + pick(r), 0);
const bySize = (a: { name: string; seconds: number }, b: { name: string; seconds: number }) => b.seconds - a.seconds || a.name.localeCompare(b.name);

function top<T extends { seconds: number }>(items: T[]): [T[], Others] {
  const rest = items.slice(TOP);
  return [items.slice(0, TOP), rest.length ? { count: rest.length, seconds: sum(rest, (x) => x.seconds) } : null];
}

function period(kind: SummaryKind, date: string) {
  if (typeof date !== "string" || !validDate(date)) throw new AccessError("That date isn’t valid");
  const from = kind === "week" ? mondayOf(date) : date;
  return { from, to: kind === "week" ? addDays(from, 6) : from, first: kind === "week" ? addDays(from, -7) : from };
}

function summaryFacts(src: Source): SummaryFacts {
  const { kind, from } = src;
  const to = kind === "week" ? addDays(from, 6) : from;
  // One order for every caller, so the same rows add up to exactly the same totals.
  const all = [...src.rollups].sort((a, b) => a.date.localeCompare(b.date) || (a.projectId ?? "").localeCompare(b.projectId ?? ""));
  const rows = all.filter((r) => r.date >= from && r.date <= to);
  const current = src.today >= from && src.today <= to;

  const clients = new Map<string, SummaryFacts["clients"][number] & { byProject: Map<string, Share> }>();
  for (const r of rows) {
    const p = r.projectId ? src.projects.get(r.projectId) : undefined;
    if (!p || !r.seconds) continue;
    const c = clients.get(p.clientId) ?? { name: p.clientName, internal: p.internal, seconds: 0, projects: [], otherProjects: null, byProject: new Map() };
    c.seconds += r.seconds;
    const share = c.byProject.get(r.projectId!) ?? { name: p.name, seconds: 0 };
    share.seconds += r.seconds;
    c.byProject.set(r.projectId!, share);
    clients.set(p.clientId, c);
  }
  const [shown, otherClients] = top([...clients.values()].sort(bySize));

  const leave = new Map<string, number>();
  for (const date of datesBetween(from, to)) {
    if (!src.workingDays.includes(isoWeekday(date))) continue;
    const l = src.leave.find((x) => x.startsOn <= date && x.endsOn >= date);
    if (l) leave.set(l.type, (leave.get(l.type) ?? 0) + 1);
  }
  const worked = sum(rows, (r) => r.seconds);

  return {
    memberId: src.memberId,
    person: src.person,
    kind,
    from,
    to,
    current,
    workedSeconds: worked,
    billableSeconds: sum(rows, (r) => r.billableSeconds),
    unattributedSeconds: sum(rows.filter((r) => !r.projectId), (r) => r.seconds),
    idleSeconds: sum(rows, (r) => r.idleSeconds),
    outsideCoreSeconds: worked - sum(rows, (r) => r.coreSeconds),
    clients: shown.map(({ byProject, ...c }) => {
      const [projects, otherProjects] = top([...byProject.values()].sort(bySize));
      return { ...c, projects, otherProjects };
    }),
    otherClients,
    leave: [...leave].map(([type, days]) => ({ type, days })),
    timesheet: kind === "week" ? (src.timesheets.find((s) => s.weekStart === from)?.status ?? "missing") : null,
    previousWorkedSeconds: kind === "week" && !current ? sum(all.filter((r) => r.date < from), (r) => r.seconds) : null,
  };
}

/** A person in the admin's scope, for the day or the week (from its Monday) that holds the date. */
export function getPersonSummary(session: Session, args: { memberId: string; kind: SummaryKind; date: string }, now = Date.now(), db: Db = appDb()) {
  const { from, to, first } = period(args.kind, args.date);
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = requireAdmin(t, session);
    const member = requireMemberInScope(t, access, args.memberId);
    const { org } = access;
    await loadRollups(tx, t, org.id, first, to, [member.id]);
    await loadLeave(tx, t, org.id, from, to, [member.id]);
    if (args.kind === "week") await loadTimesheets(tx, t, org.id, from, [member.id], false);
    const clients = new Map(t.clients.map((c) => [c.id, c]));
    return summaryFacts({
      memberId: member.id,
      person: member.name.split(" ")[0]!,
      kind: args.kind,
      from,
      today: localDate(now, org.policy.timeZone),
      workingDays: org.policy.workingDays,
      rollups: t.dailyRollups.filter((r) => r.memberId === member.id),
      projects: new Map(t.projects.map((p) => [p.id, { name: p.name, clientId: p.clientId, clientName: clients.get(p.clientId)?.name ?? "", internal: clients.get(p.clientId)?.billable === false }])),
      leave: t.leave.filter((l) => l.memberId === member.id),
      timesheets: t.timesheets.filter((s) => s.memberId === member.id),
    });
  });
}

type Mine = Pick<Source, "workingDays" | "rollups" | "leave" | "timesheets"> & {
  timeZone: string;
  projects: { id: string; name: string; clientId: string; clientName: string; clientBillable: boolean }[];
};

/** The signed-in person's own day or week, whatever their role, written to them. */
export function getMySummary(session: Session, args: { kind: SummaryKind; date: string }, now = Date.now(), db: Db = appDb()) {
  const { from, to, first } = period(args.kind, args.date);
  return asAdmin(db, session.memberId, async (tx) => {
    const { rows } = await tx.execute<{ mine: Mine | null }>(sql`select app_my_summary(${first}::date, ${to}::date) as mine`);
    const mine = rows[0]?.mine;
    if (!mine) throw new AccessError("You need an active work account to see your summary.");
    return summaryFacts({
      memberId: session.memberId,
      person: null,
      kind: args.kind,
      from,
      today: localDate(now, mine.timeZone),
      workingDays: mine.workingDays,
      rollups: mine.rollups.map((r) => ({ ...r, projectId: r.projectId ?? undefined })),
      projects: new Map(mine.projects.map((p) => [p.id, { name: p.name, clientId: p.clientId, clientName: p.clientName, internal: !p.clientBillable }])),
      leave: mine.leave,
      timesheets: mine.timesheets,
    });
  });
}

const TIMESHEET = {
  draft: ["is still a draft", "still a draft"],
  submitted: ["is waiting for approval", "waiting for approval"],
  approved: ["is approved", "approved"],
  rejected: ["was sent back for changes", "sent back for changes"],
  missing: ["hasn’t been started", "not started"],
} as const;

const when = (f: SummaryFacts) => (f.kind === "day" ? longDate(f.from) : `the week of ${dayRange(f.from, addDays(f.from, 4))}`);
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
const upper = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const lower = (s: string) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
const change = (f: SummaryFacts) => {
  if (!f.previousWorkedSeconds) return null;
  const diff = f.workedSeconds - f.previousWorkedSeconds;
  return Math.abs(diff) < 60 ? null : `${hm(Math.abs(diff))} ${diff > 0 ? "more" : "less"}`;
};

/** Exactly what the provider is given: the facts, as the dashboard writes each number and name, and nothing else. */
export function factSheet(f: SummaryFacts): FactSheet {
  const notable = (seconds: number) => (seconds >= NOTABLE ? hm(seconds) : undefined);
  const others = (o: Others) => o && { count: o.count, time: hm(o.seconds) };
  return {
    person: f.person ?? "you",
    period: f.kind,
    when: when(f),
    soFar: f.current,
    worked: hm(f.workedSeconds),
    billable: hm(f.billableSeconds),
    clients: f.clients.map((c) => ({
      client: c.name,
      internal: c.internal,
      time: hm(c.seconds),
      projects: c.projects.map((p) => ({ project: p.name, time: hm(p.seconds) })),
      otherProjects: others(c.otherProjects) ?? undefined,
    })),
    otherClients: others(f.otherClients) ?? undefined,
    needsAProject: notable(f.unattributedSeconds),
    outsideCoreHours: notable(f.outsideCoreSeconds),
    idleOrAway: notable(f.idleSeconds),
    leave: f.leave.length ? f.leave : undefined,
    timesheet: f.timesheet ? TIMESHEET[f.timesheet][1] : undefined,
    weekBefore: f.previousWorkedSeconds ? hm(f.previousWorkedSeconds) : undefined,
    changeFromWeekBefore: change(f) ?? undefined,
  };
}

/** The plain-language summary written from the facts alone, shown whenever no provider is set or its rewrite is refused. */
export function factsText(f: SummaryFacts): string {
  const you = f.person === null;
  const who = f.person ?? "You";
  const was = you ? "were" : "was";
  const out: string[] = [];
  const span = f.kind === "day" ? "today" : "this week";
  if (Math.round(f.workedSeconds / 60) === 0) {
    out.push(f.current ? `${who} ${you ? "haven’t" : "hasn’t"} recorded any work ${span} yet.` : `${who} recorded no work ${f.kind === "day" ? "on" : "in"} ${when(f)}.`);
  } else {
    const head = f.current ? `${who} ${you ? "have" : "has"} worked ${hm(f.workedSeconds)} so far ${span}` : `${who} worked ${hm(f.workedSeconds)} ${f.kind === "day" ? "on" : "in"} ${when(f)}`;
    out.push(`${head}, ${Math.round(f.billableSeconds / 60) ? `${hm(f.billableSeconds)} of it billable` : "none of it billable"}.`);
    const diff = change(f);
    if (diff) out.push(`That’s ${diff} than the week before.`);
    for (const c of f.clients) {
      if (c.projects.length === 1 && !c.otherProjects) {
        out.push(`${c.name} took ${hm(c.seconds)}, all on ${c.projects[0]!.name}.`);
        continue;
      }
      const parts = c.projects.map((p) => `${p.name} (${hm(p.seconds)})`);
      if (c.otherProjects) parts.push(`${count(c.otherProjects.count, "other project")} (${hm(c.otherProjects.seconds)})`);
      out.push(`${c.name} took ${hm(c.seconds)}: ${list(parts)}.`);
    }
    if (f.otherClients) out.push(`${count(f.otherClients.count, "other client")} took ${hm(f.otherClients.seconds)}.`);
    const aside = [
      f.unattributedSeconds >= NOTABLE && `${hm(f.unattributedSeconds)} still needs a project`,
      f.outsideCoreSeconds >= NOTABLE && `${hm(f.outsideCoreSeconds)} was outside core hours`,
      f.idleSeconds >= NOTABLE && `${f.person ?? "you"} ${was} idle or away for ${hm(f.idleSeconds)}`,
    ].filter((x) => x !== false);
    if (aside.length) out.push(`${upper(list(aside))}.`);
  }
  for (const l of f.leave) out.push(f.kind === "day" ? `${who} ${was} on ${lower(l.type)}.` : `${who} took ${count(l.days, "day")} of ${lower(l.type)}.`);
  if (f.timesheet) out.push(`${you ? "Your" : `${who}’s`} timesheet ${TIMESHEET[f.timesheet][0]}.`);
  return out.join(" ");
}

/** The summary to show: the provider's rewrite when one is set up and it holds up against the facts, otherwise the facts text. */
export function summarise(f: SummaryFacts): Promise<Written> {
  return writeSummary({ key: `member:${f.memberId}:${f.kind}:${f.from}`, sheet: factSheet(f), fallback: factsText(f) });
}
