import { getSetup } from "@/lib/data";
import { loadTeamSetup, openSetup } from "@/lib/session";
import { ClientsStep } from "./ClientsStep";
import { TeamClients } from "./TeamClients";

export default async function SetupClients() {
  const team = await loadTeamSetup();
  if (team) return <TeamClients data={team} />;
  return <ClientsStep data={await getSetup(await openSetup())} />;
}
