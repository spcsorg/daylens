import Link from "next/link";
import type { ReactNode } from "react";
import { AccessError } from "@/lib/data/access";
import { pages } from "@/lib/pages";
import { loadViewer } from "@/lib/session";
import { Exit } from "../my-week/Exit";
import { Sidebar } from "../ui/Sidebar";
import { Empty } from "../ui/parts";

export const dynamic = "force-dynamic";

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
          line="Ask your admin to check your membership."
          action={<Exit />}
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
        <Link href="/timesheets" className="btn quiet small">Approvals</Link>
        <Link href="/team" className="btn quiet small">Your team</Link>
        <Link href="/my-week" className="btn quiet small">My week</Link>
        <Exit />
      </header>
      <main className="main">{children}</main>
    </div>
  );
  return (
    <div className="window">
      <Sidebar org={me.org.shortName} admin={me.member} waiting={me.waitingTimesheets} pages={pages(me)} signOut={<Exit className="menu-item" />} />
      <main className="main">{children}</main>
    </div>
  );
}
