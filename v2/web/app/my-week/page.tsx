import Link from "next/link";
import { AccessError } from "@/lib/data/access";
import { validDate } from "@/lib/data/catalog";
import { getMyWeek } from "@/lib/data/my-week";
import { getMySummary, summaryRequest } from "@/lib/data/summaries";
import { mondayOf } from "@/lib/domain/time";
import { loadWeekAdmin, requireSession, today } from "@/lib/session";
import { Avatar } from "../ui/Avatar";
import { Summary } from "../ui/Summary";
import { Exit } from "./Exit";
import { WeekEditor } from "./WeekEditor";
import "./my-week.css";

export const dynamic = "force-dynamic";

export default async function MyWeekPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const session = await requireSession();
  const { date } = await searchParams;
  const start = typeof date === "string" && validDate(date) ? mondayOf(date) : undefined;
  let week;
  try {
    week = await getMyWeek(session, start);
  } catch (e) {
    if (!(e instanceof AccessError)) throw e;
    return <main className="signin"><div className="empty"><p>{e.message}</p><Exit /></div></main>;
  }
  const now = await today(week.timeZone);
  const weekStart = week.weekStart;
  const editor = (
    <WeekEditor key={session.memberId + week.weekStart} memberId={session.memberId} week={week} current={mondayOf(now)} summary={
      <Summary load={async () => summaryRequest(await getMySummary(session, weekStart))} />
    } />
  );
  if (await loadWeekAdmin()) return <div className="my-week">{editor}</div>;
  return (
    <div className="my-week week-alone">
      <header className="week-account">
        <span className="rail-logo" aria-hidden="true" />
        <b className="grow">Daylens</b>
        <Avatar id={session.memberId} name={week.name} />
        <span className="week-name" title={week.orgName}>{week.name}</span>
        {week.role === "approver" && <Link className="btn quiet small" href="/timesheets">Approvals</Link>}
        <Exit className="btn quiet small" />
      </header>
      <main>{editor}</main>
    </div>
  );
}
