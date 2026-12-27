import { notFound } from "next/navigation";
import { currentOperator } from "@/lib/auth";
import { closeOverdue, listFirms } from "@/lib/data/firms";
import { appDb } from "@/lib/db/client";
import { sentOn } from "@/lib/format";
import { Exit } from "../my-week/Exit";
import { FirmsScreen } from "./FirmsScreen";

export const dynamic = "force-dynamic";

/** Every firm on this server, in counts, for operators only. Anyone else finds no page here. */
export default async function FirmsPage() {
  const operator = await currentOperator();
  if (!operator) notFound();
  await closeOverdue(appDb(), operator);
  const firms = await listFirms(appDb(), operator);
  return (
    <main className="main firms" style={{ height: "100dvh" }}>
      <FirmsScreen exit={<Exit />} firms={firms.map((f) => ({ ...f, lastReceived: f.lastReceived && f.timeZone ? sentOn(f.lastReceived, f.timeZone) : null }))} />
    </main>
  );
}
