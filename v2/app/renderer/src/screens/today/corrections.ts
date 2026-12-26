import type { TimeCorrection } from '../../../../shared/sessions.ts'
import { query } from '../../lib/api.ts'
import { dayOf } from './calendarTime.ts'

const storage = 'daylens.calendarTimes'

function stored(): TimeCorrection[] {
  try {
    const times: TimeCorrection[] = JSON.parse(localStorage.getItem(storage) ?? '[]')
    return times.filter(t => [t?.start_ms, t?.end_ms, t?.recorded?.start_ms, t?.recorded?.end_ms].every(n => Number.isSafeInteger(n) && n > 0 && n < 8.64e15) && t.start_ms < t.end_ms)
  } catch {
    return []
  }
}

let times = stored()
const listeners = new Set<() => void>()

export const corrections = () => times

export function onCorrections(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Throws when there is no space to store them. */
export function setCorrections(next: TimeCorrection[]): void {
  localStorage.setItem(storage, JSON.stringify(next))
  times = next
  for (const fn of listeners) fn()
}

/** Drops the corrections whose session's start or end a deletion or retention removed. */
export async function forgetDeleted(): Promise<void> {
  const gone = new Set<TimeCorrection>()
  for (const t of times) {
    const { start_ms, end_ms } = t.recorded
    const days = await Promise.all([...new Set([dayOf(start_ms), dayOf(end_ms - 1)])].map(date => query({ q: 'sessions', date })))
    const sessions = days.flatMap(d => d.sessions)
    // Not an exact match: another time zone cuts the same record at another midnight.
    if (!sessions.some(s => s.start_ms <= start_ms && start_ms < s.end_ms) || !sessions.some(s => s.start_ms < end_ms && end_ms <= s.end_ms)) gone.add(t)
  }
  if (gone.size) setCorrections(times.filter(t => !gone.has(t)))
}
