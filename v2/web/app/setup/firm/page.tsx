import { getSetup } from "@/lib/data";
import { openSetup } from "@/lib/session";
import { FirmStep } from "./FirmStep";

export default async function SetupFirm() {
  return <FirmStep data={await getSetup(await openSetup())} />;
}
