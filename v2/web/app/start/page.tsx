import { and, asc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { webIdentity } from "@/lib/auth";
import { appDb } from "@/lib/db/client";
import { members, orgs } from "@/lib/db/schema";
import { requireSession } from "@/lib/session";
import { webSignIn } from "@/lib/web-config";
import { SignInShell } from "../sign-in/SignInStage";
import { WorkEmail } from "../sign-in/WorkEmail";
import { CopyLink, Download } from "./Start";
import "../sign-in/work-email.css";
import "./start.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Get Daylens" };

/** The address the firm sends its people: sign in, download Daylens, open it. */
export default async function Start() {
  const web = webSignIn();
  if (web && !(await webIdentity(web))) return <WorkEmail next="/start" />;
  const { memberId } = await requireSession();
  const [me] = await appDb()
    .select({ name: members.name, email: members.email, orgId: members.orgId, firm: orgs.name })
    .from(members).innerJoin(orgs, eq(orgs.id, members.orgId)).where(eq(members.id, memberId));
  if (!me) redirect("/sign-in");
  const agent = (await headers()).get("user-agent") ?? "";
  if (!/Windows NT/.test(agent)) {
    const phone = /Mobi|Android|iPhone|iPad/.test(agent);
    return (
      <SignInShell step="code">
        <div className="wl-content">
          <div className="wl-heading">
            <h1>{phone ? "Open this on your work computer" : "Open this on your Windows computer"}</h1>
            <p>{phone ? "Daylens runs on your computer, not your phone." : "Daylens for work runs on Windows for now."}</p>
          </div>
          <CopyLink />
        </div>
      </SignInShell>
    );
  }
  const [owner] = await appDb().select({ name: members.name, id: members.id }).from(members)
    .where(and(eq(members.orgId, me.orgId), eq(members.role, "owner"), eq(members.status, "active"))).orderBy(asc(members.name)).limit(1);
  return (
    <SignInShell step="code">
      <Download name={me.name.split(" ")[0]!} firm={me.firm} email={me.email} ask={owner && owner.id !== memberId ? owner.name : null} />
    </SignInShell>
  );
}
