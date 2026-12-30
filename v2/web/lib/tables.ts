import type { AuditView } from "./data/audit";
import type { Attendance, Person, PersonRow, QueueRow, SentLine } from "./data/queries";
import type { Totals } from "./data/totals-only";
import { ACTIVE_DAY_SECONDS } from "./domain/time";
import { dayOfMonth, hrs, roundHours, sentOn, weekdayShort } from "./format";

/**
 * What the People, Timesheets and Attendance tables show, row for row, shared by each screen and its export (FR-24),
 * so a download carries exactly the rows, order and filters on screen.
 */

/** An hours figure: a number to a spreadsheet, and always two places as text in a CSV or PDF, as on screen. */
export class Hours {
  constructor(readonly value: number) {}
  toString() {
    return this.value.toFixed(2);
  }
}

export type Cell = string | number | null | Hours;
/** `sheet` names it in a workbook, where a name runs to 31 characters. */
export type Table = { name: string; sheet?: string; columns: string[]; rows: Cell[][] };

type PeopleSort = "name" | "seconds" | "billableShare" | "idleSeconds" | "unattributedSeconds" | "timesheet";

export const PEOPLE_COLUMNS: [PeopleSort, string, boolean][] = [
  ["name", "Person", false],
  ["seconds", "Hours", true],
  ["billableShare", "Billable", true],
  ["idleSeconds", "Idle", true],
  ["unattributedSeconds", "No project", true],
  ["timesheet", "Timesheet", false],
];

/** Sorts in place by the column and direction in the URL, defaulting to most hours first. */
export function sortPeople(rows: PersonRow[], sortParam?: string, dirParam?: string) {
  const sort = PEOPLE_COLUMNS.find((c) => c[0] === sortParam)?.[0] ?? "seconds";
  const textual = sort === "name" || sort === "timesheet";
  const dir: "asc" | "desc" = dirParam === "asc" || dirParam === "desc" ? dirParam : textual ? "asc" : "desc";
  rows.sort((a, b) => {
    const x = a[sort];
    const y = b[sort];
    if (typeof x === "string" || typeof y === "string") return String(x ?? "").localeCompare(String(y ?? ""));
    return (x ?? -1) - (y ?? -1);
  });
  if (dir === "desc") rows.reverse();
  return { sort, dir };
}

export const STATUS = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Sent back", missing: "Not started" };

export type Tab = "submitted" | "rejected" | "approved" | "missing";

export const inTab = (tab: Tab, r: QueueRow) => (tab === "missing" ? r.status === "missing" || r.status === "draft" : r.status === tab);

/** What's worth a second look before approving: recorded client time left out, or without a project. Time someone added themselves isn't, because Daylens keeps what it can't match on their computer. */
export function timesheetFlags(r: QueueRow) {
  if (r.status === "missing") return [];
  const out: string[] = [];
  const left = r.trackedSeconds - r.hours * 3600;
  if (left >= 2 * 3600) out.push(`${hrs(left)} less than tracked`);
  if (r.unattributedSeconds >= 1.5 * 3600) out.push(`${hrs(r.unattributedSeconds)} needs a project`);
  return out;
}

export function sentAt(r: QueueRow, timeZone: string) {
  if (r.status === "missing") return "—";
  if (!r.sheet?.submittedAt) return "Draft, not sent";
  return sentOn(r.sheet.submittedAt, timeZone);
}

/** The line under a person's Timesheet panel: what the week holds and when it was sent. */
export function timesheetNote(sheet: NonNullable<Person["timesheet"]>, timeZone: string) {
  const projects = `${sheet.projects} project${sheet.projects === 1 ? "" : "s"}`;
  return `${hrs(sheet.hours * 3600)} across ${projects}${sheet.submittedAt ? `, sent ${sentOn(sheet.submittedAt, timeZone)}` : ", still a draft"}.`;
}

export const hours = (seconds: number) => new Hours(roundHours(seconds));
const percent = (x: number | null) => (x === null ? null : Math.round(x * 100));

export function peopleTable(rows: PersonRow[], weekOf: string): Table {
  return {
    name: `People, week of ${weekOf}`,
    columns: ["Person", "Title", "Teams", "Hours", "Billable %", "Idle hours", "Hours needing a project", "Timesheet"],
    rows: rows.map((r) => [
      r.name,
      r.title,
      r.teams.join(", "),
      hours(r.seconds),
      percent(r.billableShare),
      hours(r.idleSeconds),
      hours(r.unattributedSeconds),
      r.timesheet ? STATUS[r.timesheet] : null,
    ]),
  };
}

function distinctNames<T>(items: T[], key: (item: T) => string, label: (item: T, group: T[]) => T) {
  const name = (item: T) => key(item).normalize().toLowerCase();
  const groups = Map.groupBy(items, name);
  const pending = new Set([...groups.values()].filter(group => group.length > 1));
  const renamed = new Map<T, T>();
  for (const group of pending) {
    for (const item of group) {
      const next = label(item, group);
      renamed.set(item, next);
      // A generated label may already be another person's or project's name.
      const existing = groups.get(name(next));
      if (existing) pending.add(existing);
    }
  }
  return items.map(item => renamed.get(item) ?? item);
}

const workKey = (line: SentLine) => JSON.stringify([line.projectId, line.taskId]);

export function timesheetExportRows(people: QueueRow[], sent: SentLine[]) {
  const rows = distinctNames(people, p => p.name, (p, matches) => {
    const short = p.memberId.slice(0, 8);
    const clash = matches.some(m => m !== p && m.memberId.startsWith(short));
    return { ...p, name: `${p.name} (${clash ? p.memberId : short})` };
  });

  const members = new Set(people.map(p => p.memberId));
  const lines = sent.filter(l => members.has(l.memberId));
  const projects = new Map(lines.map(l => [workKey(l), l]));
  const named = distinctNames([...projects.values()], l => JSON.stringify([l.client, l.project]), l => ({ ...l, project: `${l.projectCode} · ${l.project}` }));
  const labels = new Map(named.map(l => [workKey(l), l.project]));
  return { rows, lines: lines.map(l => ({ ...l, project: labels.get(workKey(l))! })) };
}

export function timesheetsTable(rows: QueueRow[], weekOf: string, timeZone: string): Table {
  return {
    name: `Timesheets, week of ${weekOf}`,
    sheet: "Summary",
    columns: ["Person", "Teams", "Hours", "Tracked hours", "Billable %", "Sent", "Worth a look", "Status"],
    rows: rows.map((r) => [
      r.name,
      r.teams.join(", "),
      r.sheet ? hours(r.hours * 3600) : null,
      hours(r.trackedSeconds),
      r.hours ? Math.round(r.billableHours * 100 / r.hours) : null,
      sentAt(r, timeZone),
      timesheetFlags(r).join(" · ") || null,
      STATUS[r.status],
    ]),
  };
}

/** One row per day, project and task of each sent timesheet, in the queue's order: enough to bill each client from the file alone. */
export function timesheetLinesTable(rows: QueueRow[], lines: SentLine[], weekOf: string): Table {
  return {
    name: `Timesheet lines, week of ${weekOf}`,
    sheet: "Lines",
    columns: ["Person", "Date", "Client", "Project", "Hours", "Billable", "Description", "Status"],
    rows: rows.flatMap((r) =>
      lines.filter((l) => l.memberId === r.memberId).map((l) => [r.name, l.date, l.client, l.project, hours(l.hours * 3600), l.billable ? "Yes" : "No", l.description || null, STATUS[r.status]]),
    ),
  };
}

/** Each person's sent hours by client and project, for the PDF. */
export function timesheetProjectsTable(rows: QueueRow[], lines: SentLine[], weekOf: string): Table {
  return {
    name: `Hours by client and project, week of ${weekOf}`,
    columns: ["Person", "Client", "Project", "Billable", "Hours", "Status"],
    rows: rows.flatMap((r) => {
      const own = new Map<string, { client: string; project: string; billable: boolean; hours: number }>();
      for (const l of lines.filter((x) => x.memberId === r.memberId)) {
        const row = own.get(workKey(l)) ?? { client: l.client, project: l.project, billable: l.billable, hours: 0 };
        row.hours += l.hours;
        own.set(workKey(l), row);
      }
      return [...own.values()]
        .sort((a, b) => a.client.localeCompare(b.client) || a.project.localeCompare(b.project))
        .map((p) => [r.name, p.client, p.project, p.billable ? "Yes" : "No", hours(p.hours * 3600), STATUS[r.status]]);
    }),
  };
}

export function attendanceTable(a: Attendance, month: string): Table {
  return {
    name: `Attendance, ${month}`,
    columns: ["Person", "Title", ...a.days.map((d) => `${weekdayShort(d.date)} ${dayOfMonth(d.date)}`), "Days worked", "Leave days"],
    rows: a.people.map((p) => [
      p.name,
      p.title,
      ...p.cells.map((c): Cell => {
        if (c.kind === "leave") return c.seconds >= ACTIVE_DAY_SECONDS ? `${c.leaveType}, ${hrs(c.seconds)} active` : c.leaveType;
        return c.seconds >= 60 ? hours(c.seconds) : null;
      }),
      p.daysWorked,
      p.leaveDays,
    ]),
  };
}

export function totalsTable(t: Totals, week: string): Table {
  const rows = t.scopes.flatMap((x): Cell[][] => x.hidden
    ? [[x.name, "Too few people to show on its own", null, null, null, null]]
    : [
      [x.name, "Total", hours(x.seconds), x.billableSeconds === null ? null : hours(x.billableSeconds), x.weeks?.sent ?? null, x.weeks?.people ?? null],
      ...x.clients.map((c): Cell[] => [x.name, c.name, hours(c.seconds), null, null, null]),
    ]);
  return { name: `Team totals, ${week}`, sheet: "Team totals", columns: ["Team", "Client", "Hours", "Billable hours", "Weeks in", "People"], rows };
}

export function auditTable(view: AuditView, month: string): Table {
  return {
    name: `Audit log ${month}`,
    columns: ["When", "Who", "What", "About", "Detail"],
    rows: view.rows.map((r) => [r.when, r.who, r.what, r.target, r.detail || null]),
  };
}
