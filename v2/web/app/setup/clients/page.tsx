import { getSetup } from "@/lib/data";
import { openSetup } from "@/lib/session";
import { webOrigin } from "@/lib/web-config";
import { ClientsStep } from "./ClientsStep";

export default async function SetupClients() {
  const session = await openSetup();
  const origin = webOrigin();
  const claude = !session.visit && origin?.startsWith("https://") ? { memberId: session.memberId, address: `${origin}/mcp` } : undefined;
  return <ClientsStep data={await getSetup(session)} claude={claude} />;
}
