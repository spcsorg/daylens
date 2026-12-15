import { SignOutButton } from "@clerk/nextjs";
import type { ReactNode } from "react";
import { webSignIn } from "@/lib/web-config";
import { AccessError } from "@/lib/data/access";
import { loadViewer } from "@/lib/session";
import { signOut } from "../actions";
import { Sidebar } from "../ui/Sidebar";
import { Empty } from "../ui/parts";

export const dynamic = "force-dynamic";

function Exit({ className }: { className: string }) {
  return webSignIn() ? (
    <SignOutButton redirectUrl="/sign-in"><button type="button" className={className}>Sign out</button></SignOutButton>
  ) : (
    <form action={signOut}><button type="submit" className={className}>Sign out</button></form>
  );
}

export default async function AdminLayout({ children }: { children: ReactNode }) {
  let viewer;
  try {
    viewer = await loadViewer();
  } catch (e) {
    if (!(e instanceof AccessError)) throw e;
    return (
      <main className="signin">
        <Empty
          lede={e.message}
          line="The dashboard is for admins and approvers. Your own day is in the Daylens app on your computer."
          action={<Exit className="btn secondary small" />}
        />
      </main>
    );
  }
  const { admin: me, reviewer } = viewer;
  if (reviewer) return (
    <div className="window" style={{ flexDirection: "column" }}>
      <header className="toolbar" style={{ padding: "10px 16px", borderBottom: "1px solid var(--line)" }}>
        <span className="rail-logo" aria-hidden="true" />
        <span className="grow">{reviewer.name} · {reviewer.orgName}</span>
        <Exit className="btn secondary small" />
      </header>
      <main className="main">{children}</main>
    </div>
  );
  return (
    <div className="window">
      <Sidebar org={me.org.shortName} admin={me.member} waiting={me.waitingTimesheets} signOut={<Exit className="menu-item" />} />
      <main className="main">{children}</main>
    </div>
  );
}
