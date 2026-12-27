import { redirect } from "next/navigation";
import { getReportPage } from "@/lib/data/reports";
import { openPage, requireSession } from "@/lib/session";
import { ReportsScreen } from "./ReportsScreen";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { date, team, client, ask } = await searchParams;
  const session = await requireSession();
  const me = await openPage("/reports");
  const page = await getReportPage(session, { date, teamId: team, clientId: client });
  if (page === "employee") redirect("/my-week");
  if (page === "approver") redirect("/timesheets");
  return <ReportsScreen key={JSON.stringify([page.data.weekStart, team, client])} data={page.data} now={page.now} team={team} client={client} initialAsk={ask === "1"} canExport={me.can.export} />;
}
