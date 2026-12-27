import { redirect } from "next/navigation";
import { getWaiting } from "@/lib/data/waiting";
import { openPage, requireSession } from "@/lib/session";
import { CheckScreen } from "./CheckScreen";

export default async function CheckPage() {
  const me = await openPage("/clients");
  if (!me.can.add) redirect("/clients");
  return <CheckScreen rows={await getWaiting(await requireSession())} />;
}
