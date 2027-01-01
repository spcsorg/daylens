import { localDate } from "./domain/time";

/**
 * The one way leadership screens and exports write time: decimal hours with two places, as Harvest and Toggl report it
 * ("12.93 h"). Two places keep a quarter hour exact, so a screen, an export and a timesheet entry agree.
 */
export const roundHours = (seconds: number) => Math.round(Math.round(seconds * 1000) / 36_000) / 100;

const decimalHours = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const hoursText = (seconds: number) => decimalHours.format(roundHours(seconds));

export const hrs = (seconds: number) => `${hoursText(seconds)} h`;

export function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

export function initials(name: string): string {
  return name
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2);
}

let clockFormat: { zone: string; formatter: Intl.DateTimeFormat } | undefined;

export function clock(ms: number, timeZone: string, withPeriod = true): string {
  if (clockFormat?.zone !== timeZone) {
    clockFormat = { zone: timeZone, formatter: new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }) };
  }
  const s = clockFormat.formatter.format(ms);
  return withPeriod ? s : s.replace(/\s?[AP]M$/, "");
}

/** "8:12 – 9:40 AM", or "11:30 AM – 12:30 PM" when the two halves differ. */
export function span(start: number, end: number, timeZone: string): string {
  const a = clock(start, timeZone);
  const b = clock(end, timeZone);
  return a.slice(-2) === b.slice(-2) ? `${clock(start, timeZone, false)} – ${b}` : `${a} – ${b}`;
}

// A full attendance grid uses the same format hundreds of times on both server and browser.
function dayFormat(opts: Intl.DateTimeFormatOptions) {
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts });
  return (date: string) => formatter.format(new Date(`${date}T00:00:00Z`));
}

export const weekdayName = dayFormat({ weekday: "long" });
export const weekdayShort = dayFormat({ weekday: "short" });
export const dayOfMonth = (date: string) => Number(date.slice(8));
export const monthName = dayFormat({ month: "long" });
export const shortDate = dayFormat({ day: "numeric", month: "short" });
export const longDate = dayFormat({ weekday: "long", day: "numeric", month: "long" });

/** "Mon 21 Dec, 4:31 PM", on the firm's clock: the day is the firm's day, not UTC's. */
export const sentOn = (ms: number, timeZone: string) => {
  const date = localDate(ms, timeZone);
  return `${weekdayShort(date)} ${shortDate(date)}, ${clock(ms, timeZone)}`;
};

/** "16 – 20 November", or "30 November – 4 December" across months. */
export function dayRange(from: string, to: string): string {
  if (from.slice(0, 7) === to.slice(0, 7)) return `${dayOfMonth(from)} – ${dayOfMonth(to)} ${monthName(to)}`;
  return `${dayOfMonth(from)} ${monthName(from)} – ${dayOfMonth(to)} ${monthName(to)}`;
}

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
export const usd = (amount: number) => dollars.format(amount);
