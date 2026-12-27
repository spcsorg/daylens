import { redirect } from "next/navigation";
import { getSetup } from "@/lib/data";
import { openSetup } from "@/lib/session";
import { STEPS } from "./steps";

/** Opens the first step that isn't finished. */
export default async function SetupPage() {
  const { done } = await getSetup(await openSetup());
  const next = STEPS.find((step) => !done.includes(step));
  redirect(next ? `/setup/${next}` : "/overview");
}
