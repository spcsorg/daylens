import { redirect } from "next/navigation";
import { getReportPage } from "@/lib/data/reports";
import { openPage, requireSession } from "@/lib/session";
import { IntelligenceScreen } from "./IntelligenceScreen";

export default async function IntelligencePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { date, team, client } = await searchParams;
  const session = await requireSession();
  await openPage("/intelligence");
  const page = await getReportPage(session, { date, teamId: team, clientId: client });
  if (page === "employee") redirect("/my-week");
  if (page === "approver") redirect("/timesheets");
  const { weekStart, previousWeekStart, previousThrough, teams, clientOptions, clients, people } = page.data;
  const data = { weekStart, previousWeekStart, previousThrough, teams, clientOptions,
    clients: clients.slice(0, 1).map(({ name }) => ({ name })), people: people.slice(0, 1).map(({ name }) => ({ name })) };
  return <IntelligenceScreen key={JSON.stringify([weekStart, team, client])} data={data} now={page.now} team={team} client={client} />;
}
