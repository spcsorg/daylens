import { getCatalog } from "@/lib/data";
import { clientConnector } from "@/lib/client-connector";
import { getWaiting } from "@/lib/data/waiting";
import { period } from "@/lib/period";
import { openPage, requireSession, today } from "@/lib/session";
import { ClientsScreen } from "./ClientsScreen";

export default async function ClientsPage({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const [{ project }, session, now] = [await searchParams, await requireSession(), await today()];
  const me = await openPage("/clients");
  const week = period("week", undefined, now);
  const [data, waiting] = [await getCatalog(session, { from: week.from, to: week.to }), me.can.add ? await getWaiting(session) : []];
  const claude = me.can.add && !me.support ? await clientConnector(session) : undefined;
  return <ClientsScreen claude={claude} data={data} selected={project} waiting={waiting.length} />;
}
