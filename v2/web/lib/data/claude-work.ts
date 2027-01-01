import { and, eq, inArray, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db } from "../db/client";
import { clients as clientRows, orgs } from "../db/schema";
import { emptyTables, loadOrg, loadRollups, splitClientTime } from "../db/store";
import type { Org } from "../domain/model";
import { addDays, datesBetween, isoWeekday, localDate, mondayOf } from "../domain/time";
import { roundHours } from "../format";
import { pages } from "../pages";
import { getMe, getReviewer, getTimesheetReview, getTimesheets } from ".";
import { AccessError, membersInScope, requireAdmin, type Session } from "./access";
import { audit, validDate, ValidationError } from "./catalog";
import { getMyRole, getMyWeek, odooNames, type MyWeek } from "./my-week";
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
const hours = roundHours;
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
function named<T extends { name: string; archivedAt?: unknown }>(all: T[], asked: unknown, what: string): T {
  if (typeof asked !== "string" || !asked.trim()) throw new ValidationError({ form: `Say which ${what}, by name.` });
  const exact = all.filter((x) => lower(x.name) === lower(asked));
  const live = exact.filter((x) => !x.archivedAt);
  const found = live.length ? live : exact.length ? exact : all.filter((x) => lower(x.name).includes(lower(asked)));
  if (found.length === 1) return found[0]!;
  throw new ValidationError({ form: found.length ? `More than one ${what} fits that. Use the full name.` : `There’s no ${what} by that name that you can see.` });
}

type Day = { date: string; seconds: number; entered: number; stuck: number; notes: Set<string> };
type Work = { client: string | null; project: string | null; odooName?: string; days: Map<string, Day> };
const inOdoo = (name?: string) => (name ? { odoo_name: name } : {});

/**
 * The person's own time between two days, all of it: what the timesheet can take, and also time on a project they aren't
 * on or for a client without a project, which My week adds up as "without a project". Left out, a client's hours would be
 * too low and nobody would know.
 */
async function ownTime(session: WorkSession, from: string, to: string, weeks: MyWeek[], db: Db) {
  const mine = await asAdmin(db, session.memberId, async (tx) =>
    (await tx.execute<{ mine: { rollups: { date: string; projectId: string | null; seconds: number; coreSeconds: number; billableSeconds: number; idleSeconds: number }[]; projects: { id: string; name: string; clientId: string; clientName: string }[] } | null }>(
      sql`select app_my_summary(${from}::date, ${to}::date) as mine`)).rows[0]?.mine);
  if (!mine) throw new AccessError("You need an active work account to see your time.");
  const { orgId, memberId } = session;
  const t = emptyTables();
  t.dailyRollups = mine.rollups.map(({ projectId, ...r }) => ({ ...r, orgId, memberId, ...(projectId && { projectId }) }));
  const names = new Map(mine.projects.map((p) => [p.id, { client: p.clientName, project: p.name }]));
  const clients = new Map<string, string>();
  // Only their own blocks, on the server's connection, because an employee's can't read blocks.
  if (t.dailyRollups.some((r) => !r.projectId && r.seconds > 0)) await db.transaction(async (tx) => {
    const [org] = await tx.select().from(orgs).where(eq(orgs.id, orgId));
    await splitClientTime(tx, t, org as Org, from, to);
    const ids = [...new Set(t.dailyRollups.flatMap((r) => r.clientId ?? []))];
    if (ids.length) for (const c of await tx.select({ id: clientRows.id, name: clientRows.name }).from(clientRows).where(and(eq(clientRows.orgId, orgId), inArray(clientRows.id, ids)))) clients.set(c.id, c.name);
  });
  const out = new Map<string, Work>();
  const at = (key: string, client: string | null, project: string | null, date: string) => {
    const work = out.get(key) ?? out.set(key, { client, project, days: new Map() }).get(key)!;
    return work.days.get(date) ?? work.days.set(date, { date, seconds: 0, entered: 0, stuck: 0, notes: new Set() }).get(date)!;
  };
  for (const w of weeks) for (const p of w.projects) {
    names.set(p.id, { client: p.clientName, project: p.name });
    for (const l of w.lines) if (l.projectId === p.id && l.date >= from && l.date <= to) {
      const d = at(p.id, p.clientName, p.name, l.date);
      d.entered += l.hours;
      if (l.description.trim()) d.notes.add(l.description.trim());
    }
  }
  const onIt = new Set(weeks.flatMap((w) => w.projects.flatMap((p) => p.dates.map((date) => p.id + date))));
  for (const r of t.dailyRollups) {
    if (r.seconds <= 0 || r.date < from || r.date > to) continue;
    const named = r.projectId ? names.get(r.projectId) : r.clientId ? { client: clients.get(r.clientId) ?? null, project: null } : null;
    const d = at(r.projectId ? r.projectId : r.clientId ?? "", named?.client ?? null, named?.project ?? null, r.date);
    d.seconds += r.seconds;
    if (!(r.projectId && onIt.has(r.projectId + r.date))) d.stuck += r.seconds;
  }
  // What was entered before they came off a project is on the timesheet already.
  for (const w of out.values()) for (const d of w.days.values()) d.stuck = Math.max(0, d.stuck - d.entered * 3600);
  const odoo = await odooNames(db, [...out.keys()].filter((id) => names.has(id)));
  return [...out].map(([id, w]) => ({ ...w, odooName: odoo.get(id) }));
}
const seconds = (work: Work[]) => work.reduce((n, w) => n + [...w.days.values()].reduce((m, d) => m + d.seconds, 0), 0);
const entered = (work: Work[]) => work.reduce((n, w) => n + [...w.days.values()].reduce((m, d) => m + d.entered, 0), 0);
const stuck = (work: Work[]) => work.reduce((n, w) => n + [...w.days.values()].reduce((m, d) => m + d.stuck, 0), 0);
const told = (work: Work[]) => work.map((w) => ({
  client: w.client ?? "No client", project: w.project ?? "No project", ...inOdoo(w.odooName), recorded_hours: hours(seconds([w])), entered_hours: entered([w]),
  ...(stuck([w]) > 0 && { hours_they_cant_enter: hours(stuck([w])) }),
  days: [...w.days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({ date: d.date, recorded_hours: hours(d.seconds), entered_hours: d.entered, notes: [...d.notes] })),
})).sort((a, b) => b.recorded_hours - a.recorded_hours);

const MINE: WorkTool[] = [
  {
    name: "my_week", title: "See my week",
    description: "The person's own timesheet for one week: whether it was sent, what's entered and recorded for each client and project, days with nothing entered, and the reviewer's note. filled_in_by_daylens means the entries are Daylens's own and the person hasn't checked them yet. Use it for “is my week ready?”.",
    properties: { week: WEEK },
    async run(args, session, db) {
      const now = await getMyWeek(session, undefined, db);
      const monday = weekOf(args, now.timeZone);
      const w = monday === now.weekStart ? now : await getMyWeek(session, monday, db);
      const today = localDate(Date.now(), w.timeZone);
      const work = await ownTime(session, monday, addDays(monday, 6), [w], db);
      const filled = new Set(work.flatMap((x) => [...x.days.values()].filter((d) => d.entered > 0).map((d) => d.date)));
      return {
        week_start: monday, today, status: STATUS[w.status], ...(!w.id && { filled_in_by_daylens: true }),
        entered_hours: entered(work), recorded_hours: hours(seconds(work)),
        recorded_hours_they_cant_enter: hours(stuck(work)),
        working_days_with_nothing_entered: w.tracked.filter((d) => d.date <= today && w.workingDays.includes(isoWeekday(d.date)) && !filled.has(d.date)).map((d) => d.date),
        reviewer_note: w.reviewNote, change_requested: w.changeRequest ?? null,
        work: told(work),
      };
    },
  },
  {
    name: "my_time", title: "See my time",
    description: "The person's own time between two days, by client and project with the notes on each entry. Use it for “what did I do for this client?”. recorded_hours is the whole of it. hours_they_cant_enter is time with no project, or on a project they weren't on that day, so it can't go on their timesheet as it is.",
    properties: { from: FROM, to: TO, client: CLIENT }, required: ["from", "to"],
    async run(args, session, db) {
      const { from, to } = range(args);
      const weeks: MyWeek[] = [];
      for (let monday = mondayOf(from); monday <= to; monday = addDays(monday, 7)) weeks.push(await getMyWeek(session, monday, db));
      const all = await ownTime(session, from, to, weeks, db);
      const known = [...new Map([...all.flatMap((w) => w.client ?? []), ...weeks.flatMap((w) => w.projects.map((p) => p.clientName))].map((name) => [lower(name), { name }])).values()];
      const client = args.client === undefined ? undefined : named(known, args.client, "client").name;
      const work = client === undefined ? all : all.filter((w) => w.client === client);
      return {
        from, to, ...(client !== undefined && { client }), recorded_hours: hours(seconds(work)), entered_hours: entered(work),
        weeks: weeks.map((w) => ({ week_start: w.weekStart, status: STATUS[w.status], ...(!w.id && { filled_in_by_daylens: true }) })), work: told(work),
      };
    },
  },
];

const REVIEW: WorkTool[] = [
  {
    name: "weeks_to_review", title: "See weeks to review", others: true,
    description: "The weeks of the people this person reviews: who is waiting for approval, who was sent back, and who asked for a change. When missing_not_shown is there, people who haven't sent aren't in the list, so never say everyone has. Use it for “what is my team waiting on?”. It can't approve or send back.",
    properties: { week: WEEK },
    async run(args, session, db) {
      const reviewer = await getReviewer(session, db);
      const week = weekOf(args, reviewer?.timeZone ?? (await getMe(session, db)).org.timeZone);
      const { people, waitingElsewhere } = await getTimesheets(session, { weekStart: week }, db);
      return {
        week_start: week, ...(reviewer && { missing_not_shown: true }),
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
      const odoo = await odooNames(db, r.rows.map((x) => x.projectId));
      return {
        name: who.name, week_start: week, status: STATUS[r.status],
        work: r.rows.map((x) => ({ client: x.project.clientName, project: x.project.name, ...inOdoo(odoo.get(x.projectId)), entered_hours: x.total, days: r.days.flatMap((date, i) => x.hours[i] ? [{ date, entered_hours: x.hours[i] }] : []), notes: x.descriptions })),
        recorded_hours: hours(r.trackedSeconds.reduce((n, s) => n + s, 0)),
      };
    },
  },
];

/** Everything the people this one sees recorded, those who have left included, with each client's part of the time that had no project. */
function seen(session: Session, { from, to }: { from: string; to: string }, db: Db) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = requireAdmin(t, session);
    const people = new Map(membersInScope(t, access, undefined, true).map((m) => [m.id, m]));
    await loadRollups(tx, t, access.org.id, from, to, [...people.keys()]);
    await splitClientTime(tx, t, access.org, from, to);
    const projects = new Map(t.projects.map((p) => [p.id, p]));
    const teams = new Map(t.teams.map((x) => [x.id, x.name]));
    return {
      clients: t.clients.filter((c) => c.orgId === access.org.id),
      rows: t.dailyRollups.filter((r) => people.has(r.memberId) && r.seconds > 0).map((r) => {
        const project = r.projectId ? projects.get(r.projectId) : undefined;
        return { person: people.get(r.memberId)!, clientId: project?.clientId ?? r.clientId, project: project?.name ?? "No project", odooName: project?.odooName, seconds: r.seconds };
      }),
      teamsOf: (id: string) => t.teamMembers.flatMap((r) => (r.memberId === id ? teams.get(r.teamId) ?? [] : [])),
    };
  }, { isolationLevel: "repeatable read" });
}
const total = (rows: { seconds: number }[]) => rows.reduce((n, r) => n + r.seconds, 0);
const by = <R extends { seconds: number }, K>(rows: R[], key: (r: R) => K) => [...Map.groupBy(rows, key)].sort((a, b) => total(b[1]) - total(a[1]));

const PEOPLE: WorkTool[] = [
  {
    name: "people_time", title: "See people’s time", others: true,
    description: "Hours for each person this person may see, between two days, for everything or one client.",
    properties: { from: FROM, to: TO, client: CLIENT }, required: ["from", "to"],
    async run(args, session, db) {
      const r = range(args), { clients, rows, teamsOf } = await seen(session, r, db);
      const client = args.client === undefined ? undefined : named(clients, args.client, "client");
      return {
        ...r, ...(client && { client: client.name }),
        people: by(client ? rows.filter((x) => x.clientId === client.id) : rows, (x) => x.person).map(([p, own]) => ({
          name: p.name, teams: teamsOf(p.id), ...(p.status !== "active" && { has_left: true }), recorded_hours: hours(total(own)),
          ...(client && { projects: by(own, (x) => JSON.stringify([x.project, x.odooName])).map(([, some]) => ({ project: some[0]!.project, ...inOdoo(some[0]!.odooName), recorded_hours: hours(total(some)) })) }),
        })),
      };
    },
  },
  {
    name: "client_time", title: "See clients’ time", others: true,
    description: "Hours for each client and project between two days, from the people this person may see.",
    properties: { from: FROM, to: TO, client: CLIENT }, required: ["from", "to"],
    async run(args, session, db) {
      const r = range(args), { clients, rows } = await seen(session, r, db);
      const one = args.client === undefined ? undefined : named(clients, args.client, "client");
      const names = new Map(clients.map((c) => [c.id, c.name]));
      const some = one ? rows.filter((x) => x.clientId === one.id) : rows;
      return {
        ...r, ...(one && !some.length && { client: one.name, recorded_hours: 0 }),
        clients: by(some, (x) => x.clientId).map(([id, own]) => ({
          client: (id && names.get(id)) ?? "No client", recorded_hours: hours(total(own)),
          projects: by(own, (x) => JSON.stringify([x.project, x.odooName])).map(([, part]) => ({ project: part[0]!.project, ...inOdoo(part[0]!.odooName), recorded_hours: hours(total(part)), people: new Set(part.map((x) => x.person.id)).size })),
        })),
      };
    },
  },
];

const ROSTER: WorkTool = {
  name: "staff_list", title: "See the staff list", others: true,
  description: "Who has joined Daylens, and whose week was sent, with the week's total hours. It never shows what anyone worked on.",
  properties: { week: { ...WEEK, description: "Any day of the week, YYYY-MM-DD. Leave it out for last week" } },
  async run(args, session, db) {
    const r = await getRoster(session, args.week === undefined ? undefined : mondayOf(day(args.week, "week")), db);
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
