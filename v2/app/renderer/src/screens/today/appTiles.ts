import type { AppTime } from '../../../../shared/types.ts'

export const TILE_GAP = 4
// An icon with a little room on both sides, and enough to press.
const TILE_MIN = 40

/** The apps wide enough for a tile of their own in a row `width` wide, longest first, and the rest, which share the last tile. */
export function splitTiles(apps: readonly AppTime[], width: number): { own: AppTime[]; rest: AppTime[] } {
  const total = apps.reduce((n, a) => n + a.ms, 0)
  let k = apps.length
  while (k > 1) {
    const gaps = (k < apps.length ? k : k - 1) * TILE_GAP
    if ((apps[k - 1]!.ms / total) * (width - gaps) >= TILE_MIN) break
    k--
  }
  // One app left over takes the last tile itself.
  if (k === apps.length - 1) k++
  return { own: apps.slice(0, k), rest: apps.slice(k) }
}

const HOUR_MS = 3_600_000
const STEPS = [0.25, 0.5, 1, 2, 4, 8].map((h) => h * HOUR_MS)

/** At most three round times to mark up the side of a chart whose tallest bar is `max`. */
export function axisMarks(max: number): number[] {
  const step = STEPS.find((s) => Math.round(max / s) <= 3) ?? STEPS.at(-1)!
  return Array.from({ length: Math.max(1, Math.round(max / step)) }, (_, i) => (i + 1) * step)
}
