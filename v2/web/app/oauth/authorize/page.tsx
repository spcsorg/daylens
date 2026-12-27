import { webIdentity } from "@/lib/auth";
import { AccessError } from "@/lib/data/access";
import { getClaude, onThisComputer, readRequest } from "@/lib/data/claude";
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
  if (web && !(await webIdentity(web))) return <WorkEmail next={`/oauth/authorize?${new URLSearchParams(params)}`} />;

  const session = await requireSession();
  let claude;
  try {
    claude = await getClaude(session);
  } catch (e) {
    if (!(e instanceof AccessError)) throw e;
    return <Message title="You can’t connect Claude" line="Only people who can add clients can. Ask your admin." />;
  }
  return (
    <Message
      title={`Connect Claude to ${claude.firm}?`}
      line="Claude can see your team and client names, and send you a list to check. It can’t see anyone’s hours, or add or change anything itself."
    >
      <p className="muted">
        {claude.email}. {onThisComputer(asked.redirectUri) ? "This connects Claude Code on this computer. Allow it only if you just started it." : "You’ll go back to claude.ai."}
      </p>
      <form className="wl-actions">
        <button className="btn primary wl-continue" formAction={allow.bind(null, params)}>Allow</button>
        <button className="btn quiet" formAction={cancel.bind(null, params)}>Cancel</button>
      </form>
    </Message>
  );
}
