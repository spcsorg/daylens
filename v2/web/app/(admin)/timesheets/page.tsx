import { getOdoo, getTimesheetReview, getTimesheets } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { projectInbox } from "@/lib/data/project-requests";
import { ReviewProject } from "../../ProjectRequests";
import { period } from "@/lib/period";
import { loadViewer, openPage, requireSession, today } from "@/lib/session";
import { reviewRows, tabs } from "./queue";
import { TimesheetsScreen } from "./TimesheetsScreen";

export default async function TimesheetsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const session = await requireSession();
  const { admin, reviewer } = await loadViewer();
  if (admin) await openPage("/timesheets");
  const timeZone = reviewer ? reviewer.timeZone : admin.org.timeZone;
  const week = period("week", params.date, await today(timeZone));
  const teamId = admin ? params.team : undefined;
  const queue = await getTimesheets(session, { weekStart: week.from, teamId });
  const inbox = await projectInbox(session);
  const tab = tabs.find((key) => key === params.tab) ?? "all";
  const rows = reviewRows(queue.people, tab);
  const selected = params.sheet ? rows.find((row) => row.sheet?.id === params.sheet) : rows.find((row) => row.sheet);
  let review = null;
  let problem = params.sheet && !selected ? "That timesheet is unavailable in this view." : null;
  if (selected?.sheet) {
    try {
      review = await getTimesheetReview(session, selected.sheet.id);
    } catch (e) {
      if (!(e instanceof AccessError)) throw e;
      problem = `Couldn’t open that timesheet. ${e.message}.`;
    }
  }
  return (
    <TimesheetsScreen
      key={[week.from, tab, teamId].join("/")}
      queue={queue}
      requests={<ReviewProject key={inbox.requests[0]?.id} memberId={session.memberId} inbox={inbox} />}
      tab={tab}
      week={week}
      teams={admin?.teams ?? null}
      teamId={teamId}
      review={review}
      problem={problem}
      timeZone={timeZone}
      canExport={!!admin?.can.export}
      odoo={!!admin?.can.export && !!(await getOdoo(session))}
    />
  );
}
