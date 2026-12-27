import { redirect } from "next/navigation";
import { getReportPage } from "@/lib/data/reports";
import { requireSession } from "@/lib/session";
import { IntelligenceScreen } from "./IntelligenceScreen";

export default async function IntelligencePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { date, team, client } = await searchParams;
  const page = await getReportPage(await requireSession(), { date, teamId: team, clientId: client });
  if (page === "employee") redirect("/my-week");
  if (page === "approver") redirect("/timesheets");
  return <IntelligenceScreen key={JSON.stringify([page.data.weekStart, team, client])} data={page.data} now={page.now} team={team} client={client} />;
}
