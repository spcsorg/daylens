import { currentSession } from "@/lib/auth";
import { reviewRows, tabs } from "@/app/(admin)/timesheets/queue";
import { getAttendance, getAudit, getMe, getPeople, getTimesheetExport, getTotals, logExport } from "@/lib/data";
import { AccessError, type Session } from "@/lib/data/access";
import { restoreAnswer } from "@/lib/data/askReports";
import { getReports } from "@/lib/data/reports";
import { localDate } from "@/lib/domain/time";
import { download, type Format } from "@/lib/export";
import { period } from "@/lib/period";
import { serverFailure } from "@/lib/serverFailures";
import { answerTable, attendanceTable, auditTable, peopleTable, sortPeople, timesheetLinesTable, timesheetProjectsTable, timesheetsTable, totalsTable, type Table } from "@/lib/tables";

export const dynamic = "force-dynamic";

/**
 * The table a screen shows, from the same URL parameters, as Excel, CSV or PDF.
 * Timesheets also carry the lines of each sent timesheet: a sheet of their own in Excel, the CSV itself (the summary is `sheet=summary`), and hours by client and project in the PDF.
 */
async function build(session: Session, table: string, format: Format, q: Record<string, string | undefined>): Promise<{ data: Table[]; file: string } | null> {
  if (table === "intelligence") {
    const data = await getReports(session, { weekStart: q.date ?? "", teamId: q.team, clientId: q.client });
    const answer = restoreAnswer(data, q.answer ?? "");
    if (!answer) throw new AccessError("That answer isn’t available in this report");
    return { data: [answerTable(data, answer, q)], file: `intelligence-${data.weekStart}` };
  }
  const timeZone = (await getMe(session)).org.timeZone;
  const today = localDate(Date.now(), timeZone);
  if (table === "people") {
    const p = period("week", q.date, today);
    const rows = await getPeople(session, { from: p.from, to: p.to, teamId: q.team, clientId: q.client });
    sortPeople(rows, q.sort, q.dir);
    return { data: [peopleTable(rows, p.label)], file: `people-${p.from}` };
  }
  if (table === "timesheets") {
    const p = period("week", q.date, today);
    const tab = q.tab === "all" ? "all" : tabs.find((t) => t === q.tab) ?? "submitted";
    const { queue, lines } = await getTimesheetExport(session, { weekStart: p.from, teamId: q.team });
    const rows = reviewRows(queue.people, tab);
    const file = `timesheets-${p.from}-${tab}`;
    const summary = timesheetsTable(rows, p.label, timeZone);
    if (format === "csv") return q.sheet === "summary" ? { data: [summary], file: `${file}-summary` } : { data: [timesheetLinesTable(rows, lines, p.label)], file: `${file}-lines` };
    if (format === "xlsx") return { data: [summary, timesheetLinesTable(rows, lines, p.label)], file };
    const byProject = timesheetProjectsTable(rows, lines, p.label);
    return { data: byProject.rows.length ? [summary, byProject] : [summary], file };
  }
  if (table === "attendance") {
    const p = period("month", q.date, today);
    const data = await getAttendance(session, { from: p.from, to: p.to, teamId: q.team });
    return { data: [attendanceTable(data, p.label)], file: `attendance-${p.from.slice(0, 7)}` };
  }
  if (table === "audit") {
    const p = period("month", q.date, today);
    const view = await getAudit(session, { from: p.from, to: p.to, person: q.person, action: q.action }, Infinity);
    return { data: [auditTable(view, p.label)], file: `audit-log-${p.from.slice(0, 7)}` };
  }
  if (table === "totals") {
    const data = await getTotals(session, { date: q.date });
    return { data: [totalsTable(data, period("week", data.weekStart, today).label)], file: `team-totals-${data.weekStart}` };
  }
  return null;
}

export async function GET(request: Request, { params }: { params: Promise<{ table: string }> }) {
  const session = await currentSession();
  if (!session) return new Response("Couldn’t export: you’re signed out. Sign in again.", { status: 401 });
  const url = new URL(request.url);
  const { table } = await params;
  const requested = url.searchParams.get("format");
  const format = requested === "csv" || (requested === "pdf" && table === "timesheets") ? requested : "xlsx";
  try {
    const built = await build(session, table, format, Object.fromEntries(url.searchParams));
    if (!built) return new Response("Couldn’t export: there’s no such table.", { status: 404 });
    await logExport(session, `${built.data[0]!.name}, ${format}`);
    return await download(built.data, format, built.file);
  } catch (e) {
    if (e instanceof AccessError) return new Response(`Couldn’t export. ${e.message}.`, { status: 403 });
    serverFailure("ExportFailed");
    return new Response("Couldn’t export: the file didn’t build. Try again.", { status: 500 });
  }
}
