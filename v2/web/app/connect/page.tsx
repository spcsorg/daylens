import { redirect } from "next/navigation";
import { currentSession, devSignInEnabled } from "@/lib/auth";
import { appDb } from "@/lib/db/client";
import { initials } from "@/lib/format";
import { connectingMember, connectQuery, connectRedirect, parseConnect } from "@/lib/org/api";
import { Empty } from "../ui/parts";
import { approve } from "./actions";

export const dynamic = "force-dynamic";

const PLATFORM = { windows: "Windows", macos: "macOS", linux: "Linux" };

function Problem({ lede, line, back }: { lede: string; line: string; back?: string }) {
  return (
    <main className="signin">
      <Empty lede={lede} line={line} action={back && <a className="btn secondary small" href={back}>Back to Daylens</a>} />
    </main>
  );
}

/** Where the Daylens app sends a person to connect their computer to their firm. Connect hands the app a one-time code. */
export default async function Connect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const request = parseConnect(await searchParams);
  if (!request) return <Problem lede="This link didn’t come from Daylens" line="Open Daylens on your computer, go to Settings and choose Sign in with Microsoft." />;
  const session = await currentSession();
  if (!session) {
    if (!devSignInEnabled()) return <Problem lede="Sign-in isn’t set up here" line="Daylens Enterprise signs people in with their work Microsoft account, and this server doesn’t have it yet." />;
    redirect(`/sign-in?next=${encodeURIComponent(`/connect?${connectQuery(request)}`)}`);
  }
  const who = await connectingMember(appDb(), session.memberId);
  if (!who) {
    return <Problem lede="You’re not in a firm on Daylens" line="Ask your firm’s Daylens admin to add you, then sign in again from the Daylens app." back={connectRedirect(request, { error: "not_in_org" })} />;
  }
  if (who.status !== "active") {
    return (
      <Problem
        lede={`Your Daylens account at ${who.shortName} is switched off`}
        line="Ask your firm’s Daylens admin to switch it back on, then sign in again from the Daylens app."
        back={connectRedirect(request, { error: "deactivated" })}
      />
    );
  }
  const titles = who.titleSharing === "full";
  return (
    <main className="signin connect">
      <h1>Connect this computer to {who.shortName}?</h1>
      <div className="app-row" style={{ padding: 0 }}>
        <span className="avatar">{initials(who.name)}</span>
        <span className="app-row-text">
          <span className="app-row-name">{who.name}</span>
          <span className="app-row-detail">
            {who.email} · {request.deviceName}, {PLATFORM[request.platform]}
          </span>
        </span>
      </div>
      <p className="digest">
        {who.shortName} will see when you work, the apps and sites you use, {titles ? "your document and page titles, " : ""}which client and project each stretch is for, and the timesheets you send.
        It never sees what you type, your screen, your files, audio or browsing history, or anything you pause, exclude or delete.
      </p>
      <details>
        <summary>See exactly what’s shared</summary>
        <div className="connect-lists">
          <div>
            <h2>{who.shortName} sees</h2>
            <ul>
              <li>When each stretch of work started and ended, and time you were idle or away</li>
              <li>The app, and the site’s address for pages in a browser</li>
              <li>{titles ? "Window and page titles" : "No window or page titles: your firm keeps them off"}</li>
              <li>Daylens’s label and short summary for each stretch</li>
              <li>The client and project, and why Daylens matched it</li>
              <li>The timesheets you send, and when Daylens last ran on this computer</li>
            </ul>
          </div>
          <div>
            <h2>Never</h2>
            <ul>
              <li>Keystrokes or anything you type</li>
              <li>Screenshots, screen recordings or audio</li>
              <li>What’s in your files, or your browsing history</li>
              <li>Private windows, apps and sites you exclude, and paused time</li>
              <li>Anything you delete in Daylens, even after it was sent</li>
            </ul>
          </div>
        </div>
      </details>
      <form action={approve} className="connect-actions">
        <input type="hidden" name="query" value={connectQuery(request)} />
        <button type="submit" className="btn primary">Connect</button>
        <a className="btn quiet" href={connectRedirect(request, { error: "access_denied" })}>Cancel</a>
      </form>
      <p className="faint">You can sign out of {who.shortName} any time in Daylens Settings.</p>
    </main>
  );
}
