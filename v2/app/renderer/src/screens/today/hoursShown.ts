// The hours a day's ribbon and the week's calendar draw: 8 AM to 6 PM, and further when there was work outside them.
import { hourLabel } from '../../lib/format.ts'

const HOUR_MS = 3_600_000

export function hoursShown(sessions: readonly { start_ms: number; end_ms: number }[]): { from: number; to: number } {
  let [from, to] = [8, 18]
  for (const s of sessions) {
    const start = new Date(s.start_ms)
    from = Math.min(from, start.getHours())
    // Work up to midnight ends on the next day, whose hour is 0.
    to = Math.max(to, Math.min(24, start.getHours() + Math.ceil((start.getMinutes() * 60_000 + s.end_ms - s.start_ms) / HOUR_MS)))
  }
  return { from, to }
}

/** Hours since midnight, as the clock shows them. */
export function hourOf(ms: number, dayStart: number): number {
  const d = new Date(ms)
  return ms >= new Date(dayStart).setHours(24, 0, 0, 0) ? 24 : d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
}

export function hourName(hour: number): string {
  return hour === 12 ? 'Noon' : hourLabel(new Date(2000, 0, 1, hour).getTime())
}
