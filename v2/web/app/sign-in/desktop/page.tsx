import { SignOutButton } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { webIdentity, webUser } from "@/lib/auth";
import { confirmDesktop, desktopRequest } from "@/lib/desktop-sign-in";
import { webSignIn } from "@/lib/web-config";
import { SignInShell } from "../SignInStage";
import { WorkEmail } from "../WorkEmail";
import "../work-email.css";

export default async function Desktop({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const web = webSignIn();
  const request = desktopRequest(await searchParams);
  if (!web || !request) return (
    <SignInShell desktop>
      <div className="wl-content wl-heading">
        <h1>Start in Daylens</h1>
        <p>Open Daylens Enterprise on your computer and sign in again.</p>
      </div>
    </SignInShell>
  );
  const next = `/sign-in/desktop?${new URLSearchParams(request)}`;
  const identity = await webIdentity(web);
  if (!identity) return <WorkEmail next={next} />;
  if (identity.status !== 200) {
    const unavailable = identity.status === 503;
    return (
      <SignInShell desktop>
        <div className="wl-content wl-sign-in">
          <div className="wl-heading">
            <h1>{unavailable ? "We couldn’t check your access" : "This account can’t sign in"}</h1>
            <p>{unavailable ? "Try again in a moment. Keep the Daylens app open." : "Use the work email your firm added to Daylens."}</p>
          </div>
          <div className="wl-actions">
            <a className="btn primary wl-continue" href={next}>Try again</a>
          </div>
          <div className="wl-code-links">
            <SignOutButton redirectUrl={next}><button type="button">Use a different email</button></SignOutButton>
          </div>
        </div>
      </SignInShell>
    );
  }
  const { memberId, email, orgName } = identity.member;

  async function confirm() {
    "use server";
    const config = webSignIn();
    const found = config && await webUser(config);
    const back = found?.status === 200 && await confirmDesktop(found.user, memberId, request!);
    redirect(back || next);
  }

  return (
    <SignInShell desktop>
      <div className="wl-content wl-sign-in">
        <div className="wl-heading">
          <h1>Continue to Daylens?</h1>
          <p>Sign in to {orgName} as <strong>{email}</strong> on this computer.</p>
        </div>
        <p className="wl-field">Only continue if you just opened Daylens Enterprise. You’ll return to the app automatically.</p>
        <form className="wl-actions" action={confirm}>
          <button className="btn primary wl-continue">Continue to Daylens</button>
        </form>
        <div className="wl-code-links">
          <SignOutButton redirectUrl={next}><button type="button">Use a different email</button></SignOutButton>
        </div>
      </div>
    </SignInShell>
  );
}
