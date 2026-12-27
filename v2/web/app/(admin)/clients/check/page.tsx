import { getWaiting } from "@/lib/data/waiting";
import { requireSession } from "@/lib/session";
import { CheckScreen } from "./CheckScreen";

export default async function CheckPage() {
  return <CheckScreen rows={await getWaiting(await requireSession())} />;
}
