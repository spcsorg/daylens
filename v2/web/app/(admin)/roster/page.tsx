import { getRoster } from "@/lib/data/roster";
import { period } from "@/lib/period";
import { openPage, requireSession, today } from "@/lib/session";
import { startLink } from "@/lib/web-config";
import { Roster } from "./Roster";

export default async function RosterPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  await openPage("/roster");
  const data = await getRoster(await requireSession(), (await searchParams).date);
  return <Roster data={data} label={period("week", data.week, await today()).label} link={startLink()} />;
}
