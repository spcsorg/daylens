import Link from "next/link";
import type { ReactNode } from "react";
import { AccessError } from "@/lib/data/access";
import { loadPhotos, loadViewer, requireSession } from "@/lib/session";
import { Exit } from "../my-week/Exit";
import { Photos } from "../ui/Avatar";
import { Shell } from "../ui/Shell";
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
  const [session, saved] = [await requireSession(), await loadPhotos()];
  if (reviewer) return (
    <div className="window reviewer">
      <header className="reviewer-bar">
        <div className="reviewer-account">
          <span className="rail-logo" aria-hidden="true" />
          <span title={`${reviewer.name} · ${reviewer.orgName}`}>{reviewer.name} · {reviewer.orgName}</span>
        </div>
        <nav aria-label="Reviewer">
          <Link href="/timesheets" className="btn quiet small">Approvals</Link>
          <Link href="/team" className="btn quiet small">Your team</Link>
          <Link href="/my-week" className="btn quiet small">My week</Link>
        </nav>
        <Exit />
      </header>
      <main className="main"><Photos saved={saved}>{children}</Photos></main>
    </div>
  );
  return <Photos saved={saved}><Shell me={me} you={session.memberId} visit={session.visit}>{children}</Shell></Photos>;
}
