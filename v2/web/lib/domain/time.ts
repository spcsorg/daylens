const MINUTE = 60_000;
export const DAY_MS = 86_400_000;

/** Less than this in a day reads as no activity: a glance at email on a day off isn't a day worked. */
export const ACTIVE_DAY_SECONDS = 15 * 60;

let last: { zone: string; format: Intl.DateTimeFormat } | undefined;

function offsetMinutes(ms: number, timeZone: string): number {
  // Reuse the formatter across a firm's blocks, but calculate the offset at each instant.
  if (last?.zone !== timeZone) last = { zone: timeZone, format: new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }) };
  const parts = last.format.formatToParts(ms);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((asUtc - Math.floor(ms / MINUTE) * MINUTE) / MINUTE);
}

/** An IANA zone name. UTC offsets like "+02:00" are refused: Postgres reads them with the sign flipped. */
export function validZone(zone: string) {
  return zone === "UTC" || Intl.supportedValuesOf("timeZone").includes(zone);
}

export function localDate(ms: number, timeZone: string): string {
  return new Date(ms + offsetMinutes(ms, timeZone) * MINUTE).toISOString().slice(0, 10);
}

/** The instant a local wall-clock time on a date falls at, which is what a firm means by "core hours start at 8:30". */
export function atLocalTime(date: string, minutes: number, timeZone: string): number {
  const utc = Date.parse(`${date}T00:00:00Z`) + minutes * MINUTE;
  const guess = utc - offsetMinutes(utc, timeZone) * MINUTE;
  const offset = offsetMinutes(guess, timeZone);
  const adjusted = utc - offset * MINUTE;
  // When the clock skips the requested time, use the later instant so midnight never falls on yesterday.
  return adjusted < guess && offsetMinutes(adjusted, timeZone) !== offset ? guess : adjusted;
}

export function dayStart(date: string, timeZone: string): number {
  return atLocalTime(date, 0, timeZone);
}

/** The next day's midnight, so a day is 23 or 25 hours long when the clocks change. */
export function dayEnd(date: string, timeZone: string): number {
  return dayStart(addDays(date, 1), timeZone);
}

/** Where an instant sits on the clock of a local date, in hours from its midnight: 9:00 is 9 even on a 25-hour day. */
export function wallHours(ms: number, date: string, timeZone: string): number {
  return (ms + offsetMinutes(ms, timeZone) * MINUTE - Date.parse(`${date}T00:00:00Z`)) / 3_600_000;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function monthsBefore(date: string, months: number) {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) - months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Monday is 1, Sunday is 7, as in ISO 8601. */
export function isoWeekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
}

export function mondayOf(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

/** When the timesheet for the week starting on a Monday is due, under the firm's policy. */
export function timesheetDue(policy: { timeZone: string; deadlineDay: number; deadlineTime: number }, weekStart: string): number {
  return atLocalTime(addDays(weekStart, policy.deadlineDay - 1), policy.deadlineTime, policy.timeZone);
}

export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
