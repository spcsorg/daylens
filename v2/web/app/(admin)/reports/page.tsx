import { redirect } from "next/navigation";
import { getReportPage } from "@/lib/data/reports";
import { requireSession } from "@/lib/session";
import { reportQuery } from "./parts";
import { ReportsScreen } from "./ReportsScreen";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { date, team, client, ask } = await searchParams;
  if (ask === "1") redirect(`/intelligence?${reportQuery({ date, team, client })}`);
  const page = await getReportPage(await requireSession(), { date, teamId: team, clientId: client });
  if (page === "employee") redirect("/my-week");
  if (page === "approver") redirect("/timesheets");
  return <ReportsScreen key={JSON.stringify([page.data.weekStart, team, client])} data={page.data} now={page.now} team={team} client={client} />;
}
