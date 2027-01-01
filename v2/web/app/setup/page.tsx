import { redirect } from "next/navigation";
import { getSetup } from "@/lib/data";
import { loadTeamSetup, openSetup } from "@/lib/session";
import { FLOW, STEPS } from "./steps";

/** Opens the first step that isn't finished, after how Daylens works for an owner or a director who has just arrived. */
export default async function SetupPage() {
  const team = await loadTeamSetup();
  if (team) redirect(!team.begun ? "/how-it-works" : team.left[0] ? `/setup/${team.left[0]}` : FLOW.team.end);
  const { done } = await getSetup(await openSetup());
  if (!done.length) redirect("/how-it-works");
  const next = STEPS.find((step) => !done.includes(step));
  redirect(next ? `/setup/${next}` : "/overview");
}
