import { SignOutButton } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { devSignInEnabled, signInChoices, webIdentity } from "@/lib/auth";
import { webSignIn } from "@/lib/web-config";
import { roleLabel } from "@/lib/domain/model";
import { initials } from "@/lib/format";
import { signIn } from "../actions";
import { Empty } from "../ui/parts";
import { WorkEmail } from "./WorkEmail";
import "./work-email.css";

export const dynamic = "force-dynamic";

export default async function SignIn() {
  const web = webSignIn();
  if (web) {
    const identity = await webIdentity(web);
    if (identity?.status === 200) redirect(identity.member.role === "employee" ? "/my-week" : "/overview");
    const unavailable = identity?.status === 503;
    return (
      <main className="welcome web-login">
        <div className="wl-left">
          <span role="img" aria-label="Daylens" className="login-logo" />
          <div className="wl-spacer" />
          {identity ? (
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
          ) : <WorkEmail />}
          <div className="wl-spacer" />
        </div>
        <div className="wl-stage" aria-hidden="true" />
      </main>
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
      <h1>Dev sign-in</h1>
      <p className="muted">Choose someone from the sample firm to see their workspace.</p>
      {choices.length === 0 && <Empty lede="No one to sign in as" line="Seed the database first: npm run db:seed." />}
      <div>
        {choices.map((c) => (
          <form key={c.id} action={signIn.bind(null, c.id)}>
            <button type="submit" className="app-row">
              <span className="avatar">{initials(c.name)}</span>
              <span className="app-row-text">
                <span className="app-row-name">{c.name}</span>
                <span className="app-row-detail">
                  {c.title} · {roleLabel(c.role)} · {c.org}
                </span>
              </span>
            </button>
          </form>
        ))}
      </div>
    </main>
  );
}
