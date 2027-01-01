import { redirect } from "next/navigation";
import { getDirectory } from "@/lib/data";
import { pages } from "@/lib/pages";
import { loadMe, loadTeamSetup, requireSession } from "@/lib/session";
import { FLOW } from "../setup/steps";
import { HowItWorks } from "./HowItWorks";

export const dynamic = "force-dynamic";

/** What Daylens is and what they gain. An owner setting up starts here, and anyone who sees people's hours can open it again from their profile menu. */
export default async function HowItWorksPage() {
  const [session, me] = [await requireSession(), await loadMe()];
  const [home] = pages(me);
  if (!me.sees.people) redirect(home!);
  const { people, teams } = await getDirectory(session);
  const own = await loadTeamSetup();
  const flow = me.settingUp ? "firm" : own && !own.begun ? "team" : null;
  const others = people.filter((p) => p.name !== me.member.name);
  return (
    <HowItWorks
      you={me.member.name}
      firm={me.org}
      whole={!me.member.scope}
      teams={teams.map((t) => ({ id: t.id, name: t.name, people: people.filter((p) => p.teamIds.includes(t.id)).length }))}
      people={me.member.scope ? others.map((p) => p.name) : people.map((p) => p.name)}
      approves={me.can.approve}
      settingUp={!!flow}
      ownTeam={flow === "team" ? own!.team : undefined}
      done={flow ? `/setup/${FLOW[flow].steps[0]}` : home!}
    />
  );
}
