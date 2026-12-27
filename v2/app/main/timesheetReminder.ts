import type { TimesheetUnsent } from '../shared/desktopSync.ts'

const DAY = 86_400_000

const from = (weekStart: string, days: number) => new Date(Date.parse(weekStart + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10)

/** A week's days, Monday first. */
export const daysOf = (weekStart: string): string[] => Array.from({ length: 7 }, (_, i) => from(weekStart, i))

function weekOf(weekStart: string): string {
  const day = (date: string, month: boolean) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: month ? 'long' : undefined }).format(new Date(date))
  const last = from(weekStart, 6)
  return weekStart.slice(0, 7) === last.slice(0, 7) ? `${day(weekStart, false)}–${day(last, true)}` : `${day(weekStart, true)} – ${day(last, true)}`
}

/** The notification for a week that isn't sent, once, from the Monday after it. `today` is a local date. */
export function timesheetReminder(unsent: TimesheetUnsent | null, today: string, shown: string[]) {
  if (!unsent || today < from(unsent.weekStart, 7) || shown.some((key) => key.startsWith(unsent.weekStart))) return null
  return { key: unsent.weekStart, title: 'Your timesheet isn’t sent yet', body: `Open your week of ${weekOf(unsent.weekStart)} to check and send it.` }
}
