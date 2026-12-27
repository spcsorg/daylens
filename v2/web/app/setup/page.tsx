import { redirect } from "next/navigation";
import { getSetup } from "@/lib/data";
import { openSetup } from "@/lib/session";
import { STEPS } from "./steps";

/** Opens the first step that isn't finished, after how Daylens works for an owner who has just arrived. */
export default async function SetupPage() {
  const { done } = await getSetup(await openSetup());
  if (!done.length) redirect("/how-it-works");
  const next = STEPS.find((step) => !done.includes(step));
  redirect(next ? `/setup/${next}` : "/overview");
}
