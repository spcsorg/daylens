// DAYLENS_WINDOW_AT="x,y" creates the window at that point on the screen, so test runs (e2e, bench) open on a chosen
// display. Unset, the window opens where it always does.
export function windowAt(value: string | undefined): { x: number; y: number } | undefined {
  if (value === undefined) return undefined
  const m = /^\s*(-?\d+)\s*,\s*(-?\d+)\s*$/.exec(value)
  if (!m) throw new Error('DAYLENS_WINDOW_AT is not "x,y"')
  return { x: Number(m[1]), y: Number(m[2]) }
}
