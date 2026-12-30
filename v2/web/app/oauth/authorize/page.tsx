import { SignOutButton } from "@clerk/nextjs";
import { webIdentity } from "@/lib/auth";
import { AccessError } from "@/lib/data/access";
import { changeAccount, getClaude, onThisComputer, readRequest } from "@/lib/data/claude";
import { requireSession } from "@/lib/session";
import { webOrigin, webSignIn } from "@/lib/web-config";
import { SignInShell } from "../../sign-in/SignInStage";
import { WorkEmail } from "../../sign-in/WorkEmail";
import { allow, cancel } from "./actions";
import "../../sign-in/work-email.css";

export const dynamic = "force-dynamic";

function Message({ title, line, children }: { title: string; line: string; children?: React.ReactNode }) {
  return (
    <SignInShell step="code">
      <div className="wl-content">
        <div className="wl-heading">
          <h1>{title}</h1>
          <p>{line}</p>
        </div>
        {children}
      </div>
    </SignInShell>
  );
}

/** Where Claude sends a person to connect it: they sign in as usual, then allow it once. */
export default async function Authorize({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = Object.fromEntries(Object.entries(await searchParams).filter((e): e is [string, string] => typeof e[1] === "string"));
  const origin = webOrigin();
  const asked = origin && readRequest(params, origin);
  if (!asked) return <Message title="We couldn’t connect Claude" line="Go back to Claude and connect Daylens again." />;
  const web = webSignIn();
  const next = `/oauth/authorize?${new URLSearchParams(params)}`;
  if (web) {
    const identity = await webIdentity(web);
    if (!identity) return <WorkEmail next={next} />;
    if (identity.status !== 200) return (
      <Message title="We couldn’t connect Claude" line={identity.status === 503 ? "We couldn’t check your access. Try again in a moment." : "Use a work email your firm added to Daylens."}>
        <a className="btn primary small" href={next}>Try again</a>
        <SignOutButton redirectUrl={next}><button className="btn quiet small">Use a different email</button></SignOutButton>
      </Message>
    );
  }

  const session = await requireSession();
  let account;
  let clients = false;
  try {
    account = await changeAccount(session);
    await getClaude(session);
    clients = true;
  } catch (e) {
    if (!(e instanceof AccessError)) throw e;
    if (!account) return <Message title="You can’t connect Claude" line="Use your own work account to connect Claude." />;
  }
  return (
    <Message
      title={`Connect Claude to ${account.firm}?`}
      line={`${account.email}. ${onThisComputer(asked.redirectUri) ? "Only continue if you just started Claude Code on this computer." : "You’ll go back to claude.ai."}`}
    >
      <form className="wl-content wl-actions">
        <p>Claude can ask your reviewer to return one of your weeks and send the reason you give it. It can’t see your hours or edit them.</p>
        <button className="btn primary small" formAction={allow.bind(null, params, session.memberId, "changes")}>Allow timesheet requests</button>
        {clients && <>
          <p>Or let Claude see team and client names and suggest clients for you to check. It can’t make timesheet requests with this connection.</p>
          <button className="btn secondary small" formAction={allow.bind(null, params, session.memberId, "clients")}>Allow client lists</button>
        </>}
        <button className="btn quiet small" formAction={cancel.bind(null, params)}>Cancel</button>
      </form>
    </Message>
  );
}
