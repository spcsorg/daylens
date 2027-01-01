import { getApprovals, getOdoo } from "@/lib/data";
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
  const tab = tabs.find((key) => key === params.tab) ?? "all";
  const [{ queue, review }, inbox, odoo] = await Promise.all([
    getApprovals(session, { weekStart: week.from, teamId }, queue => {
      const rows = reviewRows(queue.people, tab);
      return rows.find(row => params.sheet ? row.sheet?.id === params.sheet : row.sheet)?.sheet?.id;
    }),
    projectInbox(session),
    admin?.can.export ? getOdoo(session) : null,
  ]);
  const problem = params.sheet && !review ? "That timesheet is unavailable in this view." : null;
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
      odoo={!!odoo}
    />
  );
}
