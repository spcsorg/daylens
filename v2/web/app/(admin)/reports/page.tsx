import { getReports } from "@/lib/data/reports";
import { validDate } from "@/lib/data/catalog";
import { period } from "@/lib/period";
import { requireSession, today } from "@/lib/session";
import { ReportsScreen } from "./ReportsScreen";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { date, team, client, ask } = await searchParams;
  const now = await today();
  const week = period("week", date && validDate(date) ? date : undefined, now);
  const data = await getReports(await requireSession(), { weekStart: week.from, teamId: team, clientId: client });
  return <ReportsScreen key={JSON.stringify([week.from, team, client])} data={data} now={now} team={team} client={client} initialAsk={ask === "1"} />;
}
