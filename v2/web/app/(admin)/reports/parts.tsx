import Link from "next/link";
import type { Reports } from "@/lib/data/reports";
import { addDays, mondayOf } from "@/lib/domain/time";
import { dayOfMonth, dayRange, shortDate } from "@/lib/format";
import { Icon } from "../../ui/Icon";

/** One week's report with its filters, as Reports shows it and Intelligence answers from it. */
type ReportHeader = Pick<Reports, "weekStart" | "previousWeekStart" | "previousThrough" | "teams" | "clientOptions"> & {
  clients: { name: string }[];
  people: { name: string }[];
};
export type ReportTable = Omit<Reports, "orgName" | "apps" | "clients"> & {
  clients: Pick<Reports["clients"][number], "id" | "name" | "seconds" | "previousSeconds">[];
};
export type ReportProps<T extends ReportHeader = ReportHeader> = { data: T; now: string; team?: string; client?: string };

export function reportQuery(filters: { date?: string; team?: string; client?: string }) {
  return new URLSearchParams(Object.entries(filters).filter((e): e is [string, string] => !!e[1]));
}

export const lastWeek = ({ previousThrough, previousWeekStart }: ReportHeader) => previousThrough < addDays(previousWeekStart, 6) ? "Same point last week" : "Last week";

export function reportSub({ data, now, team, client }: ReportProps) {
  const days = dayRange(data.weekStart, addDays(data.weekStart, 6)) + (data.weekStart === mondayOf(now) ? ", so far" : "");
  return [days, data.teams.find((t) => t.id === team)?.name, client && (data.clients[0]?.name ?? "Filtered client")].filter(Boolean).join(" · ");
}

function weekLabel(from: string) {
  const to = addDays(from, 6);
  return (from.slice(0, 7) === to.slice(0, 7) ? dayOfMonth(from) : shortDate(from)) + "–" + shortDate(to);
}

/** The week and filters button, with the form it opens. */
export function ReportFilters({ path, data, now, team, client }: ReportProps & { path: string }) {
  const thisWeek = data.weekStart === mondayOf(now);
  return (
    <>
      <button className="btn secondary small" popoverTarget="report-filters" aria-label="Choose week and filters">
        {thisWeek ? "This week" : data.weekStart === addDays(mondayOf(now), -7) ? "Last week" : weekLabel(data.weekStart)} <Icon name="chevron-down" size={12} />
      </button>
      <form id="report-filters" popover="auto" action={path} aria-label="Report filters">
        <h2>Week and filters</h2>
        <label>Week containing<input type="date" name="date" defaultValue={data.weekStart} max={now} required /></label>
        <label>Team<select name="team" defaultValue={team ?? ""}>
          <option value="">All teams</option>
          {data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
        <label>Client<select name="client" defaultValue={client ?? ""}>
          <option value="">All clients</option>
          {data.clientOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>
        <div><Link href={`${path}?date=${mondayOf(now)}`} onClick={(e) => e.currentTarget.closest("form")?.hidePopover()}>Reset</Link>
          <button type="submit" className="btn small">Apply</button></div>
      </form>
    </>
  );
}

/** A stat with its unit muted after the number, and last week's figure under it. Only the billable share shows its change. */
export function Metric({ label, value, unit, previous, last, points }: { label: string; value: string; unit?: string; previous: string; last: string; points?: number | null }) {
  return (
    <div className="metric">
      <h2>{label}</h2>
      <strong>
        {value}{unit && <small>{unit}</small>}
        {!!points && <span data-good={points > 0}>{points > 0 ? "↑" : "↓"} {Math.abs(points)} pt{Math.abs(points) === 1 ? "" : "s"}</span>}
      </strong>
      <div>{last} {previous}</div>
    </div>
  );
}

export function Bar({ row, max }: { row: { seconds: number; previousSeconds: number }; max: number }) {
  return (
    <span className="report-bar" aria-hidden="true">
      <span style={{ width: (100 * row.seconds / max) + "%" }} />
      <i style={{ left: (100 * row.previousSeconds / max) + "%" }} />
    </span>
  );
}
