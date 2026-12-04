import type Anthropic from "@anthropic-ai/sdk";
import { getAttendance, getCatalog, getOverview, getPeople, getPerson, getTimesheets, getWork } from "../data";
import { AccessError, type Session } from "../data/access";
import type { Directory, WorkBy, WorkHours } from "../data/ask";
import type { Range } from "../data/queries";
import type { Db } from "../db/client";
import { addDays, datesBetween, localDate, mondayOf } from "../domain/time";
import { clock, dayRange, hrs, longDate, monthName, shortDate, weekdayName } from "../format";

/**
 * The tools Ask's model calls. Each reads through the data module as the signed-in admin, so the module's scope and
 * row-level security bound every fact, and names people, teams, clients and projects by the short ids in the directory,
 * so nothing outside it can be asked for.
 */

import { projectName, type Card, type Chip, type CardRow, type Kind, type Names, type Result } from "./shared";

export type Ctx = { session: Session; db?: Db; dir: Directory; names: Names; now: number; results: Result[] };

/** A tool call the model got wrong, handed back to it to correct. */
export class ToolError extends Error {}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const h = (seconds: number) => Math.round(seconds / 360) / 10;
const share = (x: number | null) => (x === null ? null : Math.round(x * 100));
const qs = (path: string, params: Record<string, string | undefined>) => {
  const q = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
  return q ? `${path}?${q}` : path;
};

type Span = "day" | "week" | "month" | "range";
function spanOf({ from, to }: Range): Span {
  if (from === to) return "day";
  if (mondayOf(from) === from && addDays(from, 6) === to) return "week";
  if (from.endsWith("-01") && addDays(to, 1).endsWith("-01") && from.slice(0, 7) === to.slice(0, 7)) return "month";
  return "range";
}

/** "this week", "week of 16–20 November", "October", "Thursday 26 November", "3–12 November". */
export function periodName(r: Range, today: string): string {
  const span = spanOf(r);
  if (span === "day") return r.from === today ? "today" : longDate(r.from);
  if (span === "week") return r.from === mondayOf(today) ? "this week" : `week of ${dayRange(r.from, addDays(r.from, 4))}`;
  if (span === "month") return r.from === today.slice(0, 8) + "01" ? "this month" : monthName(r.from);
  return dayRange(r.from, r.to);
}

/** The dates a card's title shows: a week's working days, a month's first to last. */
function dates(r: Range): string {
  const span = spanOf(r);
  if (span === "day") return longDate(r.from);
  return span === "week" ? dayRange(r.from, addDays(r.from, 4)) : dayRange(r.from, r.to);
}

const viewKind = (r: Range) => (spanOf(r) === "range" ? "week" : spanOf(r));
export const personHref = (id: string, r: Range) => qs(`/people/${id}`, { range: viewKind(r), date: r.from });
export const overviewHref = (r: Range, f: { team?: string; client?: string; project?: string; billable?: boolean } = {}) =>
  qs("/overview", { period: viewKind(r), date: r.from, team: f.team, client: f.client, project: f.project, billable: f.billable === undefined ? undefined : f.billable ? "billable" : "non-billable" });
export const peopleHref = (r: Range, f: { team?: string; client?: string } = {}) => qs("/people", { date: r.from, team: f.team, client: f.client });
export function clientHref(dir: Directory, clientId: string) {
  const project = dir.projects.filter((p) => p.clientId === clientId).sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name))[0];
  return project ? qs("/clients", { project: project.id }) : "/clients";
}

function range(input: Record<string, unknown>): Range {
  const { from, to } = input;
  if (typeof from !== "string" || typeof to !== "string" || !DATE.test(from) || !DATE.test(to)) throw new ToolError("from and to are dates, YYYY-MM-DD.");
  return { from, to };
}

function pick(ctx: Ctx, value: unknown, kind: Kind): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = typeof value === "string" ? ctx.names.byAlias.get(value) : undefined;
  if (!n || n.kind !== kind) throw new ToolError(`There’s no ${kind} “${String(value)}” in what this admin can see. Use a ${kind} id from the directory.`);
  return n.id;
}

const nameOf = (ctx: Ctx, id: string) => ctx.names.byAlias.get(ctx.names.alias.get(id) ?? "")?.name ?? "";

/** The largest rows, then the rest as one, so a card stays short. */
function topRows<T extends { seconds: number }>(rows: T[], row: (x: T) => Omit<CardRow, "share">, keep = 5): CardRow[] {
  const max = Math.max(1, ...rows.map((r) => r.seconds));
  const shown = rows.length > keep + 1 ? rows.slice(0, keep) : rows;
  const rest = rows.slice(shown.length);
  const out = shown.map((x) => ({ ...row(x), share: x.seconds / max }));
  if (rest.length) {
    const s = rest.reduce((a, x) => a + x.seconds, 0);
    out.push({ label: `${rest.length} others`, value: hrs(s), share: s / max, href: null });
  }
  return out;
}

const FROM = { type: "string", description: "First day, YYYY-MM-DD." };
const TO = { type: "string", description: "Last day, YYYY-MM-DD, inclusive; at most 62 days from the first." };
const TEAM = { type: "string", description: "Only this team: a team id from the directory, such as t1." };
const PERSON = { type: "string", description: "A person id from the directory, such as p1." };
const CLIENT = { type: "string", description: "Only this client: a client id from the directory, such as c1." };
const PROJECT = { type: "string", description: "Only this project: a project id from the directory, such as j1." };
const object = (properties: Record<string, unknown>, required: string[]) => ({ type: "object" as const, properties, required, additionalProperties: false });

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "work",
    description:
      "Tracked work time added up from the activity record, grouped one way. Use it for hours on a client, project, person or team, time in an app (Outlook is email, Teams is meetings and chat) or on a website, billable time, and time inside or outside core hours or in the evenings. Filters combine.",
    input_schema: object(
      {
        from: FROM,
        to: TO,
        group_by: { type: "string", enum: ["person", "project", "client", "app", "site", "day"] },
        person: PERSON,
        team: TEAM,
        client: CLIENT,
        project: PROJECT,
        app: { type: "string", description: "Only time in this app, such as Outlook, Excel or Teams." },
        billable: { type: "boolean", description: "Only time on billable projects (true) or on non-billable ones (false)." },
        hours: { type: "string", enum: ["all", "core", "outside_core", "evenings"], description: "Part of the day. Evenings run from the end of core hours to midnight." },
      },
      ["from", "to", "group_by"],
    ),
  },
  {
    name: "people",
    description:
      "Each person over a range, as on the People screen: hours, billable share of their time with a project, core-hours coverage, idle time, time outside core hours, time that still needs a project, and for a Monday-to-Sunday week their timesheet status.",
    input_schema: object({ from: FROM, to: TO, team: TEAM, client: { ...CLIENT, description: "Only people who worked for this client." } }, ["from", "to"]),
  },
  {
    name: "person",
    description:
      "One person's work over a range, as on their page: hours by project; for seven days or fewer each stretch of work with what it was, when it ran and its project; first and last activity; apps and websites; and for a Monday-to-Sunday week their timesheet.",
    input_schema: object({ person: PERSON, from: FROM, to: TO }, ["person", "from", "to"]),
  },
  {
    name: "timesheets",
    description:
      "Timesheets for one week, which starts on a Monday: each person's status (waiting for approval, sent back, approved, draft or not started), the hours they claimed, billable hours and the time Daylens tracked; and the other weeks with timesheets waiting for approval.",
    input_schema: object(
      {
        week: { type: "string", description: "The Monday the week starts, YYYY-MM-DD." },
        team: TEAM,
        status: { type: "string", enum: ["submitted", "rejected", "approved", "draft", "missing"], description: "Only this status. submitted is waiting for approval; missing is not started." },
      },
      ["week"],
    ),
  },
  {
    name: "attendance",
    description: "Leave recorded and days worked over a range, and the days that don't add up: leave with activity, or a past working day with neither.",
    input_schema: object({ from: FROM, to: TO, team: TEAM }, ["from", "to"]),
  },
  {
    name: "projects",
    description: "Every client and project with its code and billable flag, hours in the range, how many people worked on it, and who it's assigned to.",
    input_schema: object({ from: FROM, to: TO }, ["from", "to"]),
  },
  {
    name: "overview",
    description:
      "The firm, or one team, over a range: total hours, billable hours, hours with and without a project, core-hours coverage, hours by client, who is working right now and on what, and for a week how many timesheets aren't in.",
    input_schema: object({ from: FROM, to: TO, team: TEAM }, ["from", "to"]),
  },
];

const BY: WorkBy[] = ["person", "project", "client", "app", "site", "day"];
const HOURS: WorkHours[] = ["all", "core", "outside_core", "evenings"];
const STATUSES = ["submitted", "rejected", "approved", "draft", "missing"] as const;
const SHEET = { submitted: "waiting for approval", rejected: "sent back", approved: "approved", draft: "draft", missing: "not started" };
const TAB = { submitted: ["submitted", "Waiting for you"], rejected: ["rejected", "Sent back"], approved: ["approved", "Approved"], draft: ["missing", "Not sent yet"], missing: ["missing", "Not sent yet"] } as const;

type Run = { output: unknown; view: Chip; card: Card | null; range: Range };

async function work(ctx: Ctx, input: Record<string, unknown>): Promise<Run> {
  const r = range(input);
  const by = BY.find((x) => x === input.group_by);
  if (!by) throw new ToolError(`group_by is one of ${BY.join(", ")}.`);
  const hours = input.hours === undefined ? "all" : HOURS.find((x) => x === input.hours);
  if (!hours) throw new ToolError(`hours is one of ${HOURS.join(", ")}.`);
  const memberId = pick(ctx, input.person, "person");
  const teamId = pick(ctx, input.team, "team");
  const clientId = pick(ctx, input.client, "client");
  const projectId = pick(ctx, input.project, "project");
  const app = typeof input.app === "string" && input.app.trim() ? input.app.trim() : undefined;
  const billable = typeof input.billable === "boolean" ? input.billable : undefined;
  const w = await getWork(ctx.session, { ...r, by, hours, memberId, teamId, clientId, projectId, app, billable }, ctx.db);

  const today = localDate(ctx.now, ctx.dir.org.policy.timeZone);
  const period = periodName(r, today);
  const subject = memberId ? nameOf(ctx, memberId) : projectId ? nameOf(ctx, projectId) : clientId ? nameOf(ctx, clientId) : teamId ? `${nameOf(ctx, teamId)} team` : ctx.dir.org.shortName;
  const quals = [
    app && ` in ${app}`,
    { all: "", core: ", core hours", outside_core: ", outside core hours", evenings: ", evenings" }[hours],
    billable === undefined ? "" : billable ? ", billable" : ", non-billable",
  ].join("");
  const view: Chip = memberId
    ? { label: `${nameOf(ctx, memberId)} · ${period}`, href: personHref(memberId, r), icon: "people" }
    : projectId
      ? { label: `${ctx.dir.projects.find((p) => p.id === projectId)!.name} · ${period}`, href: qs("/clients", { project: projectId }), icon: "briefcase" }
      : clientId
        ? { label: `${nameOf(ctx, clientId)} · ${period}`, href: clientHref(ctx.dir, clientId), icon: "briefcase" }
        : by === "person" && spanOf(r) === "week"
          ? { label: `${teamId ? `${nameOf(ctx, teamId)} team` : "People"} · ${period}`, href: peopleHref(r, { team: teamId }), icon: "people" }
          : { label: `${teamId ? `${nameOf(ctx, teamId)} team` : "Overview"} · ${period}`, href: overviewHref(r, { team: teamId, billable }), icon: "overview" };
  const rowHref = (key: string): string | null => {
    if (!key) return null;
    if (by === "person") return personHref(key, r);
    if (by === "project") return qs("/clients", { project: key });
    if (by === "client") return clientHref(ctx.dir, key);
    if (by === "day") return memberId ? personHref(memberId, { from: key, to: key }) : overviewHref({ from: key, to: key }, { team: teamId });
    return null;
  };
  const short = datesBetween(r.from, r.to).length <= 7;
  const dayLabel = (d: string) => (short ? weekdayName(d) : shortDate(d));
  const rows = by === "day" ? w.rows.filter((x) => x.seconds > 0) : w.rows;
  const card: Card | null =
    rows.length && (by !== "day" || rows.length <= 7)
      ? {
          title: `${subject}${quals} · ${dates(r)}`,
          total: hrs(w.totalSeconds),
          rows: topRows(rows, (x) => ({ label: by === "day" ? dayLabel(x.key) : x.label, value: hrs(x.seconds), href: rowHref(x.key) }), by === "day" ? 7 : 5),
        }
      : null;
  const ids = by === "person" || by === "project" || by === "client";
  return {
    view,
    card,
    range: r,
    output: {
      from: r.from,
      to: r.to,
      hours: h(w.totalSeconds),
      billable_hours: h(w.billableSeconds),
      people_with_time: w.people,
      rows: w.rows.slice(0, 40).map((x) => ({ ...(ids && x.key ? { id: ctx.names.alias.get(x.key) } : {}), name: by === "day" ? `${x.key} ${weekdayName(x.key)}` : x.label, hours: h(x.seconds) })),
      ...(w.rows.length > 40 ? { more_rows: w.rows.length - 40 } : {}),
    },
  };
}

async function people(ctx: Ctx, input: Record<string, unknown>): Promise<Run> {
  const r = range(input);
  const teamId = pick(ctx, input.team, "team");
  const clientId = pick(ctx, input.client, "client");
  const rows = (await getPeople(ctx.session, { ...r, teamId, clientId }, ctx.now, ctx.db)).sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name));
  const today = localDate(ctx.now, ctx.dir.org.policy.timeZone);
  const scope = teamId ? `${nameOf(ctx, teamId)} team` : "People";
  return {
    range: r,
    view:
      spanOf(r) === "week"
        ? { label: `${scope} · ${periodName(r, today)}`, href: peopleHref(r, { team: teamId, client: clientId }), icon: "people" }
        : { label: `${teamId ? scope : "Overview"} · ${periodName(r, today)}`, href: overviewHref(r, { team: teamId, client: clientId }), icon: "overview" },
    card: rows.length ? { title: `${scope} · ${dates(r)}`, total: hrs(rows.reduce((a, x) => a + x.seconds, 0)), rows: topRows(rows, (x) => ({ label: x.name, value: hrs(x.seconds), href: personHref(x.memberId, r) })) } : null,
    output: rows.map((x) => ({
      id: ctx.names.alias.get(x.memberId),
      name: x.name,
      teams: x.teams,
      hours: h(x.seconds),
      billable_percent: share(x.billableShare),
      core_hours_coverage_percent: share(x.coverage),
      idle_hours: h(x.idleSeconds),
      outside_core_hours: h(x.outsideCoreSeconds),
      needs_project_hours: h(x.unattributedSeconds),
      ...(x.timesheet ? { timesheet: SHEET[x.timesheet] } : {}),
    })),
  };
}

async function person(ctx: Ctx, input: Record<string, unknown>): Promise<Run> {
  const r = range(input);
  const memberId = pick(ctx, input.person, "person");
  if (!memberId) throw new ToolError("person is required.");
  const p = await getPerson(ctx.session, { ...r, memberId }, ctx.now, ctx.db);
  const tz = ctx.dir.org.policy.timeZone;
  const label = (id: string | null | undefined) => (id && p.projects[id] ? projectName(p.projects[id]) : "Needs a project");
  const today = localDate(ctx.now, tz);
  return {
    range: r,
    view: { label: `${p.member.name} · ${periodName(r, today)}`, href: personHref(memberId, r), icon: "people" },
    card: p.byProject.length
      ? { title: `${p.member.name} · ${dates(r)}`, total: hrs(p.totals.seconds), rows: topRows(p.byProject, (x) => ({ label: label(x.projectId), value: hrs(x.seconds), href: x.projectId ? qs("/clients", { project: x.projectId }) : null })) }
      : null,
    output: {
      name: p.member.name,
      title: p.member.title,
      teams: p.member.teams,
      hours: h(p.totals.seconds),
      billable_hours: h(p.totals.billableSeconds),
      core_hours_coverage_percent: share(p.totals.coverage),
      outside_core_hours: h(p.totals.outsideCoreSeconds),
      idle_hours: h(p.totals.idleSeconds),
      projects: p.byProject.map((x) => ({ ...(x.projectId ? { id: ctx.names.alias.get(x.projectId) } : {}), name: label(x.projectId), hours: h(x.seconds) })),
      days: p.days.filter((d) => d.seconds > 0).map((d) => ({ date: `${d.date} ${weekdayName(d.date)}`, hours: h(d.seconds), mostly: d.topProjectId ? label(d.topProjectId) : null })),
      work: p.entries.flatMap((e) =>
        e.kind === "work"
          ? [{ date: localDate(e.start, tz), from: clock(e.start, tz), to: clock(e.end, tz), what: e.label, ...(e.summary ? { summary: e.summary } : {}), project: label(e.projectId) }]
          : [],
      ),
      first_activity: p.firstSeen === null ? null : `${localDate(p.firstSeen, tz)} ${clock(p.firstSeen, tz)}`,
      last_activity: p.lastSeen === null ? null : `${localDate(p.lastSeen, tz)} ${clock(p.lastSeen, tz)}`,
      apps: p.apps.map((a) => ({ name: a.name, hours: h(a.seconds) })),
      websites: p.sites.map((a) => ({ name: a.name, hours: h(a.seconds) })),
      timesheet: p.timesheet && { status: SHEET[p.timesheet.status], claimed_hours: p.timesheet.hours, projects: p.timesheet.projects },
    },
  };
}

async function timesheets(ctx: Ctx, input: Record<string, unknown>): Promise<Run> {
  if (typeof input.week !== "string" || !DATE.test(input.week)) throw new ToolError("week is the Monday it starts, YYYY-MM-DD.");
  const week = mondayOf(input.week);
  const teamId = pick(ctx, input.team, "team");
  const status = input.status === undefined ? undefined : STATUSES.find((s) => s === input.status);
  if (input.status !== undefined && !status) throw new ToolError(`status is one of ${STATUSES.join(", ")}.`);
  const q = await getTimesheets(ctx.session, { weekStart: week, teamId }, ctx.db);
  const r = { from: week, to: addDays(week, 6) };
  const rows = q.people.filter((x) => !status || x.status === status || (status === "missing" && x.status === "draft") || (status === "draft" && x.status === "missing"));
  const today = localDate(ctx.now, ctx.dir.org.policy.timeZone);
  const [tab, tabName] = status ? TAB[status] : ["submitted", "Timesheets"];
  const count = (s: keyof typeof SHEET) => q.people.filter((x) => x.status === s).length;
  return {
    range: r,
    view: { label: `${tabName} · ${periodName(r, today)}`, href: qs("/timesheets", { date: week, team: teamId, tab: status ? tab : undefined }), icon: "timesheet" },
    card: rows.length
      ? {
          title: `${status ? tabName : "Timesheets"} · ${dates(r)}`,
          total: `${rows.length} ${rows.length === 1 ? "person" : "people"}`,
          rows: rows.slice(0, 8).map((x) => ({ label: x.name, value: x.status === "missing" ? "Not started" : x.status === "draft" ? "Draft" : `${hrs(x.hours * 3600)} claimed`, share: null, href: personHref(x.memberId, r) })),
        }
      : null,
    output: {
      week: r,
      counts: Object.fromEntries(STATUSES.map((s) => [SHEET[s], count(s)])),
      people: rows.map((x) => ({
        id: ctx.names.alias.get(x.memberId),
        name: x.name,
        teams: x.teams,
        status: SHEET[x.status],
        claimed_hours: x.hours,
        billable_claimed_hours: x.billableHours,
        tracked_hours: h(x.trackedSeconds),
        needs_project_hours: h(x.unattributedSeconds),
      })),
      waiting_in_other_weeks: q.waitingElsewhere.map((x) => ({ week: x.weekStart, timesheets: x.count })),
    },
  };
}

async function attendance(ctx: Ctx, input: Record<string, unknown>): Promise<Run> {
  const r = range(input);
  const teamId = pick(ctx, input.team, "team");
  const a = await getAttendance(ctx.session, { ...r, teamId }, ctx.now, ctx.db);
  const today = localDate(ctx.now, ctx.dir.org.policy.timeZone);
  const label = (x: { leaveType: string | null; seconds: number }) => (x.leaveType ? `${x.leaveType} recorded, ${hrs(x.seconds)} active` : "No activity and no leave");
  return {
    range: r,
    view: { label: `Attendance · ${periodName(r, today)}`, href: qs("/attendance", { date: r.from, team: teamId }), icon: "calendar" },
    card: a.leave.length
      ? { title: `Leave · ${dates(r)}`, total: `${a.leave.reduce((s, l) => s + l.days, 0)} days`, rows: a.leave.slice(0, 8).map((l) => ({ label: l.name, value: `${l.type}, ${l.days} ${l.days === 1 ? "day" : "days"}`, share: null, href: personHref(l.memberId, r) })) }
      : null,
    output: {
      leave: a.leave.map((l) => ({ id: ctx.names.alias.get(l.memberId), name: l.name, type: l.type, first_day: l.startsOn, last_day: l.endsOn, working_days: l.days })),
      doesnt_add_up: a.flags.map((f) => ({ id: ctx.names.alias.get(f.memberId), name: f.name, date: `${f.date} ${weekdayName(f.date)}`, what: label(f), ...(f.mostly ? { mostly: projectName(f.mostly) } : {}) })),
      people: a.people.map((p) => ({ id: ctx.names.alias.get(p.memberId), name: p.name, days_worked: p.daysWorked, leave_days: p.leaveDays })),
    },
  };
}

async function projects(ctx: Ctx, input: Record<string, unknown>): Promise<Run> {
  const r = range(input);
  const c = await getCatalog(ctx.session, r, ctx.db);
  const all = c.clients.flatMap((x) => x.projects.map((p) => ({ ...p, label: projectName({ name: p.name, clientName: x.name, internal: !x.billable }) }))).filter((p) => p.seconds > 0);
  return {
    range: r,
    view: { label: "Clients and projects", href: "/clients", icon: "briefcase" },
    card: all.length ? { title: `Projects · ${dates(r)}`, total: hrs(all.reduce((a, p) => a + p.seconds, 0)), rows: topRows(all, (p) => ({ label: p.label, value: hrs(p.seconds), href: qs("/clients", { project: p.id }) })) } : null,
    output: c.clients.map((x) => ({
      id: ctx.names.alias.get(x.id),
      name: x.name,
      code: x.code,
      billable: x.billable,
      archived: x.archived,
      hours: h(x.seconds),
      projects: x.projects.map((p) => ({
        id: ctx.names.alias.get(p.id),
        name: p.name,
        code: p.code,
        billable: p.billable,
        archived: p.archived,
        hours: h(p.seconds),
        people: p.people,
        assigned: p.assignments.map((a) => (a.team ? `${a.name} team` : a.name)),
      })),
    })),
  };
}

async function overview(ctx: Ctx, input: Record<string, unknown>): Promise<Run> {
  const r = range(input);
  const teamId = pick(ctx, input.team, "team");
  const o = await getOverview(ctx.session, { ...r, teamId }, ctx.now, ctx.db);
  const today = localDate(ctx.now, ctx.dir.org.policy.timeZone);
  const scope = teamId ? `${nameOf(ctx, teamId)} team` : ctx.dir.org.shortName;
  return {
    range: r,
    view: { label: `${teamId ? scope : "Overview"} · ${periodName(r, today)}`, href: overviewHref(r, { team: teamId }), icon: "overview" },
    card: o.byClient.length ? { title: `${scope} by client · ${dates(r)}`, total: hrs(o.withProjectSeconds), rows: topRows(o.byClient, (x) => ({ label: x.name, value: hrs(x.seconds), href: clientHref(ctx.dir, x.id) })) } : null,
    output: {
      people: o.people,
      hours: h(o.totalSeconds),
      hours_in_the_period_before: h(o.previousTotalSeconds),
      billable_hours: h(o.billableSeconds),
      hours_with_a_project: h(o.withProjectSeconds),
      needs_project_hours: h(o.unattributedSeconds),
      core_hours_coverage_percent: share(o.coverage),
      by_client: o.byClient.map((x) => ({ id: ctx.names.alias.get(x.id), name: x.name, billable: x.billable, hours: h(x.seconds) })),
      working_now: o.active.map((a) => ({ id: ctx.names.alias.get(a.memberId), name: a.name, on: a.project ? projectName(a.project) : "Needs a project", for_minutes: a.minutes })),
      working_now_count: o.activeCount,
      ...(o.timesheetsNotIn === null ? {} : { timesheets_not_in: o.timesheetsNotIn }),
    },
  };
}

const RUN: Record<string, (ctx: Ctx, input: Record<string, unknown>) => Promise<Run>> = { work, people, person, timesheets, attendance, projects, overview };

/** Runs one tool call; what the model asked for wrong, or outside the admin's scope, goes back to it as an error to explain. */
export async function runTool(ctx: Ctx, name: string, input: unknown): Promise<{ content: string; isError: boolean }> {
  const run = RUN[name];
  if (!run) return { content: `There’s no tool called ${name}.`, isError: true };
  try {
    const r = await run(ctx, (input ?? {}) as Record<string, unknown>);
    const ref = `r${ctx.results.length + 1}`;
    ctx.results.push({ ref, view: r.view, card: r.card, range: r.range });
    return { content: JSON.stringify({ ref, ...((Array.isArray(r.output) ? { rows: r.output } : r.output) as object) }), isError: false };
  } catch (e) {
    if (e instanceof ToolError || e instanceof AccessError) return { content: e.message, isError: true };
    throw e;
  }
}
