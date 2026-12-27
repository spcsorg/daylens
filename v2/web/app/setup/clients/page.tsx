import { getSetup } from "@/lib/data";
import { openSetup } from "@/lib/session";
import { ClientsStep } from "./ClientsStep";

export default async function SetupClients() {
  return <ClientsStep data={await getSetup(await openSetup())} />;
}
