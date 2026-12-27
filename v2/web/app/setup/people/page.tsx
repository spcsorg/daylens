import { getSetup } from "@/lib/data";
import { openSetup } from "@/lib/session";
import { PeopleStep } from "./PeopleStep";

export default async function SetupPeople() {
  return <PeopleStep data={await getSetup(await openSetup())} />;
}
