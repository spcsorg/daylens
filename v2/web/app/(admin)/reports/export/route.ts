import { currentSession } from "@/lib/auth";
import { AccessError } from "@/lib/data/access";
import { getReports } from "@/lib/data/reports";
import { download } from "@/lib/export";
import type { Table } from "@/lib/tables";
import { orderedPeople } from "../order";

const hours = (seconds: number) => Math.round(seconds / 36) / 100;

export async function GET(request: Request) {
  const session = await currentSession();
  if (!session) return new Response("Sign in to export a report.", { status: 401 });
  const q = new URL(request.url).searchParams;
  try {
    const data = await getReports(session, { weekStart: q.get("date") ?? "", teamId: q.get("team") || undefined, clientId: q.get("client") || undefined });
    const people = orderedPeople(data.people, q.get("sort") ?? "seconds", q.get("dir") ?? "desc");
    const team = data.teams.find((t) => t.id === q.get("team"))?.name ?? "";
    const table: Table = { name: "Reports", columns: ["Week starting", "Group", "Name", "Team", "Hours", "Billable hours", "Approved weeks", "Unattributed hours"], rows: [] };
    for (const current of [true, false]) {
      const week = current ? data.weekStart : data.previousWeekStart;
      const totals = current ? data.current : data.previous;
      table.rows.push([week, "Total", data.orgName.trim(), team.trim(), hours(totals.seconds), hours(totals.billableSeconds), totals.approved, hours(totals.unattributedSeconds)]);
      for (const c of data.clients) table.rows.push([week, "Client", c.name.trim(), team.trim(), hours(current ? c.seconds : c.previousSeconds), null, null, null]);
      for (const p of people) table.rows.push([week, "Person", p.name.trim(), p.team.trim(), hours(current ? p.seconds : p.previousSeconds),
        hours(current ? p.billableSeconds : p.previousBillableSeconds), Number(current ? p.approved : p.previousApproved), null]);
    }
    return await download([table], q.get("format") === "pdf" ? "pdf" : "csv", `daylens-reports-${data.weekStart}`);
  } catch (error) {
    if (error instanceof AccessError) return new Response(error.message, { status: 403 });
    return new Response("Daylens couldn’t export this report. Try again.", { status: 500 });
  }
}
