import { appDb, asAdmin, type Db } from "../db/client";
import { loadOrg, loadRollups, splitClientTime } from "../db/store";
import { addDays, datesBetween, localDate, mondayOf } from "../domain/time";
import { pages } from "../pages";
import { getCatalog, getMe, getPeople, getReviewer, getTimesheetReview, getTimesheets } from ".";
import { AccessError, membersInScope, requireAdmin, type Session } from "./access";
import { audit, validDate, ValidationError } from "./catalog";
import { getMyRole, getMyWeek, type MyWeek } from "./my-week";
import { getRoster } from "./roster";

/**
 * What someone's own Claude can answer about work. Every answer comes from the function behind the page the person would
 * open themselves, run as them, so Claude is refused exactly where they would be. Nothing here writes anything but the log.
 */
export type WorkSession = Session & { orgId: string };
type Args = Record<string, unknown>;
export type WorkTool = {
  name: string; title: string; description: string;
  properties: Record<string, object>; required?: string[];
  /** It shows other people, so the firm's log says it was read. */
  others?: boolean;
  run: (args: Args, session: WorkSession, db: Db) => Promise<Record<string, unknown>>;
};

const MOST_DAYS = 62;
const hours = (seconds: number) => Math.round(seconds / 36) / 100;
const lower = (s: string) => s.trim().toLowerCase();
const WEEK = { type: "string", format: "date", description: "Any day of the week, YYYY-MM-DD. Leave it out for this week" };
const FROM = { type: "string", format: "date", description: "First day, YYYY-MM-DD" };
const TO = { type: "string", format: "date", description: `Last day, YYYY-MM-DD, at most ${MOST_DAYS} days after the first` };
const CLIENT = { type: "string", maxLength: 120, description: "Only this client, by name" };

const STATUS = { draft: "not sent", submitted: "sent, waiting for approval", approved: "approved", rejected: "sent back to correct", missing: "not sent" } as const;

function day(value: unknown, name: string) {
  if (typeof value !== "string" || !validDate(value)) throw new ValidationError({ form: `${name} needs a date like 2031-03-03.` });
  return value;
}
function range(args: Args) {
  const from = day(args.from, "from"), to = day(args.to, "to");
  if (to < from || datesBetween(from, to).length > MOST_DAYS) throw new ValidationError({ form: `Ask for 1 to ${MOST_DAYS} days, with the first day first.` });
  return { from, to };
}
const weekOf = (args: Args, timeZone: string) => mondayOf(args.week === undefined ? localDate(Date.now(), timeZone) : day(args.week, "week"));
/** The one thing by that name, or a refusal that names nothing the person didn't already say. */
function named<T extends { name: string }>(all: T[], asked: unknown, what: string): T {
  if (typeof asked !== "string" || !asked.trim()) throw new ValidationError({ form: `Say which ${what}, by name.` });
  const exact = all.filter((x) => lower(x.name) === lower(asked));
  const found = exact.length ? exact : all.filter((x) => lower(x.name).includes(lower(asked)));
  if (found.length === 1) return found[0]!;
  throw new ValidationError({ form: found.length ? `More than one ${what} fits that. Use the full name.` : `There’s no ${what} by that name that you can see.` });
}

function byProject(week: MyWeek, dates: Set<string>, client?: string) {
  const out = new Map<string, { client: string; project: string; recorded_hours: number; entered_hours: number; days: { date: string; recorded_hours: number; entered_hours: number; notes: string[] }[] }>();
  for (const p of week.projects) {
    if (client && lower(p.clientName) !== client) continue;
    const days = week.tracked.filter((d) => dates.has(d.date)).flatMap((d) => {
      const lines = week.lines.filter((l) => l.date === d.date && l.projectId === p.id);
      const recorded = d.projects.find((x) => x.projectId === p.id)?.seconds ?? 0;
      return recorded || lines.length ? [{ date: d.date, recorded_hours: hours(recorded), entered_hours: lines.reduce((n, l) => n + l.hours, 0), notes: [...new Set(lines.map((l) => l.description.trim()).filter(Boolean))] }] : [];
    });
    if (days.length) out.set(p.id, { client: p.clientName, project: p.name, recorded_hours: days.reduce((n, d) => n + d.recorded_hours, 0), entered_hours: days.reduce((n, d) => n + d.entered_hours, 0), days });
  }
  return [...out.values()].map((x) => ({ ...x, recorded_hours: Math.round(x.recorded_hours * 100) / 100 }));
}

const MINE: WorkTool[] = [
  {
    name: "my_week", title: "See my week",
    description: "The person's own timesheet for one week: whether it was sent, what's entered for each client and project, what has no project yet, days with nothing, and the reviewer's note. Use it for “is my week ready?”.",
    properties: { week: WEEK },
    async run(args, session, db) {
      const now = await getMyWeek(session, undefined, db);
      const monday = weekOf(args, now.timeZone);
      const w = monday === now.weekStart ? now : await getMyWeek(session, monday, db);
      const today = localDate(Date.now(), w.timeZone);
      const dates = new Set(datesBetween(monday, addDays(monday, 6)));
      const entered = (date: string) => w.lines.filter((l) => l.date === date).reduce((n, l) => n + l.hours, 0);
      return {
        week_start: monday, today, status: STATUS[w.status],
        entered_hours: w.lines.reduce((n, l) => n + l.hours, 0), recorded_hours: hours(w.tracked.reduce((n, d) => n + d.seconds, 0)),
        hours_without_a_project: hours(w.tracked.reduce((n, d) => n + d.unassignedSeconds, 0)),
        working_days_with_nothing_entered: w.tracked.filter((d) => d.date <= today && w.workingDays.includes(new Date(d.date + "T00:00:00Z").getUTCDay() || 7) && !entered(d.date)).map((d) => d.date),
        reviewer_note: w.reviewNote, change_requested: w.changeRequest ?? null,
        work: byProject(w, dates),
      };
    },
  },
  {
    name: "my_time", title: "See my time",
    description: "The person's own time between two days, by client and project with the notes on each entry. Use it for “what did I do for this client?”. Time that matched no client stays on their computer and isn't here.",
    properties: { from: FROM, to: TO, client: CLIENT }, required: ["from", "to"],
    async run(args, session, db) {
      const { from, to } = range(args);
      const dates = new Set(datesBetween(from, to));
      const weeks: MyWeek[] = [];
      for (let monday = mondayOf(from); monday <= to; monday = addDays(monday, 7)) weeks.push(await getMyWeek(session, monday, db));
      const clients = [...new Map(weeks.flatMap((w) => w.projects).map((p) => [lower(p.clientName), { name: p.clientName }])).values()];
      const client = args.client === undefined ? undefined : lower(named(clients, args.client, "client").name);
      const work = weeks.flatMap((w) => byProject(w, dates, client).map((x) => ({ week_start: w.weekStart, status: STATUS[w.status], ...x })));
      return { from, to, recorded_hours: Math.round(work.reduce((n, x) => n + x.recorded_hours, 0) * 100) / 100, entered_hours: work.reduce((n, x) => n + x.entered_hours, 0), ...(client === undefined && { hours_without_a_project: hours(weeks.flatMap((w) => w.tracked).filter((d) => dates.has(d.date)).reduce((n, d) => n + d.unassignedSeconds, 0)) }), work };
    },
  },
];

const REVIEW: WorkTool[] = [
  {
    name: "weeks_to_review", title: "See weeks to review", others: true,
    description: "The weeks of the people this person reviews: who is waiting for approval, who was sent back, who hasn't sent, and who asked for a change. Use it for “what is my team waiting on?”. It can't approve or send back.",
    properties: { week: WEEK },
    async run(args, session, db) {
      const reviewer = await getReviewer(session, db);
      const week = weekOf(args, reviewer?.timeZone ?? (await getMe(session, db)).org.timeZone);
      const { people, waitingElsewhere } = await getTimesheets(session, { weekStart: week }, db);
      return {
        week_start: week,
        waiting_for_approval: people.filter((p) => p.status === "submitted").length,
        people: people.map((p) => ({ name: p.name, teams: p.teams, status: STATUS[p.status], entered_hours: p.hours, recorded_hours: hours(p.trackedSeconds), ...(p.changeRequested && { asked_for_a_change: true }) })),
        other_weeks_waiting: waitingElsewhere.map((w) => ({ week_start: w.weekStart, waiting: w.count })),
      };
    },
  },
  {
    name: "read_week", title: "Read someone’s week", others: true,
    description: "One person's sent week, by client and project, with the notes. Only for people whose weeks this person reviews.",
    properties: { person: { type: "string", maxLength: 120, description: "Their name" }, week: WEEK }, required: ["person"],
    async run(args, session, db) {
      const reviewer = await getReviewer(session, db);
      const week = weekOf(args, reviewer?.timeZone ?? (await getMe(session, db)).org.timeZone);
      const { people } = await getTimesheets(session, { weekStart: week }, db);
      const who = named(people, args.person, "person");
      if (!who.sheet || who.status === "draft" || who.status === "missing") return { name: who.name, week_start: week, status: STATUS.draft };
      const r = await getTimesheetReview(session, who.sheet.id, db);
      return {
        name: who.name, week_start: week, status: STATUS[r.status],
        work: r.rows.map((x) => ({ client: x.project.clientName, project: x.project.name, entered_hours: x.total, days: r.days.flatMap((date, i) => x.hours[i] ? [{ date, entered_hours: x.hours[i] }] : []), notes: x.descriptions })),
        recorded_hours: hours(r.trackedSeconds.reduce((n, s) => n + s, 0)),
      };
    },
  },
];

const most = <T extends { seconds: number }>(all: T[]) => all.filter((x) => x.seconds > 0).sort((a, b) => b.seconds - a.seconds).map(({ seconds, ...x }) => ({ ...x, recorded_hours: hours(seconds) }));

/** Each person's time for one client, among the people this one sees, those who have left included, as Clients counts it. */
function peopleOn(session: Session, { from, to }: { from: string; to: string }, clientId: string, db: Db) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = requireAdmin(t, session);
    const people = membersInScope(t, access, undefined, true);
    await loadRollups(tx, t, access.org.id, from, to, people.map((m) => m.id));
    await splitClientTime(tx, t, access.org, from, to);
    const clientOf = new Map(t.projects.map((p) => [p.id, p.clientId]));
    return people.map((m) => ({ name: m.name, seconds: t.dailyRollups.filter((r) => r.memberId === m.id && r.date >= from && r.date <= to && (r.projectId ? clientOf.get(r.projectId) : r.clientId) === clientId).reduce((n, r) => n + r.seconds, 0) }));
  });
}

const PEOPLE: WorkTool[] = [
  {
    name: "people_time", title: "See people’s time", others: true,
    description: "Hours for each person this person may see, between two days, for everything or one client.",
    properties: { from: FROM, to: TO, client: CLIENT }, required: ["from", "to"],
    async run(args, session, db) {
      const r = range(args);
      if (args.client === undefined) return { ...r, people: most((await getPeople(session, r, db)).map(({ name, teams, seconds }) => ({ name, teams, seconds }))) };
      const client = named((await getMe(session, db)).clients, args.client, "client");
      return { ...r, client: client.name, people: most(await peopleOn(session, r, client.id, db)) };
    },
  },
  {
    name: "client_time", title: "See clients’ time", others: true,
    description: "Hours for each client and project between two days, from the people this person may see.",
    properties: { from: FROM, to: TO, client: CLIENT }, required: ["from", "to"],
    async run(args, session, db) {
      const r = range(args);
      const all = (await getCatalog(session, r, db)).clients;
      const some = args.client === undefined ? all : [named(all, args.client, "client")];
      return { ...r, clients: some.filter((c) => c.seconds > 0 || args.client !== undefined).sort((a, b) => b.seconds - a.seconds).map((c) => ({ client: c.name, recorded_hours: hours(c.seconds), projects: c.projects.filter((p) => p.seconds > 0).map((p) => ({ project: p.name, recorded_hours: hours(p.seconds), people: p.people })) })) };
    },
  },
];

const ROSTER: WorkTool = {
  name: "staff_list", title: "See the staff list", others: true,
  description: "Who has joined Daylens, and whose week was sent, with the week's total hours. It never shows what anyone worked on.",
  properties: { week: { ...WEEK, description: "Any day of the week, YYYY-MM-DD. Leave it out for last week" } },
  async run(args, session, db) {
    const r = await getRoster(session, args.week === undefined ? undefined : day(args.week, "week"), db);
    return { week_start: r.week, people: r.people.map((p) => ({ name: p.name, active: p.active, joined: p.joined, week_sent: p.sent, hours: Number(p.hours) })) };
  },
};

/** The tools this person's level opens today, asked again on every request, so a change to it counts at once. */
export async function workTools(session: Session, db: Db = appDb()): Promise<WorkTool[]> {
  const role = await getMyRole(session, db);
  if (!role) throw new AccessError("You’re not a member of this organisation");
  if (role === "employee") return MINE;
  if (role === "approver") return (await getReviewer(session, db)) ? [...MINE, ...REVIEW] : MINE;
  let open: string[];
  try {
    open = pages(await getMe(session, db));
  } catch (e) {
    // An admin who hasn't been given any team still has a week of their own.
    if (e instanceof AccessError) return MINE;
    throw e;
  }
  return [...MINE, ...(open.includes("/timesheets") ? REVIEW : []), ...(open.includes("/people") ? PEOPLE : []), ...(open.includes("/roster") ? [ROSTER] : [])];
}

/** Runs one, and leaves a line in the firm's log when it showed other people. */
export async function runWork(tool: WorkTool, args: Args, session: WorkSession, db: Db = appDb()) {
  const unknown = Object.keys(args).find((k) => !(k in tool.properties));
  if (unknown) throw new ValidationError({ form: "That isn’t something this tool takes." });
  const out = await tool.run(args, session, db);
  if (tool.others) await db.transaction((tx) => audit(tx, { org: { id: session.orgId }, member: { id: session.memberId } }, "claude.read", `member:${session.memberId}`, tool.title));
  return out;
}
