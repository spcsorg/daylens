import { getMyTeam } from "@/lib/data";
import { requireSession } from "@/lib/session";
import { TeamScreen } from "./TeamScreen";

export default async function TeamPage() {
  return <TeamScreen team={await getMyTeam(await requireSession())} />;
}
