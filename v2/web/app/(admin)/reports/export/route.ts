import { currentSession } from "@/lib/auth";
import { logExport } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { getReports } from "@/lib/data/reports";
import { addDays } from "@/lib/domain/time";
import { download } from "@/lib/export";
import { hours, type Table } from "@/lib/tables";
import { orderedPeople } from "../order";

export async function GET(request: Request) {
  const session = await currentSession();
  if (!session) return new Response("Sign in to export a report.", { status: 401 });
  const q = new URL(request.url).searchParams;
  try {
    const data = await getReports(session, { weekStart: q.get("date") ?? "", teamId: q.get("team") || undefined, clientId: q.get("client") || undefined });
    const people = orderedPeople(data.people, q.get("sort") ?? "seconds", q.get("dir") ?? "desc");
    const team = data.teams.find((t) => t.id === q.get("team"))?.name ?? "";
    const table: Table = { name: "Reports", columns: ["Week starting", "Counted through", "Group", "Name", "Team", "Hours", "Billable hours", "Approved weeks", "No client hours"], rows: [] };
    for (const current of [true, false]) {
      const week = current ? data.weekStart : data.previousWeekStart;
      // Both weeks are counted up to the same weekday while the chosen week is under way.
      const through = current ? addDays(data.previousThrough, 7) : data.previousThrough;
      const totals = current ? data.current : data.previous;
      table.rows.push([week, through, "Total", data.orgName.trim(), team.trim(), hours(totals.seconds), hours(totals.billableSeconds), totals.approved, hours(totals.unattributedSeconds)]);
      for (const c of data.clients) table.rows.push([week, through, "Client", c.name.trim(), team.trim(), hours(current ? c.seconds : c.previousSeconds), null, null, null]);
      for (const p of people) table.rows.push([week, through, "Person", p.name.trim(), p.team.trim(), hours(current ? p.seconds : p.previousSeconds),
        hours(current ? p.billableSeconds : p.previousBillableSeconds), Number(current ? p.approved : p.previousApproved), null]);
    }
    const format = q.get("format") === "pdf" ? "pdf" : "csv";
    await logExport(session, `Reports, week of ${data.weekStart}, ${format}`);
    return await download([table], format, `daylens-reports-${data.weekStart}`);
  } catch (error) {
    if (error instanceof AccessError) return new Response(error.message, { status: 403 });
    return new Response("Daylens couldn’t export this report. Try again.", { status: 500 });
  }
}
