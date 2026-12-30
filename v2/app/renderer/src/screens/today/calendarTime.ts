import type { DaySessions, Downtime, Interval, SessionView, TimeCorrection } from '../../../../shared/sessions.ts'
import type { Action, ShellState } from '../../../../shared/types.ts'
import { dateKey, dayAndTime, parseKey } from '../../lib/format.ts'

export const HOUR_PX = 62
export const STEP = 5 * 60_000
export type Edge = 'move' | 'start' | 'end'
export const identity = (s: SessionView) => s.recorded?.start_ms ?? s.start_ms
export const dayOf = (ms: number) => dateKey(new Date(ms))

export function downtimeNotice(gap: Downtime, today: string, dismissed: string | null, login: ShellState['login_item']): { text: string; action?: string; request?: Action } | null {
  if (gap.token === dismissed) return null
  const end = dayAndTime(gap.end_ms, today)
  const text = gap.uncertain
    ? `Daylens wasn’t running for at least a day before ${end}.`
    : `Daylens wasn’t running from ${dayAndTime(gap.start_ms, today)} to ${end}.`
  if (login === false) return { text, action: 'Open at login', request: { a: 'login_item', on: true } }
  if (login === 'approval') return { text, action: 'Open Login Items', request: { a: 'open_login_items' } }
  return { text }
}

export function emptyDayText(day: DaySessions): string {
  if (day.total_ms > 0) return 'No sessions on this day'
  if (day.date === day.today) return 'Nothing recorded yet'
  return day.downtime ? 'Daylens wasn’t running' : 'Nothing recorded'
}

export function adjust(s: Interval, edge: Edge, steps: number, date: string, now: number): Interval | null {
  const day = parseKey(date)
  const min = day.getTime()
  const max = Math.min(day.setHours(24, 0, 0, 0), now)
  const start = new Date(s.start_ms)
  const shift = steps * STEP
  const least = Math.min(STEP, s.end_ms - s.start_ms)
  if (edge === 'move') {
    const length = s.end_ms - s.start_ms
    if (length > max - min) return null
    const base = dayOf(s.start_ms) === date ? s.start_ms : parseKey(date).setHours(start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds())
    const start_ms = Math.min(max - length, Math.max(min, base + shift))
    return { start_ms, end_ms: start_ms + length }
  }
  if (edge === 'start') return { start_ms: Math.max(min, Math.min(s.end_ms - least, s.start_ms + shift)), end_ms: s.end_ms }
  return { start_ms: s.start_ms, end_ms: Math.min(max, Math.max(s.start_ms + least, s.end_ms + shift)) }
}

export function replaceTime(times: TimeCorrection[], s: SessionView, next: Interval): TimeCorrection[] {
  const { start_ms, end_ms } = s.recorded ?? s
  const rest = times.filter(t => t.recorded.start_ms !== start_ms)
  if (next.start_ms !== start_ms || next.end_ms !== end_ms) rest.push({ recorded: { start_ms, end_ms }, start_ms: next.start_ms, end_ms: next.end_ms })
  return rest
}

export function lanes(sessions: Interval[]) {
  const ends: number[] = []
  const result: { index: number; count: number }[] = []
  let first = 0
  function finish() {
    for (; first < result.length; first++) result[first]!.count = ends.length
    ends.length = 0
  }
  for (const s of sessions) {
    if (ends.every(end => end <= s.start_ms)) finish()
    const free = ends.findIndex(end => end <= s.start_ms)
    const index = free < 0 ? ends.length : free
    ends[index] = s.end_ms
    result.push({ index, count: 1 })
  }
  finish()
  return result
}
