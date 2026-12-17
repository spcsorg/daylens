// Sun and horizon positions are fractions of the frame. Elevation is in radians.
export const LOOK = [
  { x: 0.23, y: 0.625, turbidity: 1.5, exposure: 1.1, elevation: 0.066, horizon: 0.63, ambient: 0.85 },
  { x: 0.3, y: 0.19, turbidity: 1.14, exposure: 1.38, elevation: 0.35, horizon: 1.01, ambient: 0.64 },
  { x: 0.53, y: 0.1, turbidity: 0.49, exposure: 1.17, elevation: 1.0, horizon: 1.06, ambient: 0.5 },
  { x: 0.8, y: 0.21, turbidity: 2, exposure: 1.15, elevation: 0.098, horizon: 1.03, ambient: 0.72 },
]

// Catmull-Rom through the keyframes, so the sun rides one arc instead of straight legs between steps.
export function sunAt(phase: number): [number, number] {
  const last = LOOK.length - 1
  const t = Math.min(Math.max(phase, 0), last)
  const i = Math.min(Math.floor(t), last - 1)
  const f = t - i
  const k = (n: number) => LOOK[Math.min(Math.max(n, 0), last)]!
  const [p0, p1, p2, p3] = [k(i - 1), k(i), k(i + 1), k(i + 2)]
  const curve = (a: number, b: number, c: number, d: number) =>
    0.5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (3 * b - a - 3 * c + d) * f * f * f)
  return [curve(p0.x, p1.x, p2.x, p3.x), curve(p0.y, p1.y, p2.y, p3.y)]
}
