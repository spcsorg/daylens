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

/** Drops the corrections whose recorded session a deletion or retention removed. */
export async function forgetDeleted(): Promise<void> {
  const gone = new Set<number>()
  for (const date of new Set(times.map(t => dayOf(t.recorded.start_ms)))) {
    const { sessions } = await query({ q: 'sessions', date })
    for (const { recorded: r } of times)
      if (dayOf(r.start_ms) === date && !sessions.some(s => s.start_ms === r.start_ms && s.end_ms === r.end_ms)) gone.add(r.start_ms)
  }
  if (gone.size) setCorrections(times.filter(t => !gone.has(t.recorded.start_ms)))
}
