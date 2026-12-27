import { redirect } from "next/navigation";
import { getSetup } from "@/lib/data";
import { openSetup } from "@/lib/session";
import { AccessStep } from "./AccessStep";

export default async function SetupAccess() {
  const data = await getSetup(await openSetup());
  if (!data.checksAccess) redirect("/setup/ready");
  return <AccessStep data={data} />;
}
