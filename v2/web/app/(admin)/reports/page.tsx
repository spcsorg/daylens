import { redirect } from "next/navigation";
import { getReportPage } from "@/lib/data/reports";
import { openPage, requireSession } from "@/lib/session";
import { reportQuery } from "./parts";
import { ReportsScreen } from "./ReportsScreen";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { date, team, client, ask } = await searchParams;
  if (ask === "1") redirect(`/intelligence?${reportQuery({ date, team, client })}`);
  const session = await requireSession();
  const me = await openPage("/reports");
  const page = await getReportPage(session, { date, teamId: team, clientId: client });
  if (page === "employee") redirect("/my-week");
  if (page === "approver") redirect("/timesheets");
  const { weekStart, previousWeekStart, previousThrough, teams, clientOptions, current, previous, people, attribution, clients } = page.data;
  const data = { weekStart, previousWeekStart, previousThrough, teams, clientOptions, current, previous, people, attribution,
    clients: clients.map(({ id, name, seconds, previousSeconds }) => ({ id, name, seconds, previousSeconds })) };
  return <ReportsScreen key={JSON.stringify([weekStart, team, client])} data={data} now={page.now} team={team} client={client} canExport={me.can.export} />;
}
