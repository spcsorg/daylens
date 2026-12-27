import { getWaiting } from "@/lib/data/waiting";
import { loadMe, requireSession } from "@/lib/session";
import { CheckScreen } from "./CheckScreen";

export default async function CheckPage() {
  await loadMe();
  return <CheckScreen rows={await getWaiting(await requireSession())} />;
}
