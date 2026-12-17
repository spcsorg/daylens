// The week, totalled: the day totals added up, so the week's figure is the sum of the days shown above it, and the
// time per piece of work, each written hour's title gathered across the days.
import type { WeekView } from '../../../../shared/today.ts'

export interface Piece {
  title: string
  ms: number
}

export function weekTotal(week: WeekView): number {
  return week.days.reduce((n, d) => n + d.total_ms, 0)
}

/** The longest pieces of work, longest first; ties keep the order they first appeared in. Unwritten hours and blocks with no time are skipped. */
export function weekPieces(week: WeekView, limit = 6): Piece[] {
  const byTitle = new Map<string, number>()
  for (const d of week.days) for (const b of d.blocks) if (b.written && b.ms > 0) byTitle.set(b.title, (byTitle.get(b.title) ?? 0) + b.ms)
  return [...byTitle].map(([title, ms]) => ({ title, ms })).sort((a, b) => b.ms - a.ms).slice(0, limit)
}
