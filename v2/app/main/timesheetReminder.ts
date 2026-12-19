import type { TimesheetDue } from '../shared/desktopSync.ts'

const DAY = 86_400_000

const onDay = (ms: number, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(ms)

function weekOf(weekStart: string): string {
  const from = Date.parse(weekStart + 'T00:00:00Z')
  const day = (ms: number, month: boolean) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: month ? 'long' : undefined }).format(ms)
  const sameMonth = new Date(from).getUTCMonth() === new Date(from + 6 * DAY).getUTCMonth()
  return sameMonth ? `${day(from, false)}–${day(from + 6 * DAY, true)}` : `${day(from, true)} – ${day(from + 6 * DAY, true)}`
}

/** The notification for a week the person still owes, once as its deadline nears and once when it passes. */
export function timesheetReminder(due: TimesheetDue | null, now: number, shown: string[], timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (!due) return null
  const late = now > due.dueMs
  const key = `${due.weekStart}:${late ? 'late' : 'soon'}`
  if (shown.includes(key) || shown.includes(`${due.weekStart}:late`)) return null
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(due.dueMs)
  const week = weekOf(due.weekStart)
  if (late) {
    const weekday = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long' }).format(due.dueMs)
    return { key, title: 'Your timesheet is late', body: `Your week of ${week} was due ${weekday} at ${time}.` }
  }
  const day = onDay(due.dueMs, timeZone) === onDay(now, timeZone) ? 'today' : 'tomorrow'
  return { key, title: `Your timesheet is due ${day} at ${time}`, body: `Your week of ${week} isn’t sent yet.` }
}
