// Joins agent turns with what capture knows about the person: was anyone at the computer while the agent worked?
// Derived on read, never stored, so it always reflects the latest observations and corrections.

import type Database from 'better-sqlite3'
import { MAX_INTERVAL_MS } from '../../storage/derive.ts'
import { pendingTombstones, tombstoneMatches } from '../../storage/rules.ts'
import { PRESENCE_KINDS } from '../../storage/schema.ts'
import type { EventRow, TurnRow } from './store.ts'

export type Presence = 'present' | 'away' | 'asleep' | 'unknown'

export interface Interval {
  start: number
  end: number
}

export interface PresenceSpan extends Interval {
  state: Presence
  // Why the person counts as away: the screen was locked, or input went idle.
  why?: 'locked' | 'idle'
}

export interface PresenceInputs {
  // Times capture was running. Outside them nothing is known, so nothing is claimed.
  covered: Interval[]
  locked: Interval[]
  asleep: Interval[]
  idle: Interval[]
  // Capture gaps inside covered time.
  unknown: Interval[]
}

function clip(list: Interval[], from: number, to: number): Interval[] {
  return list.map((i) => ({ start: Math.max(i.start, from), end: Math.min(i.end, to) })).filter((i) => i.end > i.start)
}

// The person's state at every moment in [from, to). Asleep wins over locked, locked over unknown, unknown over idle.
export function presenceTimeline(from: number, to: number, inputs: PresenceInputs): PresenceSpan[] {
  const layers: [Interval[], Presence, PresenceSpan['why']][] = [
    [clip(inputs.asleep, from, to), 'asleep', undefined],
    [clip(inputs.locked, from, to), 'away', 'locked'],
    [clip(inputs.unknown, from, to), 'unknown', undefined],
    [clip(inputs.idle, from, to), 'away', 'idle'],
  ]
  const covered = clip(inputs.covered, from, to).sort((a, b) => a.start - b.start)
  let run = 0
  const cuts = new Set<number>([from, to])
  for (const [list] of layers) for (const i of list) cuts.add(i.start).add(i.end)
  for (const i of covered) cuts.add(i.start).add(i.end)
  const points = [...cuts].sort((a, b) => a - b)
  const out: PresenceSpan[] = []
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k]!
    const b = points[k + 1]!
    const mid = a + (b - a) / 2
    while (run < covered.length && covered[run]!.end <= mid) run++
    let state: Presence = run < covered.length && covered[run]!.start <= mid ? 'present' : 'unknown'
    let why: PresenceSpan['why']
    for (const [list, s, w] of layers) {
      if (list.some((i) => i.start <= mid && mid < i.end)) {
        state = s
        why = w
        break
      }
    }
    const last = out[out.length - 1]
    if (last && last.state === state && last.why === why && last.end === a) last.end = b
    else out.push(why ? { start: a, end: b, state, why } : { start: a, end: b, state })
  }
  return out
}

export interface WorkSegment extends Interval {
  agent: string
  session: string
  turn: string
  project: string | null
  origin: string
  opener: string
  activity: 'working' | 'waiting'
  presence: Presence
  why?: 'locked' | 'idle'
}

// The agent was working from the turn's start to its last recorded activity; never longer.
export function turnSpan(t: TurnRow): Interval | null {
  return t.last_activity_wall_ms > t.start_wall_ms ? { start: t.start_wall_ms, end: t.last_activity_wall_ms } : null
}

// From the last activity to a later end the agent did nothing on record: a stalled or failing request, or a stop.
export function turnTail(t: TurnRow): Interval | null {
  const from = Math.max(t.start_wall_ms, t.last_activity_wall_ms)
  return t.end_wall_ms !== null && t.end_wall_ms > from ? { start: from, end: t.end_wall_ms } : null
}

export function agentSegments(turns: readonly TurnRow[], events: readonly EventRow[], presence: readonly PresenceSpan[]): WorkSegment[] {
  const waits = new Map<string, Interval[]>()
  for (const e of events) {
    if (e.kind !== 'wait' || e.turn_key === null || e.end_wall_ms === null) continue
    const list = waits.get(e.turn_key) ?? []
    list.push({ start: e.wall_ms, end: e.end_wall_ms })
    waits.set(e.turn_key, list)
  }
  const out: WorkSegment[] = []
  for (const t of turns) {
    // A turn copied in from elsewhere proves when it started and ended, not that anything happened in between.
    if (t.replayed) continue
    const span = turnSpan(t) ?? { start: t.start_wall_ms, end: t.start_wall_ms }
    const pieces: { start: number; end: number; activity: 'working' | 'waiting' }[] = []
    let cursor = span.start
    for (const w of (waits.get(t.turn_key) ?? []).sort((a, b) => a.start - b.start)) {
      const ws = Math.max(w.start, cursor)
      const we = Math.min(w.end, span.end)
      if (we <= ws) continue
      if (ws > cursor) pieces.push({ start: cursor, end: ws, activity: 'working' })
      pieces.push({ start: ws, end: we, activity: 'waiting' })
      cursor = we
    }
    if (cursor < span.end) pieces.push({ start: cursor, end: span.end, activity: 'working' })
    const tail = turnTail(t)
    if (tail) pieces.push({ ...tail, activity: 'waiting' })
    for (const p of pieces) {
      for (const s of presence) {
        const a = Math.max(p.start, s.start)
        const b = Math.min(p.end, s.end)
        if (b <= a) continue
        const seg: WorkSegment = {
          start: a,
          end: b,
          agent: t.agent,
          session: t.session_id,
          turn: t.turn_key,
          project: t.project_dir,
          origin: t.origin,
          opener: t.opened_by,
          activity: p.activity,
          presence: s.state,
        }
        if (s.why) seg.why = s.why
        out.push(seg)
      }
    }
  }
  return out
}

export function unionMs(list: readonly Interval[]): number {
  const sorted = [...list].sort((a, b) => a.start - b.start)
  let total = 0
  let cs = -Infinity
  let ce = -Infinity
  for (const i of sorted) {
    if (i.start > ce) {
      if (ce > cs) total += ce - cs
      cs = i.start
      ce = i.end
    } else if (i.end > ce) ce = i.end
  }
  if (ce > cs) total += ce - cs
  return total
}

export interface WindowSummary {
  // Agent working time, counted once however many sessions ran at the same moment.
  working: Record<Presence, number>
  waiting: number
  sessions: { agent: string; session: string; project: string | null; origin: string; working_ms: number }[]
  user: { at: number; agent: string; session: string; act: string; basis: string | null }[]
}

export function summarize(segments: readonly WorkSegment[], events: readonly EventRow[], from: number, to: number): WindowSummary {
  const inWindow = segments.map((s) => ({ ...s, start: Math.max(s.start, from), end: Math.min(s.end, to) })).filter((s) => s.end > s.start)
  const working = { present: 0, away: 0, asleep: 0, unknown: 0 } as Record<Presence, number>
  for (const p of Object.keys(working) as Presence[]) working[p] = unionMs(inWindow.filter((s) => s.activity === 'working' && s.presence === p))
  const bySession = new Map<string, WindowSummary['sessions'][number] & { spans: Interval[] }>()
  for (const s of inWindow) {
    const k = `${s.agent}\u0000${s.session}`
    const e = bySession.get(k) ?? { agent: s.agent, session: s.session, project: s.project, origin: s.origin, working_ms: 0, spans: [] }
    if (s.activity === 'working') e.spans.push(s)
    bySession.set(k, e)
  }
  const sessions = [...bySession.values()].map(({ spans, ...rest }) => ({ ...rest, working_ms: unionMs(spans) }))
  return {
    working,
    waiting: unionMs(inWindow.filter((s) => s.activity === 'waiting')),
    sessions,
    user: events
      .filter((e) => e.kind === 'user' && e.wall_ms >= from && e.wall_ms < to)
      .map((e) => ({ at: e.wall_ms, agent: e.agent, session: e.session_id, act: e.detail, basis: e.basis })),
  }
}

export const LOCK_START = new Set(['locked', 'console_disconnect', 'remote_disconnect', 'logoff'])
export const LOCK_END = new Set(['unlocked', 'console_connect', 'remote_connect', 'logon'])

// The longest an idle report can trail the last input: the app runs the helper with a 120 s threshold.
const IDLE_NOTICE_MS = 3_600_000

export function lastInput(detail: string | null): number | null {
  try {
    const v = (JSON.parse(detail ?? 'null') as { last_input_wall_ms?: unknown } | null)?.last_input_wall_ms
    return typeof v === 'number' ? v : null
  } catch {
    return null
  }
}

export function presenceFromCapture(db: Database.Database, from: number, to: number, history = importedPresence(db, from, to)): PresenceInputs {
  // A deleted range keeps nothing, and one still being removed shows nothing: its rows and the gaps begun in it are left out.
  const ranges = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'deletions'`).get() !== undefined
  const kept = (col: string) => (ranges ? `AND NOT EXISTS (SELECT 1 FROM deletions d WHERE d.kind = 'range' AND ${col} >= d.from_wall_ms AND ${col} < d.to_wall_ms)` : '')
  // The state in force at `from` is the latest row of each kind before it; each lookup is one step down the index.
  const latest = (kind: string) =>
    `SELECT * FROM (SELECT id, kind, state, event_wall_ms, detail, source FROM observations WHERE ${PRESENCE_KINDS} AND kind = '${kind}' AND event_wall_ms < @from ${kept('event_wall_ms')} ORDER BY event_wall_ms DESC, id DESC LIMIT 1)`
  const rows = db
    .prepare(
      `SELECT kind, state, event_wall_ms AS at, detail, source FROM (
         SELECT id, kind, state, event_wall_ms, detail, source FROM observations WHERE ${PRESENCE_KINDS} AND event_wall_ms >= @from AND event_wall_ms < @to ${kept('event_wall_ms')}
         UNION ALL ${['session', 'power', 'input', 'presence'].map(latest).join(' UNION ALL ')}
         UNION ALL SELECT * FROM (SELECT id, kind, state, event_wall_ms, detail, source FROM observations WHERE ${PRESENCE_KINDS} AND kind = 'input' AND state = 'idle' AND event_wall_ms >= @to AND event_wall_ms < @ahead ${kept('event_wall_ms')} ORDER BY event_wall_ms, id LIMIT 1)
       ) ORDER BY event_wall_ms, id`,
    )
    .all({ from, to, ahead: to + IDLE_NOTICE_MS }) as { kind: string; state: string; at: number; detail: string | null; source: string }[]
  const prior = rows.find(r => r.at < from && r.kind === 'power')
  if (prior?.source === 'v1_history') {
    const native = db.prepare(`SELECT kind, state, event_wall_ms AS at, detail, source FROM observations
      WHERE ${PRESENCE_KINDS} AND kind = 'power' AND source <> 'v1_history' AND event_wall_ms < ? ${kept('event_wall_ms')}
      ORDER BY event_wall_ms DESC, id DESC LIMIT 1`).get(from) as typeof prior | undefined
    if (native?.state === 'resume') rows.splice(rows.findIndex(r => r.at >= native.at), 0, native)
  }
  // woke: the machine woke by itself and nobody has given evidence of being back yet, which is away like idle.
  const open: Record<'locked' | 'asleep' | 'idle' | 'woke', number | null> = { locked: null, asleep: null, idle: null, woke: null }
  const inputs: PresenceInputs = { covered: [], locked: [], asleep: [], idle: [], unknown: [] }
  const closeIf = (k: 'locked' | 'asleep' | 'idle' | 'woke', at: number) => {
    if (open[k] !== null && at > open[k]! && at > from) inputs[k === 'woke' ? 'idle' : k].push({ start: open[k]!, end: at })
    open[k] = null
  }
  // A lock, sleep or idle that began before a deleted range has no end left inside it: it ends where the range begins.
  const cuts = ranges ? (db.prepare(`SELECT from_wall_ms AS f, to_wall_ms AS t FROM deletions WHERE kind = 'range' AND from_wall_ms < ? ORDER BY from_wall_ms`).all(to) as { f: number; t: number }[]) : []
  let next = 0
  const crossRanges = (until: number) => {
    for (; next < cuts.length && cuts[next]!.f <= until; next++) for (const k of ['locked', 'asleep', 'idle', 'woke'] as const) closeIf(k, cuts[next]!.f)
  }
  for (const r of rows) {
    // Idle is reported once its threshold has passed and dates back to the last input: a report after `to` can start
    // before it. A deleted range inside stays unrecorded: idle stops at it and resumes after it.
    if (r.at >= to) {
      crossRanges(to)
      let since = lastInput(r.detail)
      if (since === null || since >= to || open.idle !== null) continue
      for (const c of cuts) {
        if (c.t <= since) continue
        if (c.f > since) inputs.idle.push({ start: since, end: c.f })
        since = c.t
      }
      if (since < to) open.idle = since
      continue
    }
    crossRanges(r.at)
    if (r.kind === 'session') {
      if (LOCK_START.has(r.state)) open.locked ??= r.at
      else if (LOCK_END.has(r.state)) closeIf('locked', r.at)
    } else if (r.kind === 'power') {
      if (r.state === 'sleep') {
        if (r.source !== 'v1_history') closeIf('woke', r.at)
        open.asleep ??= r.at
      } else if (r.state === 'resume' || r.state === 'resume_user') {
        closeIf('asleep', r.at)
        // Waking alone is not the person coming back: presence starts at the capture's evidence of them (below).
        if (r.state === 'resume_user') closeIf('woke', r.at)
        else if (r.source !== 'v1_history') open.woke ??= r.at
        // A wake that came while no helper was running is never reported, but a computer whose screen is on is not asleep.
      } else if (r.state === 'display_on') closeIf('asleep', r.at)
    } else if (r.kind === 'presence') {
      if (r.state === 'returned') closeIf('woke', r.at)
    } else if (r.kind === 'input') {
      // Away from the last input, not from when the helper noticed the idle threshold had passed.
      if (r.state === 'idle') open.idle ??= Math.min(r.at, lastInput(r.detail) ?? r.at)
      else if (r.state === 'active') closeIf('idle', r.at)
    }
  }
  crossRanges(to)
  for (const k of ['locked', 'asleep', 'idle', 'woke'] as const) closeIf(k, to)
  const runs = db
    .prepare('SELECT started_wall_ms AS s, coalesce(ended_wall_ms, last_heartbeat_wall_ms, started_wall_ms) AS e FROM capture_runs WHERE started_wall_ms < ? AND coalesce(ended_wall_ms, last_heartbeat_wall_ms, started_wall_ms) > ?')
    .all(to, from) as { s: number; e: number }[]
  // A deleted range was not recorded, whatever ran then: covered time stops at it and starts again after it.
  const deleted = ranges ? (db.prepare(`SELECT from_wall_ms AS start, to_wall_ms AS end FROM deletions WHERE kind = 'range' AND from_wall_ms < ? AND to_wall_ms > ? ORDER BY from_wall_ms`).all(to, from) as Interval[]) : []
  inputs.covered = runs.flatMap((r) => subtractSorted({ start: r.s, end: r.e }, deleted))
  const gaps = db
    .prepare(
      `SELECT start_wall_ms AS s, coalesce(end_wall_ms, ?) AS e FROM capture_gaps
       WHERE scope IN ('all', 'session', 'power') AND reason != 'excluded' AND start_wall_ms < ? AND coalesce(end_wall_ms, ?) > ? ${kept('start_wall_ms')}`,
    )
    .all(to, to, to, from) as { s: number; e: number }[]
  inputs.unknown = gaps.map((g) => ({ start: g.s, end: g.e }))
  if (history) {
    for (const k of ['locked', 'asleep', 'idle', 'unknown'] as const) inputs[k] = inputs[k].flatMap(p => subtractSorted(p, history.sessions))
    for (const p of history.away) inputs[p.reason].push(p)
    inputs.covered.push(...history.sessions)
  }
  return inputs
}

export function subtractSorted(span: Interval, recorded: readonly Interval[]): Interval[] {
  const parts: Interval[] = []
  let start = span.start
  for (const r of recorded) {
    if (r.start >= span.end) break
    if (r.end <= start) continue
    if (r.start > start) parts.push({ start, end: r.start })
    start = r.end
  }
  if (start < span.end) parts.push({ start, end: span.end })
  return parts
}

export function importedPresence(db: Database.Database, from: number, to: number) {
  if (!db.prepare(`SELECT 1 FROM meta WHERE key='v1_history_imported'`).get()) return null
  const rows = db.prepare(`SELECT i.start_wall_ms AS start, i.end_wall_ms AS end, i.app_id, i.url
    FROM intervals i JOIN observations o ON o.id=i.obs_id WHERE i.start_wall_ms >= ? AND i.start_wall_ms < ?
    AND i.end_wall_ms > ? AND i.end_wall_ms > i.start_wall_ms AND o.source='v1_history' ORDER BY i.start_wall_ms`)
    .all(from - MAX_INTERVAL_MS, to, from) as (Interval & { app_id: string | null; url: string | null })[]
  if (!rows.length) return null
  const pending = pendingTombstones(db).sort((a, b) => (a.from_wall_ms ?? -Infinity) - (b.from_wall_ms ?? -Infinity))
  const sessions = rows.flatMap(r => subtractSorted({ start: Math.max(from, r.start), end: Math.min(to, r.end) }, pending
    .filter(t => tombstoneMatches(t, r.app_id, r.url))
    .map(t => ({ start: t.from_wall_ms ?? -Infinity, end: t.to_wall_ms ?? Infinity }))))
  const states = `SELECT id, state, event_wall_ms AS at FROM observations WHERE ${PRESENCE_KINDS}
    AND kind=@kind AND source='v1_history' AND NOT EXISTS (SELECT 1 FROM deletions d WHERE d.kind='range' AND event_wall_ms>=d.from_wall_ms AND event_wall_ms<d.to_wall_ms)`
  const events = db.prepare(`SELECT * FROM (${states} AND event_wall_ms < @from ORDER BY at DESC, id DESC LIMIT 1)
    UNION ALL ${states} AND event_wall_ms >= @from AND event_wall_ms < @to
    UNION ALL SELECT * FROM (${states} AND event_wall_ms >= @to ORDER BY at, id LIMIT 1) ORDER BY at, id`)
  const cut = db.prepare(`SELECT min(from_wall_ms) FROM deletions WHERE kind='range' AND from_wall_ms > ? AND from_wall_ms < ?`).pluck()
  const away: (Interval & { reason: 'locked' | 'asleep' })[] = []
  for (const [kind, reason, returned] of [['session', 'locked', 'unlocked'], ['power', 'asleep', 'resume']] as const) {
    const rows = events.all({ kind, from, to }) as { at: number; state: string }[]
    let i = 0
    for (const [n, r] of rows.entries()) {
      const prev = rows[n - 1]
      if (!prev || r.state !== returned || prev.state === returned) continue
      const end = (cut.get(prev.at, r.at) as number | null) ?? r.at
      while (i < sessions.length && sessions[i]!.end <= prev.at) i++
      for (let j = i; j < sessions.length && sessions[j]!.start < end; j++) {
        const s = sessions[j]!
        away.push({ start: Math.max(s.start, prev.at), end: Math.min(s.end, end), reason })
      }
    }
  }
  return { sessions, away: away.sort((a, b) => a.start - b.start) }
}
