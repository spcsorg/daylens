import { createHash } from 'node:crypto'
import { MAX_ROW_SPAN_MS } from '../../capture/store.ts'
// The screens' reads, on a read-only connection. Every read hides what a pending deletion covers and what is past the
// retention cutoff, the same rules readHour and the search fence apply, so a deletion shows the moment it is in force.
import type Database from 'better-sqlite3'
import { MAX_INTERVAL_MS, siteOf } from '../../storage/derive.ts'
import { isSystemWindow } from '../../capture/defaults.ts'
import { presenceFromCapture, presenceTimeline, subtractSorted } from '../../capture/agents/attribution.ts'
import { PRESENCE_KINDS } from '../../storage/schema.ts'
import { readHour } from '../../storage/hours.ts'
import type { ProjectMerge } from '../../storage/index.ts'
import type { Reader as Finder } from '../../retrieval/reader.ts'
import { DAY_MS, pendingTombstones, tombstoneMatches, type Tombstone } from '../../storage/rules.ts'
import { STATUS_KEY } from '../../capture/history.ts'
import type { Downtime } from '../shared/sessions.ts'
import type { AppTime, DayView, GapReason, HourFacts, HourRow, Query, QueryResult, RecordingView, Source } from '../shared/types.ts'

export const HOUR_MS = 3_600_000

/** What a query handler reads from: the record, and the search index over it. */
export interface Sources {
  record: Reader
  finder: Finder
}

/** Each screen answers its own queries; the reader merges them. */
export type Handlers<Q extends Query> = { [K in Q['q']]: (src: Sources, q: Extract<Q, { q: K }>) => QueryResult[K] }

export interface Span {
  s: number
  e: number
  app_id: string
  app_name: string
  title: string | null
  url: string | null
  site: string | null
}

interface SpanFilter {
  asOf: number
  apps: string[]
  sites: string[]
}

interface VisitRow {
  t: number
  app_id: string
  app_name: string
  title: string | null
  url: string
  site: string | null
}

export function dateOf(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function startOf(date: string, addDays = 0): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(y, m - 1, d + addDays).getTime()
}

/** Adds each stretch of [spans] to the slots it falls in; `starts` are the slots' beginnings, in order. */
export function spread(spans: Iterable<Pick<Span, 's' | 'e'>>, starts: readonly number[]): number[] {
  const out = starts.map(() => 0)
  let i = 0
  for (const x of spans) {
    while (i + 1 < starts.length && starts[i + 1]! <= x.s) i++
    for (let k = i; k < starts.length && starts[k]! < x.e; k++) out[k]! += Math.max(0, Math.min(x.e, starts[k + 1] ?? x.e) - Math.max(x.s, starts[k]!))
  }
  return out
}

export function hourStarts(from: number, to: number): number[] {
  const out: number[] = []
  const d = new Date(from)
  for (let h = 0; ; h++) {
    const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + h).getTime()
    if (t >= to) break
    if (out.length === 0 || t > out[out.length - 1]!) out.push(t)
  }
  return out
}

export class Reader {
  readonly db: Database.Database
  readonly now: () => number
  private retentionDays: number | null | undefined = undefined

  constructor(db: Database.Database, now: () => number = Date.now) {
    this.db = db
    this.now = now
  }

  private generation = 0
  private earliest?: { revision: string; lo: number; first: number }

  // data_version sees commits by the capture connection. total_changes sees writes on our own connection.
  revision(): string {
    const version = this.db.prepare("SELECT data_version || ':' || total_changes() FROM pragma_data_version").pluck().get()
    return `${this.generation}:${version}`
  }

  /** Retention changed: the next read loads it again. */
  invalidate(): void {
    this.generation++
    this.retentionDays = undefined
  }

  /** One query's reads share one snapshot, so a deletion is either in force for all of them or for none. */
  read<T>(fn: () => T): T {
    return this.db.transaction(fn)()
  }

  // Read with every query, never cached: a deletion is hidden the moment its fence commits.
  private tombstones(): Tombstone[] {
    return pendingTombstones(this.db)
  }

  cutoff(asOf?: number): number | null {
    if (this.retentionDays === undefined) {
      const r = this.db.prepare(`SELECT value FROM settings WHERE key = 'retention_days'`).get() as { value: string } | undefined
      this.retentionDays = r ? (JSON.parse(r.value) as number | null) : null
    }
    return this.retentionDays === null ? null : (asOf ?? this.now()) - this.retentionDays * DAY_MS
  }

  /** Focus time in [from, to), clipped to it, with the system's own windows, pending deletions and time the person was away cut out. */
  spans(from: number, to: number, only?: SpanFilter): Span[] {
    return this.front(from, to, 'app_id IS NOT NULL', only) as Span[]
  }

  /** Chart totals without bringing every window in the record into the reader. */
  activity(starts: readonly number[], to: number, apps: readonly { app_id: string }[], from: number, asOf: number): number[] {
    const totals = starts.map(() => 0)
    const lo = Math.max(from, this.cutoff(asOf) ?? -Infinity)
    if (lo >= to) return totals
    const pending = this.tombstones()
    if (pending.length) return spread(this.fencedActivity(lo, to, pending), starts)

    const away = this.away(lo, to)
    const ranges = starts.flatMap((s, i) =>
      subtractSorted({ start: Math.max(lo, s), end: starts[i + 1] ?? to }, away).map(p => [i, p.start, p.end]))
    const system = apps.map(a => a.app_id).filter(isSystemWindow)
    // Limit each indexed seek to the longest actual interval that could cross its start.
    const rows = this.db.prepare(`
      WITH ranges(i, s, e) AS MATERIALIZED (SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?)),
           longest(ms) AS MATERIALIZED (SELECT max(end_wall_ms - start_wall_ms) FROM intervals WHERE start_wall_ms >= ? AND start_wall_ms < ?)
      SELECT i, (SELECT sum(min(end_wall_ms, e) - max(start_wall_ms, s)) FROM intervals
                 WHERE start_wall_ms >= s - ms AND start_wall_ms < e AND end_wall_ms > s AND end_wall_ms > start_wall_ms
                   AND app_id IS NOT NULL ${system.length ? 'AND app_id NOT IN (SELECT value FROM json_each(?))' : ''}) AS total
      FROM ranges CROSS JOIN longest
    `).all(JSON.stringify(ranges), lo - MAX_INTERVAL_MS, to, ...(system.length ? [JSON.stringify(system)] : [])) as { i: number; total: number | null }[]
    for (const row of rows) totals[row.i]! += row.total ?? 0
    return totals
  }

  // Pending deletions can cover only part of a site visit. Apply the same cuts as the calendar.
  private *fencedActivity(lo: number, to: number, pending: Tombstone[]): Generator<Pick<Span, 's' | 'e'>> {
    const visible = this.visible(lo, to, pending)
    const rows = this.db.prepare(`SELECT start_wall_ms, end_wall_ms, app_id, url FROM intervals
      WHERE start_wall_ms >= ? AND start_wall_ms < ? AND end_wall_ms > ? AND app_id IS NOT NULL ORDER BY start_wall_ms`)
      .raw().iterate(lo - MAX_INTERVAL_MS, to, lo) as Iterable<[number, number, string, string | null]>
    for (const [start, end, id, url] of rows) {
      for (const [s, e] of visible(start, end, id, url)) yield { s, e }
    }
  }

  private front(from: number, to: number, which: 'app_id IS NOT NULL' | 'app_id IS NULL', only?: SpanFilter): (Omit<Span, 'app_id' | 'app_name'> & { app_id: string | null; app_name: string | null })[] {
    const cutoff = this.cutoff(only?.asOf)
    const lo = cutoff === null ? from : Math.max(from, cutoff)
    if (lo >= to) return []
    // A common app can have a year of matches. For a short range, seek by date first.
    const index = only && to - lo <= 31 * DAY_MS ? 'INDEXED BY intervals_start' : ''
    const match = only ? 'AND (app_id IN (SELECT value FROM json_each(?)) OR site IN (SELECT value FROM json_each(?)))' : ''
    const rows = this.db
      .prepare(
        `SELECT start_wall_ms AS s, end_wall_ms AS e, app_id, app_name, title, title_state, url, site FROM intervals ${index}
         WHERE start_wall_ms >= ? AND start_wall_ms < ? AND end_wall_ms > ? AND ${which} ${match} ORDER BY start_wall_ms`,
      )
      .all(lo - MAX_INTERVAL_MS, to, lo, ...(only ? [JSON.stringify(only.apps), JSON.stringify(only.sites)] : [])) as { s: number; e: number; app_id: string | null; app_name: string | null; title: string | null; title_state: string | null; url: string | null; site: string | null }[]
    if (rows.length === 0) return []
    const visible = this.visible(lo, to, this.tombstones())
    const out: ReturnType<Reader['front']> = []
    for (const r of rows) {
      for (const [s, e] of visible(r.s, r.e, r.app_id, r.url)) {
        out.push({ s, e, app_id: r.app_id, app_name: r.app_name ?? r.app_id, title: r.title_state === 'ok' ? r.title : null, url: r.url, site: r.site })
      }
    }
    return out
  }

  private away(lo: number, to: number) {
    return presenceTimeline(lo, to, presenceFromCapture(this.db, lo, to)).filter((p) => p.state === 'away' || p.state === 'asleep')
  }

  // Read in start order so each stretch of time away can be skipped once it ends.
  private visible(lo: number, to: number, pending: Tombstone[]) {
    const away = this.away(lo, to)
    const cut = (parts: [number, number][], ts: number, te: number): [number, number][] =>
      parts.flatMap(([a, b]): [number, number][] => {
        if (te <= a || ts >= b) return [[a, b]]
        const keep: [number, number][] = []
        if (ts > a) keep.push([a, ts])
        if (te < b) keep.push([te, b])
        return keep
      })
    let k = 0
    return (start: number, end: number, id: string | null, url: string | null): [number, number][] => {
      const s = Math.max(start, lo), e = Math.min(end, to)
      if (e <= s || isSystemWindow(id)) return []
      let parts: [number, number][] = [[s, e]]
      for (const t of pending) {
        if (tombstoneMatches(t, id, url)) parts = cut(parts, t.from_wall_ms ?? Number.NEGATIVE_INFINITY, t.to_wall_ms ?? Number.POSITIVE_INFINITY)
      }
      while (k < away.length && away[k]!.end <= s) k++
      for (let j = k; j < away.length && away[j]!.start < e; j++) parts = cut(parts, away[j]!.start, away[j]!.end)
      return parts
    }
  }

  /** Pages opened in [from, to), from browser history, with pending deletions left out. */
  visits(from: number, to: number): VisitRow[] {
    const cutoff = this.cutoff()
    const lo = cutoff === null ? from : Math.max(from, cutoff)
    if (lo >= to) return []
    const rows = this.db
      .prepare(`SELECT event_wall_ms AS t, app_id, app_name, title, url FROM observations WHERE event_wall_ms >= ? AND event_wall_ms < ? AND kind = 'visit' AND app_id IS NOT NULL ORDER BY event_wall_ms, id`)
      .all(lo, to) as Omit<VisitRow, 'site'>[]
    const pending = this.tombstones()
    return rows
      .filter((r) => !pending.some((t) => tombstoneMatches(t, r.app_id, r.url) && r.t >= (t.from_wall_ms ?? Number.NEGATIVE_INFINITY) && r.t < (t.to_wall_ms ?? Number.POSITIVE_INFINITY)))
      .map((r) => ({ ...r, app_name: r.app_name ?? r.app_id, site: siteOf(r.url) }))
  }

  // Visits add their browser and page titles to an hour's facts, never time.
  withVisits(f: HourFacts & { total_ms: number }, visits: readonly VisitRow[]): HourFacts & { total_ms: number } {
    const apps = [...f.apps]
    const titles = [...f.titles]
    for (const v of visits) {
      if (!apps.some((a) => a.id === v.app_id)) apps.push({ id: v.app_id, name: v.app_name, ms: 0 })
      if (v.title && !titles.includes(v.title)) titles.push(v.title)
    }
    return { apps, titles, total_ms: f.total_ms }
  }

  facts(spans: readonly Span[]): HourFacts & { total_ms: number } {
    const apps = new Map<string, AppTime>()
    const titles = new Map<string, number>()
    let total = 0
    for (const x of spans) {
      const ms = x.e - x.s
      total += ms
      const a = apps.get(x.app_id) ?? { id: x.app_id, name: x.app_name, ms: 0 }
      a.ms += ms
      apps.set(x.app_id, a)
      if (x.title) titles.set(x.title, (titles.get(x.title) ?? 0) + ms)
    }
    return {
      apps: [...apps.values()].sort((a, b) => b.ms - a.ms),
      titles: [...titles.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t),
      total_ms: total,
    }
  }

  appTotals(spans: readonly Span[]): AppTime[] {
    return this.facts(spans).apps
  }

  // --- pauses, gaps, presence ---------------------------------------------------

  private activePause(now: number): { since_wall_ms: number; until_wall_ms: number | null } | null {
    return (
      (this.db
        .prepare(
          `SELECT since_wall_ms, until_wall_ms FROM pauses WHERE ended_wall_ms IS NULL AND app_id IS NULL AND (until_wall_ms IS NULL OR until_wall_ms > ?)
           ORDER BY since_wall_ms DESC LIMIT 1`,
        )
        .get(now) as { since_wall_ms: number; until_wall_ms: number | null } | undefined) ?? null
    )
  }

  private gaps(from: number, to: number): { reason: string; s: number; e: number }[] {
    const now = this.now()
    return (
      this.db
        .prepare(
          `SELECT reason, start_wall_ms AS s, coalesce(end_wall_ms, ?) AS e FROM capture_gaps
           WHERE scope IN ('all', 'focus') AND start_wall_ms < ? AND coalesce(end_wall_ms, ?) > ?`,
        )
        .all(now, to, now, from) as { reason: string; s: number; e: number }[]
    ).map((g) => ({ ...g, s: Math.max(g.s, from), e: Math.min(g.e, to) }))
  }

  private presence(from: number, to: number): { kind: string; state: string; t: number }[] {
    // Seek once per state kind, then choose the latest of those three. A presence heartbeat
    // participates in the partial index but must never displace a lock or sleep state.
    const latest = (kind: string) => `SELECT * FROM (
      SELECT kind, state, event_wall_ms AS t, id FROM observations WHERE ${PRESENCE_KINDS}
      AND kind = '${kind}' AND event_wall_ms < ? ORDER BY event_wall_ms DESC, id DESC LIMIT 1)`
    const before = this.db
      .prepare(`SELECT kind, state, t FROM (${['power', 'session', 'input'].map(latest).join(' UNION ALL ')}) ORDER BY t DESC, id DESC LIMIT 1`)
      .all(from, from, from) as { kind: string; state: string; t: number }[]
    const inside = this.db
      .prepare(`SELECT kind, state, event_wall_ms AS t FROM observations INDEXED BY observations_presence
        WHERE ${PRESENCE_KINDS} AND kind <> 'presence' AND event_wall_ms >= ? AND event_wall_ms < ? ORDER BY event_wall_ms`)
      .all(from, to) as { kind: string; state: string; t: number }[]
    return [...before, ...inside]
  }

  private gapReason(from: number, to: number): GapReason {
    const half = (to - from) / 2
    const byReason = new Map<string, number>()
    for (const g of this.gaps(from, to)) byReason.set(g.reason, (byReason.get(g.reason) ?? 0) + (g.e - g.s))
    const top = [...byReason.entries()].sort((a, b) => b[1] - a[1])[0]
    if (top && top[1] >= half) {
      if (top[0] === 'paused') return 'paused'
      if (top[0] === 'excluded') return 'excluded'
      if (top[0] === 'service_down' || top[0] === 'service_starting') return 'not_running'
      return 'stopped'
    }
    const states = this.presence(from, to).map((p) => `${p.kind}:${p.state}`)
    if (states.some((s) => s === 'power:sleep' || s === 'power:display_off')) return 'asleep'
    if (states.some((s) => s === 'session:locked')) return 'locked'
    if (states.some((s) => s === 'input:idle')) return 'idle'
    if (top) return top[0] === 'paused' ? 'paused' : top[0] === 'excluded' ? 'excluded' : 'nothing'
    return 'nothing'
  }

  // The current hour with nothing in it yet is still "recording now" unless something explains the silence.
  private emptyHour(from: number, to: number, current: boolean): GapReason | null {
    const reason = this.gapReason(from, to)
    return current && reason === 'nothing' ? null : reason
  }

  /** Imported gaps have no local stop details. A pause can outlast a whole shutdown. */
  downtime(day?: string): Downtime | null {
    const now = this.now()
    const gap = this.db.prepare(`SELECT id, start_wall_ms AS start_ms, end_wall_ms AS end_ms,
        json_extract(detail, '$.uncertain') AS uncertain FROM capture_gaps g
      WHERE reason = 'service_down' AND scope = 'all' AND end_wall_ms <= ?
        AND json_valid(detail) AND json_extract(detail, '$.clean_stop') IS NOT NULL
        AND ${day ? 'start_wall_ms <= ? AND end_wall_ms >= ?' : 'end_wall_ms - start_wall_ms >= ? AND end_wall_ms > ?'}
        AND NOT EXISTS (SELECT 1 FROM capture_gaps p WHERE p.reason = 'paused' AND p.scope = 'all'
          AND p.start_wall_ms <= g.start_wall_ms AND (p.end_wall_ms IS NULL OR p.end_wall_ms >= g.end_wall_ms))
      ORDER BY start_wall_ms DESC LIMIT 1`)
      .get(now, ...(day ? [startOf(day), startOf(day, 1)] : [DAY_MS, now - 7 * DAY_MS])) as
        { id: number; start_ms: number; end_ms: number; uncertain: number | null } | undefined
    if (!gap || gap.start_ms < (this.cutoff(now) ?? -Infinity)) return null
    const { id, start_ms, end_ms, uncertain } = gap
    // A deletion can split a gap. Neither edge of the cut is a time Daylens started or stopped.
    if (this.db.prepare(`SELECT 1 FROM deletions WHERE kind = 'range'
        AND (from_wall_ms IS NULL OR from_wall_ms <= ?) AND (to_wall_ms IS NULL OR to_wall_ms >= ?)
        LIMIT 1`).get(end_ms, start_ms)) return null
    // Gap IDs can be reused after deletion. Keep the dismissal separate without saving the restart time.
    const token = createHash('sha256').update(`${id}/${end_ms}`).digest('hex')
    return { start_ms, end_ms, token, uncertain: !!uncertain }
  }

  private stoppedSince(): number | null {
    const r = this.db
      .prepare(
        `SELECT min(start_wall_ms) AS s FROM capture_gaps WHERE end_wall_ms IS NULL AND scope = 'all'
         AND reason IN ('helper_crashed', 'helper_hung', 'helper_stalled', 'helper_unavailable', 'storage_failed', 'events_unavailable')`,
      )
      .get() as { s: number | null }
    return r.s
  }

  // --- days ----------------------------------------------------------------------

  firstDay(): string | null {
    const cutoff = this.cutoff()
    const lo = cutoff ?? Number.MIN_SAFE_INTEGER
    const revision = this.revision()
    const old = this.earliest
    if (old && old.revision === revision && lo >= old.lo && lo <= old.first) {
      return Number.isFinite(old.first) ? dateOf(old.first) : null
    }
    const r = this.db.prepare('SELECT min(start_wall_ms) AS s FROM intervals WHERE start_wall_ms >= ?').get(lo) as { s: number | null }
    const v = this.db.prepare(`SELECT event_wall_ms AS s FROM observations WHERE kind = 'visit' AND event_wall_ms >= ? ORDER BY event_wall_ms LIMIT 1`).get(lo) as { s: number } | undefined
    const first = Math.min(r.s ?? Number.POSITIVE_INFINITY, v?.s ?? Number.POSITIVE_INFINITY)
    this.earliest = { revision, lo, first }
    return Number.isFinite(first) ? dateOf(first) : null
  }

  /** Seek the next interval instead of walking through empty months. A span may straddle midnight. */
  *activityDays(): Generator<string> {
    const first = this.firstDay()
    const now = this.now()
    let from = this.cutoff() ?? (first ? startOf(first) : now)
    const next = this.db.prepare(`SELECT start_wall_ms FROM intervals
      WHERE start_wall_ms >= ? AND start_wall_ms < ? AND end_wall_ms > ? ORDER BY start_wall_ms LIMIT 1`).pluck()
    while (from < now) {
      const at = next.get(from - MAX_INTERVAL_MS, now, from) as number | undefined
      if (at === undefined) break
      const date = dateOf(Math.max(from, at))
      yield date
      from = startOf(date, 1)
    }
  }

  /** When the person sent something to an agent session they run: a prompt, an answer, an approval. */
  agentInputs(from: number, to: number): number[] {
    try {
      return this.db
        .prepare(
          `SELECT e.wall_ms FROM agent_events e LEFT JOIN agent_sessions s ON s.agent = e.agent AND s.session_id = e.session_id
           WHERE e.kind = 'user' AND coalesce(s.origin, 'interactive') = 'interactive' AND e.wall_ms >= ? AND e.wall_ms < ?`,
        )
        .pluck()
        .all(from, to) as number[]
    } catch {
      // No agent tables until agent sessions were turned on once.
      return []
    }
  }

  private projectCounts?: { revision: string; rows: { dir: string; n: number }[] }

  /** The folders agent sessions worked in, with how many turns each took. */
  agentProjects(): readonly { dir: string; n: number }[] {
    const revision = this.revision()
    if (this.projectCounts?.revision === revision) return this.projectCounts.rows
    try {
      const rows = this.db.prepare('SELECT project_dir AS dir, count(*) AS n FROM agent_turns WHERE project_dir IS NOT NULL GROUP BY project_dir').all() as { dir: string; n: number }[]
      this.projectCounts = { revision, rows }
      return rows
    } catch {
      return []
    }
  }

  /** The folders of projects the person merged, each with the folders of the one it went into. */
  projectMerges(): ReadonlyMap<string, string[]> {
    const row = this.db.prepare(`SELECT value FROM settings WHERE key = 'project_merges'`).get() as { value: string } | undefined
    return new Map((JSON.parse(row?.value ?? '[]') as ProjectMerge[]).flatMap((m) => m.from.map((x) => [x, m.into])))
  }

  /** The folders the person separated from the project Daylens had joined them to. */
  projectSplits(): ReadonlySet<string> {
    const row = this.db.prepare(`SELECT value FROM settings WHERE key = 'project_splits'`).get() as { value: string } | undefined
    return new Set(JSON.parse(row?.value ?? '[]') as string[])
  }

  /** Where the person's own agent sessions were working when they sent each prompt, in time order. */
  agentPrompts(from: number, to: number): { t: number; dir: string }[] {
    try {
      return this.db
        .prepare(
          `SELECT e.wall_ms AS t, coalesce(u.project_dir, s.project_dir) AS dir FROM agent_events e
           JOIN agent_sessions s ON s.agent = e.agent AND s.session_id = e.session_id LEFT JOIN agent_turns u ON u.agent = e.agent AND u.turn_key = e.turn_key
           WHERE e.kind = 'user' AND s.origin = 'interactive' AND e.wall_ms >= ? AND e.wall_ms < ? AND coalesce(u.project_dir, s.project_dir) IS NOT NULL ORDER BY e.wall_ms`,
        )
        .all(from, to) as { t: number; dir: string }[]
    } catch {
      return []
    }
  }

  /**
   * Written hours, and facts hours a person corrected: a correction shows whether or not AI wrote the hour. One saved
   * for an hour the person wasn't there for, with nothing in front, no page opened and nothing sent to an agent, is null: it folds.
   */
  writtenHours(from: number, to: number, spans: readonly Span[], visits: readonly VisitRow[], correctedOnly = false, inputs = this.agentInputs(from, to)): Map<number, { title: string | null; summary: string | null; detail: string | null; edited: boolean; named: boolean; noted: boolean } | null> {
    const out = new Map<number, { title: string | null; summary: string | null; detail: string | null; edited: boolean; named: boolean; noted: boolean } | null>()
    const cutoff = this.cutoff()
    const rows = this.db.prepare(`
      SELECT h.id, h.start_wall_ms, h.status, h.title, h.summary, h.detail, c.field, c.text,
             (c.edit_id IS NULL OR c.field_edited = 1) AS explicit
      FROM hours h LEFT JOIN corrections c ON c.hour_id = h.id AND c.undone_wall_ms IS NULL
      WHERE h.start_wall_ms >= ? AND h.start_wall_ms < ? ORDER BY h.start_wall_ms, c.id
    `).all(cutoff === null ? from : Math.max(from, cutoff), to) as {
      id: number; start_wall_ms: number; status: string; title: string | null; summary: string | null; detail: string | null
      field: string | null; text: string; explicit: number
    }[]
    if (!rows.length) return out
    const pending = this.tombstones().length > 0
    // A window without an identified app still counts. Advance through the sorted activity once.
    const front = [...spans, ...this.front(from, to, 'app_id IS NULL')].sort((a, b) => a.s - b.s)
    const moments = [...visits.map((v) => v.t), ...inputs].sort((a, b) => a - b)
    let i = 0, j = 0
    for (const [start, group] of Map.groupBy(rows, row => row.start_wall_ms)) {
      const h = group[0]!
      // Keep the canonical source and deletion-fence checks during an in-progress deletion.
      if (pending) {
        const visible = readHour(this.db, h.id)
        if (!visible || (visible.status !== 'written' && !visible.corrected.length)) continue
      }
      // Ordered by correction id, so a later active revision replaces the earlier one per field.
      const fields = new Map(group.filter(c => c.field !== null).map(c => [c.field, c]))
      if (h.status !== 'written' && !fields.size) continue
      while (i < front.length && front[i]!.e <= start) i++
      while (j < moments.length && moments[j]! < start) j++
      if (!fields.size && (front[i]?.s ?? Infinity) >= start + HOUR_MS && (moments[j] ?? Infinity) >= start + HOUR_MS) {
        out.set(start, null)
        continue
      }
      const value = (field: 'title' | 'summary' | 'detail') => {
        const c = fields.get(field)
        return correctedOnly && !c?.explicit ? null : c?.text ?? h[field]
      }
      out.set(start, {
        title: value('title'), summary: value('summary'), detail: correctedOnly ? null : value('detail'),
        edited: fields.size > 0, named: fields.has('title'), noted: fields.has('summary'),
      })
    }
    return out
  }

  /** The latest edit to an hour that hasn't been undone. */
  editOf(startMs: number): number | null {
    return (this.db.prepare('SELECT max(c.edit_id) AS id FROM corrections c JOIN hours h ON h.id = c.hour_id WHERE h.start_wall_ms = ? AND c.undone_wall_ms IS NULL').get(startMs) as { id: number | null }).id
  }

  day(date: string, sync?: { spans: Span[] }): DayView {
    const now = this.now()
    const today = dateOf(now)
    const from = startOf(date)
    const to = Math.min(startOf(date, 1), now)
    const spans = sync?.spans ?? (to > from ? this.spans(from, to) : [])
    const visits = !sync && to > from ? this.visits(from, to) : []
    const written = to > from ? this.writtenHours(from, to, spans, visits, !!sync) : new Map()
    const firstDay = this.firstDay()
    const isToday = date === today
    const hours: HourRow[] = []
    if (to > from) {
      const starts = hourStarts(from, to)
      const withActivity = new Set<number>()
      const byHour = new Map<number, Span[]>()
      for (const x of spans) {
        for (const h of starts) {
          if (x.e <= h || x.s >= h + HOUR_MS) continue
          const part = { ...x, s: Math.max(x.s, h), e: Math.min(x.e, h + HOUR_MS) }
          if (!byHour.has(h)) byHour.set(h, [])
          byHour.get(h)!.push(part)
          withActivity.add(h)
        }
      }
      const visitsByHour = new Map<number, VisitRow[]>()
      for (const v of visits) {
        const h = starts.findLast((s) => s <= v.t)
        if (h === undefined) continue
        if (!visitsByHour.has(h)) visitsByHour.set(h, [])
        visitsByHour.get(h)!.push(v)
        withActivity.add(h)
      }
      const active = [...withActivity, ...written.keys()].sort((a, b) => a - b)
      const currentHour = isToday ? starts[starts.length - 1]! : null
      const first = active[0] ?? currentHour
      const last = isToday ? currentHour : active[active.length - 1]
      const pause = isToday ? this.activePause(now) : null
      const stopped = isToday ? this.stoppedSince() : null
      if (first !== undefined && first !== null && last !== undefined && last !== null) {
        for (const h of starts) {
          if (h < first || h > last) continue
          const live = this.facts(byHour.get(h) ?? [])
          const f = this.withVisits(live, visitsByHour.get(h) ?? [])
          const w = written.get(h)
          const current = h === currentHour
          const empty = f.apps.length === 0
          hours.push({
            start_ms: h,
            end_ms: h + HOUR_MS,
            current,
            title: w?.title ?? null,
            summary: w?.summary ?? null,
            edited: w?.edited ?? false,
            facts: { apps: f.apps, titles: f.titles },
            gap: empty && !w ? this.emptyHour(h, Math.min(h + HOUR_MS, now), current) : null,
            recorded_until_ms: current ? (pause?.since_wall_ms ?? stopped ?? null) : null,
            from_history: live.apps.length === 0 && !empty,
          })
        }
      }
    }
    return { date, today, hours, total_ms: this.facts(spans).total_ms, first_day: firstDay }
  }

  /** The windows and pages in `focus`, each with its first and last sighting across `context`. */
  sources(focus: readonly Span[], context: readonly Span[]): Source[] {
    const key = (x: Span) => `${x.app_id}\u0000${x.url ?? ''}\u0000${x.title ?? ''}`
    const map = new Map<string, Source>()
    for (const x of focus) {
      const k = key(x)
      const s = map.get(k)
      if (s) {
        s.ms += x.e - x.s
        continue
      }
      map.set(k, {
        kind: x.url ? 'page' : 'window',
        app: { id: x.app_id, name: x.app_name, ms: 0 },
        title: x.title ?? x.site ?? x.app_name,
        url: x.url,
        site: x.site,
        first_ms: x.s,
        last_ms: x.e,
        ms: x.e - x.s,
      })
    }
    for (const x of context) {
      const s = map.get(key(x))
      if (!s) continue
      s.first_ms = Math.min(s.first_ms, x.s)
      s.last_ms = Math.max(s.last_ms, x.e)
    }
    return [...map.values()].sort((a, b) => b.ms - a.ms)
  }

  /** Each page opened, once by its title and site, with its first and last visit: a site can show one title at many addresses. */
  visitSources(visits: readonly VisitRow[]): Source[] {
    const map = new Map<string, Source>()
    for (const v of visits) {
      const title = v.title ?? v.site ?? v.url
      const k = `${v.app_id}\u0000${v.site}\u0000${title}`
      const s = map.get(k)
      if (s) {
        s.last_ms = v.t
        continue
      }
      map.set(k, { kind: 'visit', app: { id: v.app_id, name: v.app_name, ms: 0 }, title, url: v.url, site: v.site, first_ms: v.t, last_ms: v.t, ms: 0 })
    }
    return [...map.values()]
  }

  recordedDays(month: string): string[] {
    const from = startOf(`${month}-01`)
    const to = startOf(`${month}-01`, 40)
    const cutoff = this.cutoff()
    const rows = this.db
      .prepare(
        `SELECT DISTINCT CAST((start_wall_ms + tz_offset_min * 60000) / 86400000 AS INTEGER) AS d, app_id FROM intervals
         WHERE start_wall_ms >= ? AND start_wall_ms < ?
         UNION SELECT DISTINCT CAST((event_wall_ms + tz_offset_min * 60000) / 86400000 AS INTEGER), app_id FROM observations
         WHERE kind = 'visit' AND event_wall_ms >= ? AND event_wall_ms < ?`,
      )
      .all(Math.max(from - DAY_MS, cutoff ?? Number.MIN_SAFE_INTEGER), to, Math.max(from - DAY_MS, cutoff ?? Number.MIN_SAFE_INTEGER), to) as { d: number; app_id: string | null }[]
    const days = new Set<string>()
    for (const r of rows) {
      if (isSystemWindow(r.app_id)) continue
      const utc = new Date(r.d * DAY_MS)
      days.add(`${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, '0')}-${String(utc.getUTCDate()).padStart(2, '0')}`)
    }
    // A day whose every interval a pending deletion covers is not marked.
    return [...days].filter((d) => d.startsWith(month) && (this.tombstones().length === 0 || this.spans(startOf(d), startOf(d, 1)).length > 0 || this.visits(startOf(d), startOf(d, 1)).length > 0)).sort()
  }

  titleApps(): string[] {
    if (this.tombstones().length) return []
    const now = this.now()
    const today = startOf(dateOf(now))
    return this.db.prepare(`SELECT DISTINCT app_name FROM observations
        WHERE kind='focus' AND event_wall_ms BETWEEN ? AND ? AND last_seen_wall_ms >= ?
          AND app_name IS NOT NULL AND title_state='ok' AND length(title)>0
          AND run IN (SELECT run FROM capture_runs WHERE platform='macos')
        ORDER BY app_name COLLATE NOCASE`)
        .pluck().all(today - MAX_ROW_SPAN_MS, now, Math.max(today, this.cutoff() ?? today)) as string[]
  }

  recording(): RecordingView {
    const now = this.now()
    const pause = this.activePause(now)
    const titles = this.db
      .prepare(`SELECT detail FROM capture_gaps WHERE reason = 'titles_unavailable' AND end_wall_ms IS NULL ORDER BY start_wall_ms DESC LIMIT 1`)
      .get() as { detail: string | null } | undefined
    const run = this.db.prepare('SELECT last_heartbeat_wall_ms AS hb FROM capture_runs ORDER BY started_wall_ms DESC LIMIT 1').get() as { hb: number | null } | undefined
    const today = startOf(dateOf(now))
    const firstToday = this.db.prepare('SELECT min(start_wall_ms) AS s FROM intervals WHERE start_wall_ms >= ?').get(today) as { s: number | null }
    let agents: RecordingView['agents'] = []
    try {
      agents = this.db.prepare(`SELECT agent, state FROM agent_health WHERE state != 'ok'`).all() as RecordingView['agents']
    } catch {
      // No agent tables until agent sessions were turned on once.
    }
    return {
      pause: pause ? { since_ms: pause.since_wall_ms, until_ms: pause.until_wall_ms } : null,
      titles: titles ? (((titles.detail ? (JSON.parse(titles.detail) as { state?: string }).state : null) ?? 'degraded') as RecordingView['titles']) : 'ok',
      stopped_since_ms: this.stoppedSince(),
      last_heartbeat_ms: run?.hb ?? null,
      first_day: this.firstDay(),
      today_first_ms: firstToday.s,
      agents,
      browsers: this.browsers(),
    }
  }

  /**
   * Browsers whose extension sent pages this past month, then none while the browser's own history kept 60 different ones.
   * Time in front without a page can be a private window or an excluded site, so it never counts by itself.
   */
  quietBrowsers(): string[] {
    const from = Math.max(this.now() - 30 * DAY_MS, this.cutoff() ?? Number.NEGATIVE_INFINITY)
    const pending = this.tombstones()
    const deleted = (x: { app_id: string; url: string | null; s: number; e: number }) => pending.some((t) => tombstoneMatches(t, x.app_id, x.url) && (t.from_wall_ms ?? Number.NEGATIVE_INFINITY) <= x.s && x.s < (t.to_wall_ms ?? Number.POSITIVE_INFINITY) && x.e <= (t.to_wall_ms ?? Number.POSITIVE_INFINITY))
    const spans = this.db
      .prepare('SELECT app_id, app_name, url, start_wall_ms AS s, end_wall_ms AS e FROM intervals WHERE start_wall_ms > ? AND app_id IN (SELECT app_id FROM intervals WHERE start_wall_ms > ? AND url IS NOT NULL) ORDER BY start_wall_ms')
      .all(from, from) as { app_id: string; app_name: string; url: string | null; s: number; e: number }[]
    const visits = this.db.prepare(`SELECT app_id, url, event_wall_ms AS s, event_wall_ms AS e FROM observations WHERE event_wall_ms > ? AND source = 'browser_history' ORDER BY event_wall_ms`).all(from) as { app_id: string; url: string; s: number; e: number }[]
    const since = new Map<string, { name: string; kept: Set<string> }>()
    let i = 0
    for (const x of spans) {
      while (i < visits.length && visits[i]!.s < x.s) i++
      const browser = since.get(x.app_id)
      if (x.url !== null) {
        if (!deleted(x)) since.set(x.app_id, { name: x.app_name, kept: new Set() })
      } else if (browser) for (let k = i; k < visits.length && visits[k]!.s < x.e; k++) if (visits[k]!.app_id === x.app_id && !deleted(visits[k]!)) browser.kept.add(visits[k]!.url)
    }
    return [...since.values()].filter((b) => b.kept.size >= 60).map((b) => b.name)
  }

  private browsers(): RecordingView['browsers'] {
    const r = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(STATUS_KEY) as { value: string } | undefined
    return r ? (JSON.parse(r.value) as RecordingView['browsers']) : []
  }

  appPath(id: string): string | null {
    const r = this.db
      .prepare(`SELECT o.app_path FROM intervals i JOIN observations o ON o.id = i.obs_id WHERE i.app_id = ? AND o.app_path IS NOT NULL ORDER BY i.start_wall_ms DESC LIMIT 1`)
      .get(id) as { app_path: string } | undefined
    return r?.app_path ?? null
  }

  /** The site's saved icon, or else that of the nearest site it is part of. */
  siteIcon(site: string): Buffer | null {
    const icon = this.db.prepare('SELECT image FROM site_icons WHERE site = ?').pluck()
    for (let name = site; ; name = name.slice(name.indexOf('.') + 1)) {
      const image = icon.get(name) as Buffer | undefined
      if (image || !name.includes('.')) return image ?? null
    }
  }

  /** The newest file shown under this title that the screens may still show: not being deleted, not past retention. */
  document(appId: string, title: string): { path: string; app_path: string | null } | null {
    const cutoff = this.cutoff() ?? Number.NEGATIVE_INFINITY
    const pending = this.tombstones().filter((t) => tombstoneMatches(t, appId, null))
    // Search shows titles in NFC; a macOS file name is often captured decomposed.
    const rows = this.db
      .prepare(
        `SELECT o.document, o.app_path, i.start_wall_ms AS s, i.end_wall_ms AS e FROM intervals i JOIN observations o ON o.id = i.obs_id
         WHERE i.app_id = ? AND i.title IN (?, ?, ?) AND o.document IS NOT NULL ORDER BY i.start_wall_ms DESC`,
      )
      .all(appId, title, title.normalize('NFC'), title.normalize('NFD')) as { document: string; app_path: string | null; s: number; e: number }[]
    // A pending deletion is not yet cut into the intervals, so a row stays while any of its visible time is outside it.
    const r = rows.find((r) => r.e > cutoff && !pending.some((t) => (t.from_wall_ms ?? Number.NEGATIVE_INFINITY) <= Math.max(r.s, cutoff) && r.e <= (t.to_wall_ms ?? Number.POSITIVE_INFINITY)))
    return r ? { path: r.document, app_path: r.app_path } : null
  }
}

/** A facts hour's title: the apps it was spent in, longest first. */
export function factsTitle(apps: readonly AppTime[]): string {
  return apps
    .slice(0, 3)
    .map((a) => a.name)
    .join(' · ')
}
