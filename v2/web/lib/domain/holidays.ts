import { addDays, isoWeekday } from "./time";

/** A public holiday: "12-25" is every 25 December, "2027-03-26" that day only. One that moves gives the next working day off when it falls on a day off. */
export type Holiday = { name: string; date: string; moves?: boolean };
type Calendar = { workingDays: number[]; holidays?: Holiday[] };

/** Rwanda's fixed public holidays (Presidential Order 54/01 of 24/02/2017, articles 3 and 4): all but 7 April move off a weekend. */
export const RWANDA_HOLIDAYS: Holiday[] = [
  { name: "New Year’s Day", date: "01-01", moves: true },
  { name: "Day after New Year’s Day", date: "01-02", moves: true },
  { name: "National Heroes’ Day", date: "02-01", moves: true },
  { name: "Genocide against the Tutsi Memorial Day", date: "04-07" },
  { name: "Labour Day", date: "05-01", moves: true },
  { name: "Independence Day", date: "07-01", moves: true },
  { name: "Liberation Day", date: "07-04", moves: true },
  { name: "Assumption Day", date: "08-15", moves: true },
  { name: "Christmas Day", date: "12-25", moves: true },
  { name: "Boxing Day", date: "12-26", moves: true },
];

/** The holiday that makes this one of the firm's weekdays a day off, or null on an ordinary day and on a day off anyway. */
export function holidayOn({ workingDays, holidays = [] }: Calendar, date: string): string | null {
  if (!holidays.length || !workingDays.includes(isoWeekday(date))) return null;
  const on = (d: string) => holidays.find((h) => h.date === d) ?? holidays.find((h) => h.date === d.slice(5));
  const own = on(date);
  if (own) return own.name;
  // Back over the days off just before it: weekend holidays that move land here, after any holiday already on a weekday.
  const moved: Holiday[] = [];
  let taken = false;
  for (let d = addDays(date, -1), i = 0; i < 14; d = addDays(d, -1), i++) {
    const h = on(d);
    if (workingDays.includes(isoWeekday(d))) {
      if (!h) break;
      if (!moved.length) taken = true;
    } else if (h?.moves) moved.push(h);
  }
  // Two on one weekend share a single day off, which a holiday already on that day covers.
  return moved.length && !(taken && moved.length > 1) ? `${moved[0]!.name} (moved)` : null;
}

/** A day people are expected to work: one of the firm's weekdays that isn't a public holiday. */
export const isWorkingDay = (calendar: Calendar, date: string) => calendar.workingDays.includes(isoWeekday(date)) && !holidayOn(calendar, date);
