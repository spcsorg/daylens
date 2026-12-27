import type { ReactNode } from "react";
import type { Session } from "@/lib/data/access";
import type { Me } from "@/lib/data/queries";
import { clock } from "@/lib/format";
import { pages } from "@/lib/pages";
import { Exit } from "../my-week/Exit";
import { Sidebar } from "./Sidebar";
import { VisitBar } from "./VisitBar";

/** The dashboard's frame: the sidebar, and the page beside it. */
export function Shell({ me, you, visit, children }: { me: Me & { waitingTimesheets: number | null }; you: string; visit?: Session["visit"]; children: ReactNode }) {
  return (
    <div className="window">
      <Sidebar org={me.org.shortName} admin={{ ...me.member, id: you }} waiting={me.waitingTimesheets} pages={pages(me)} signOut={<Exit className="menu-item" />} />
      <main className="main">
        {visit && <VisitBar id={visit.id} firm={me.org.name} canChange={visit.canChange} until={clock(visit.endsAt, me.org.timeZone)} msLeft={visit.msLeft} />}
        {children}
      </main>
    </div>
  );
}
