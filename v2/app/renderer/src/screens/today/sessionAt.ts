const HOUR_MS = 3_600_000

/** The session a moment belongs to: the one starting then, else the one that fills most of the hour from it. */
export function sessionAt<T extends { start_ms: number; end_ms: number }>(sessions: readonly T[], at: number): T | null {
  const inside = (s: T) => Math.min(s.end_ms, at + HOUR_MS) - Math.max(s.start_ms, at)
  const near = sessions.filter((s) => inside(s) >= 0).sort((a, b) => inside(b) - inside(a))
  return sessions.find((s) => s.start_ms === at) ?? near[0] ?? null
}
