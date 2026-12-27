import Link from "next/link";
import { getCatalog } from "@/lib/data";
import { getWaiting } from "@/lib/data/waiting";
import { period } from "@/lib/period";
import { requireSession, today } from "@/lib/session";
import { ClientsScreen } from "./ClientsScreen";

export default async function ClientsPage({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const [{ project }, session, now] = [await searchParams, await requireSession(), await today()];
  const week = period("week", undefined, now);
  const [data, waiting] = [await getCatalog(session, { from: week.from, to: week.to }), await getWaiting(session)];
  return (
    <>
      <ClientsScreen data={data} selected={project} />
      {waiting.length > 0 && <Link href="/clients/check" className="btn secondary small" style={{ alignSelf: "center", margin: "0 0 var(--space-16)" }}>{waiting.length} from Claude to check</Link>}
    </>
  );
}
