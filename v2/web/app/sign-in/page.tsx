import { SignOutButton } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { devSignInEnabled, signInChoices, webIdentity } from "@/lib/auth";
import { webSignIn } from "@/lib/web-config";
import { roleLabel } from "@/lib/domain/model";
import { initials } from "@/lib/format";
import { signIn } from "../actions";
import { Empty } from "../ui/parts";
import { SignInShell } from "./SignInStage";
import { WorkEmail } from "./WorkEmail";
import "./work-email.css";

export const dynamic = "force-dynamic";

export default async function SignIn() {
  const web = webSignIn();
  if (web) {
    const identity = await webIdentity(web);
    if (identity?.status === 200) redirect(identity.member.role === "employee" ? "/my-week" : "/overview");
    if (!identity) return <WorkEmail />;
    const unavailable = identity.status === 503;
    return (
      <SignInShell step="email">
        <div className="wl-content">
          <div className="wl-heading">
            <h1>{unavailable ? "We couldn’t check your access" : "You don’t have access"}</h1>
            <p>{unavailable ? "Try again in a moment." : "Ask your admin to add your work email to Daylens."}</p>
          </div>
          <div className="wl-actions">
            {unavailable && <form><button className="btn primary">Try again</button></form>}
            <SignOutButton redirectUrl="/sign-in"><button className="btn primary">Sign out</button></SignOutButton>
          </div>
        </div>
      </SignInShell>
    );
  }
  if (!devSignInEnabled()) {
    return (
      <main className="signin">
        <Empty lede="Sign-in isn’t set up here" line="Contact your Daylens admin." />
      </main>
    );
  }
  const choices = await signInChoices();
  return (
    <main className="signin">
      <h1>Daylens Enterprise TEST</h1>
      <p className="muted">Everyone here is invented. Choose who you want to be in the browser. Nia Calder owns a new firm that isn’t set up yet, and Paul Mwangi owns one that has been running for a month.</p>
      <p className="muted">In the Mac app, sign in with one of these emails and the code 424242. aline.uwera@kestrelvale.example is new to the app, and grace.mukamana@kestrelvale.example already has a month of work.</p>
      {choices.length === 0 && <Empty lede="No one to sign in as" line="Seed the database first: npm run db:seed." />}
      <div>
        {choices.map((c) => (
          <form key={c.id} action={signIn.bind(null, c.id)}>
            <button type="submit" className="app-row">
              <span className="avatar">{initials(c.name)}</span>
              <span className="app-row-text">
                <span className="app-row-name">{c.name}</span>
                <span className="app-row-detail">
                  {[c.title, roleLabel(c.role), c.org].filter(Boolean).join(" · ")}
                </span>
              </span>
            </button>
          </form>
        ))}
      </div>
    </main>
  );
}
