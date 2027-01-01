import { dayRange, longDate, monthName } from "./format";
import { ACTIVE_DAY_SECONDS, addDays, isoWeekday, mondayOf } from "./domain/time";

export type PeriodKind = "day" | "week" | "month";

export type Period = {
  kind: PeriodKind;
  from: string;
  to: string;
  /** The days counted, Monday to Sunday for a week. */
  label: string;
  current: boolean;
  earlier: string;
  later: string | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function monthEnd(date: string): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** `newest` is the last day that can be opened. */
export function period(kind: string | undefined, date: string | undefined, today: string, newest = today): Period {
  const k: PeriodKind = kind === "day" || kind === "month" ? kind : "week";
  const anchor = date && DATE.test(date) && date <= newest ? date : newest;
  if (k === "day") {
    return { kind: k, from: anchor, to: anchor, label: longDate(anchor), current: anchor === today, earlier: addDays(anchor, -1), later: anchor < newest ? addDays(anchor, 1) : null };
  }
  if (k === "month") {
    const from = anchor.slice(0, 8) + "01";
    const to = monthEnd(from);
    const current = today >= from && today <= to;
    return { kind: k, from, to, label: monthName(from), current, earlier: addDays(from, -1).slice(0, 8) + "01", later: to < newest ? addDays(to, 1) : null };
  }
  const from = mondayOf(anchor);
  const to = addDays(from, 6);
  const current = today >= from && today <= to;
  return { kind: k, from, to, label: dayRange(from, to), current, earlier: addDays(from, -7), later: to < newest ? addDays(from, 7) : null };
}

/** A period of people's recorded work, up to yesterday: a day reaches the firm once it is over. */
export const workPeriod = (kind: string | undefined, date: string | undefined, today: string) => period(kind, date, today, addDays(today, -1));

/** The days a week view draws: the firm's working days, and any other day worked, so weekend work isn't hidden. */
export function daysDrawn<T extends { date: string; seconds: number }>(days: T[], workingDays: number[]): T[] {
  return days.filter((d) => workingDays.includes(isoWeekday(d.date)) || d.seconds >= ACTIVE_DAY_SECONDS);
}
