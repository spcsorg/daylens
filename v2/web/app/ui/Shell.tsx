import type { ReactNode } from "react";
import type { Me } from "@/lib/data/queries";
import { pages } from "@/lib/pages";
import { Exit } from "../my-week/Exit";
import { Sidebar } from "./Sidebar";

/** The dashboard's frame: the sidebar, and the page beside it. */
export function Shell({ me, children }: { me: Me & { waitingTimesheets: number | null }; children: ReactNode }) {
  return (
    <div className="window">
      <Sidebar org={me.org.shortName} admin={me.member} waiting={me.waitingTimesheets} pages={pages(me)} signOut={<Exit className="menu-item" />} />
      <main className="main">{children}</main>
    </div>
  );
}
