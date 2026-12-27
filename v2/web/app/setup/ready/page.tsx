import { getSetup } from "@/lib/data";
import { openSetup } from "@/lib/session";
import { Ready } from "./Ready";

/** The thank-you, once everything about the firm is in. Each step has already saved what it added, so nothing is left to wait for. */
export default async function SetupReady() {
  return <Ready data={await getSetup(await openSetup())} />;
}
