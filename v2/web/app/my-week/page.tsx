import Link from "next/link";
import { AccessError } from "@/lib/data/access";
import { validDate } from "@/lib/data/catalog";
import { getMyWeek } from "@/lib/data/my-week";
import { mondayOf } from "@/lib/domain/time";
import { initials } from "@/lib/format";
import { requireSession, today } from "@/lib/session";
import { Empty } from "../ui/parts";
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
    return <main className="signin"><Empty lede={e.message} line="Ask your admin to check your membership." action={<Exit />} /></main>;
  }
  return (
    <div className="my-week">
      <header className="week-account">
        <span className="rail-logo" role="img" aria-label="Daylens" />
        <span className="avatar">{initials(week.name)}</span>
        <div className="grow"><b>{week.name}</b><small>{week.orgName}</small></div>
        {week.role !== "employee" && (
          <Link className="btn quiet small" href={week.role === "approver" ? "/timesheets" : "/overview"}>
            {week.role === "approver" ? "Approvals" : "Dashboard"}
          </Link>
        )}
        <Exit />
      </header>
      <WeekEditor key={session.memberId + week.weekStart} week={week} current={mondayOf(await today(week.timeZone))} />
    </div>
  );
}
