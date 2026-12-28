import { getSetup } from "@/lib/data";
import { openSetup } from "@/lib/session";
import { clientConnector } from "@/lib/client-connector";
import { ClientsStep } from "./ClientsStep";

export default async function SetupClients() {
  const session = await openSetup();
  const [data, claude] = await Promise.all([getSetup(session), clientConnector(session)]);
  return <ClientsStep data={data} claude={claude} />;
}
