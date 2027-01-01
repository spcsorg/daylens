import { and, asc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { webIdentity } from "@/lib/auth";
import { getTeamSetup } from "@/lib/data";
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

/** The address the firm sends its people: sign in, download Daylens, open it. A director checks their own team first. */
export default async function Start() {
  const web = webSignIn();
  if (web && !(await webIdentity(web))) return <WorkEmail next="/start" />;
  const { memberId } = await requireSession();
  const [me] = await appDb()
    .select({ name: members.name, email: members.email, role: members.role, orgId: members.orgId, firm: orgs.name })
    .from(members).innerJoin(orgs, eq(orgs.id, members.orgId)).where(eq(members.id, memberId));
  if (!me) redirect("/sign-in");
  if (me.role === "admin" && (await getTeamSetup({ memberId }))?.left.length) redirect("/setup");
  const agent = (await headers()).get("user-agent") ?? "";
  const phone = /Mobi|Android|iPhone|iPad/.test(agent);
  const platform = phone ? null : /Windows NT/.test(agent) ? "win32" : /Macintosh/.test(agent) ? "darwin" : null;
  if (!platform) {
    return (
      <SignInShell>
        <div className="wl-content">
          <div className="wl-heading">
            <h1>Open this on your work computer</h1>
            <p>Use a Mac or Windows PC.</p>
          </div>
          <CopyLink />
        </div>
      </SignInShell>
    );
  }
  const [owner] = await appDb().select({ name: members.name, id: members.id }).from(members)
    .where(and(eq(members.orgId, me.orgId), eq(members.role, "owner"), eq(members.status, "active"))).orderBy(asc(members.name)).limit(1);
  return (
    <SignInShell>
      <Download platform={platform} edge={/\bEdg\//.test(agent)} firm={me.firm} email={me.email} ask={owner && owner.id !== memberId ? owner.name : null} />
    </SignInShell>
  );
}
