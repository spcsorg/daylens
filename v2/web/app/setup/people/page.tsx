import { getSetup } from "@/lib/data";
import { loadTeamSetup, openSetup } from "@/lib/session";
import { PeopleStep } from "./PeopleStep";
import { TeamPeople } from "./TeamPeople";

export default async function SetupPeople() {
  const team = await loadTeamSetup();
  if (team) return <TeamPeople data={team} />;
  return <PeopleStep data={await getSetup(await openSetup())} />;
}
