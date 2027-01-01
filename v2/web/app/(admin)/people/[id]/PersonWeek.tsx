import type { Tone } from "@/lib/colors";
import { activeSeconds, timeByApp } from "@/lib/domain/timeline";
import type { Person } from "@/lib/data/queries";
import { dayEnd, dayStart, wallHours } from "@/lib/domain/time";
import { clock, duration, dayOfMonth, hrs, roundHours, span, weekdayShort } from "@/lib/format";
import { daysDrawn } from "@/lib/period";
import { timesheetNote } from "@/lib/tables";
import { TimeBreakdown } from "./TimeBreakdown";
import { Panel, TimesheetStatus } from "../../../ui/parts";
import { WeekCalendar, type CalendarBlock } from "./WeekCalendar";

const SHEET: Record<string, string> = { approved: "Timesheet approved.", rejected: "Timesheet sent back.", submitted: "Timesheet sent.", draft: "Timesheet still a draft." };

/** "7.50 h this week, 6.00 h billable, almost all on Lakeside Breweries. Timesheet sent back." */
export function personSentence(data: Pick<Person, "totals" | "byProject" | "projects" | "timesheet">, when: string, week: boolean) {
  const { seconds, billableSeconds } = data.totals;
  if (!seconds) return `Nothing recorded ${when}.`;
  const byClient = new Map<string, { name: string; seconds: number }>();
  for (const { projectId, seconds: s } of data.byProject) {
    const p = projectId ? data.projects[projectId] : undefined;
    if (!p || p.internal) continue;
    const c = byClient.get(p.clientId) ?? byClient.set(p.clientId, { name: p.clientName, seconds: 0 }).get(p.clientId)!;
    c.seconds += s;
  }
  const top = [...byClient.values()].sort((a, b) => b.seconds - a.seconds)[0];
  const share = top ? top.seconds / seconds : 0;
  const most = !top || share < 0.3 ? "" : `, ${share >= 0.85 ? "almost all" : share >= 0.5 ? "mostly" : "the most"} on ${top.name}`;
  const billable = roundHours(billableSeconds) ? `${hrs(billableSeconds)} billable` : "none of it billable";
  const sheet = week ? ` ${data.timesheet ? SHEET[data.timesheet.status] : "No timesheet yet."}` : "";
  return `${hrs(seconds)} ${when}, ${billable}${most}.${sheet}`;
}

const HOUR_PX = 52;
/** Below this a block has room for its title only. */
const TWO_LINES_PX = 44;
const BLOCK_MIN_PX = 20;
/** The hours a week shows at least; it stretches to fit earlier or later blocks, as calendar apps do. */
const FIRST_HOUR = 8;
const LAST_HOUR = 21;

function clockHour(h: number) {
  return `${((h + 11) % 12) + 1} ${h < 12 ? "AM" : "PM"}`;
}

/** The person's week: days with time share the width, days without shrink, and each block is tinted by its client. */
export function PersonWeek({ data, tz, from, today, workingDays, tone }: { data: Person; tz: string; from: string; today: string; workingDays: number[]; tone: (clientId: string | undefined) => Tone }) {
  const work = data.entries.filter((e) => e.kind === "work");
  // A column holds the blocks that start that day, so it's drawn for those, not for time that ran past midnight into it.
  const all = data.days.map(({ date }) => {
    const [start, end] = [dayStart(date, tz), dayEnd(date, tz)];
    const entries = work.filter((e) => e.start >= start && e.start < end);
    return { date, entries, seconds: entries.reduce((a, e) => a + activeSeconds(e), 0) };
  });
  const days = daysDrawn(all, workingDays);
  const hours = days.flatMap((d) => d.entries.map((e) => [wallHours(e.start, d.date, tz), Math.min(24, wallHours(e.end, d.date, tz))] as const));
  // Where a day's midnight doesn't exist (a spring-forward at midnight), its first block can read as before it.
  const first = Math.max(0, Math.min(FIRST_HOUR, ...hours.map(([start]) => Math.floor(start))));
  const last = Math.max(LAST_HOUR, ...hours.map(([, end]) => Math.ceil(end)));
  const height = (last - first) * HOUR_PX;
  const y = (ms: number, date: string) => (Math.min(last, Math.max(first, wallHours(ms, date, tz))) - first) * HOUR_PX;
  const blocks: CalendarBlock[] = days.flatMap((d, day) =>
    d.entries.map((e, i) => {
      const top = Math.min(y(e.start, d.date), height - BLOCK_MIN_PX - 1);
      const blockHeight = Math.max(BLOCK_MIN_PX, y(e.end, d.date) - top - 2);
      const project = e.projectId ? data.projects[e.projectId] : undefined;
      const client = project?.clientId ?? e.clientId;
      const length = e.clean ? duration(activeSeconds(e)) : hrs(activeSeconds(e));
      return {
        id: `${d.date}-${i}`,
        day,
        top: top + 1,
        height: blockHeight,
        label: e.label,
        tone: project ? tone(project.clientId) : "none",
        tall: blockHeight >= TWO_LINES_PX,
        at: clock(e.start, tz, false),
        length,
        when: `${span(e.start, e.end, tz)} · ${length}`,
        work: project ? (project.internal ? project.name : `${project.clientName} · ${project.name}`) : [client && data.byClient.find(c => c.clientId === client)?.name, "Needs a project"].filter(Boolean).join(" · "),
        summary: e.attribution === "auto" ? [e.summary, "Matched automatically."].filter(Boolean).join(" ") : e.summary,
        parts: e.clean ? timeByApp(e).map(([app, seconds]) => ({
          app, title: app, seconds, length: duration(seconds), where: e.label,
        })) : e.parts.map((p) => ({ app: p.app ?? "", title: p.title, where: [p.app, span(p.start, p.end, tz)].filter(Boolean).join(" · "), length: hrs((p.end - p.start) / 1000), seconds: (p.end - p.start) / 1000 })),
        ask: `/reports?${new URLSearchParams({ date: from, ...(client ? { client } : {}), ask: "1" })}`,
      };
    }),
  );
  const sheet = data.timesheet;
  return (
    <div className="person-week">
      <WeekCalendar
        key={from}
        days={days.map((d) => ({ date: d.date, name: weekdayShort(d.date), n: dayOfMonth(d.date), today: d.date === today, total: d.seconds > 0 ? hrs(d.seconds) : undefined }))}
        hours={Array.from({ length: last - first }, (_, h) => clockHour(first + h))}
        hourPx={HOUR_PX}
        blocks={blocks}
      />
      <div className="stack">
        <TimeBreakdown projects={data.projects} byProject={data.byProject} byClient={data.byClient} apps={data.apps} totals={data.totals} />
        <Panel title="Timesheet" figure={<TimesheetStatus status={sheet?.status ?? "missing"} pill />}>
          <p className="quiet-line">
            {!sheet
              ? "Not started yet."
              : timesheetNote(sheet, tz)}
          </p>
        </Panel>
      </div>
    </div>
  );
}
