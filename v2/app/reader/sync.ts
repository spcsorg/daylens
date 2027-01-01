import { setImmediate } from 'node:timers/promises'
import { readHour } from '../../storage/hours.ts'
import type { Change } from '../../storage/changes.ts'
import { addDays, datesBetween, dayEnd, dayStart, localDate } from '../../web/lib/domain/time.ts'
import { correctionExample, daySnapshot, type AttributionCorrection, type Corrections } from '../main/attributeWork.ts'
import { inside, publicSpans, type Interval, type Kept, type SyncQueue } from '../main/syncQueue.ts'
import type { DayBlock, HeldReceipt, SyncBlock, SyncConfig } from '../shared/desktopSync.ts'
import type { FirmDay, FirmShare } from '../shared/firm.ts'
import { appCuts } from '../shared/managedApps.ts'
import { HOUR_MS, dateOf, startOf, type Reader, type Span } from './queries.ts'
import { sessionEnd } from './sessions.ts'
import { isBrowser } from './work.ts'

export type SyncRequest = { type: 'sync'; config: SyncConfig | null } | { type: 'sync-reject'; blocks: SyncBlock[] } | { type: 'sync-ack'; blocks: SyncBlock[]; held?: HeldReceipt[] }

const web = (x: Span) => x.site !== null || isBrowser(x)

type Stretch = Pick<Kept, 'startMs' | 'until'>

const releaseKey = (date: string, zone: string) => `firm:${zone}:${date}`

export class ReaderSync {
  private readonly reader: Reader
  private readonly queue: SyncQueue
  private readonly onClients: () => void
  private full = true
  private dirty = new Set<string>()
  private released = new Set<string>()
  private today = ''

  /** `onClients`: the firm's clients changed, and with them what it gets. */
  constructor(reader: Reader, queue: SyncQueue, onClients = () => {}) {
    this.reader = reader
    this.queue = queue
    this.onClients = onClients
  }

  changed(change?: Change): void {
    if (!change || change.kind === 'deletion' || change.kind === 'retention' || change.kind === 'correction') {
      this.full = true
    } else if (change.kind === 'hour') {
      const { start_wall_ms, hour_id } = change.payload
      if (typeof start_wall_ms === 'number') this.dirty.add(dateOf(start_wall_ms))
      else if (typeof hour_id === 'number') {
        const at = this.reader.db.prepare('SELECT start_wall_ms FROM hours WHERE id = ?').pluck().get(hour_id)
        if (typeof at === 'number') this.dirty.add(dateOf(at))
        else this.full = true
      }
    }
  }

  private examples(config: SyncConfig) {
    const rows = this.reader.db.prepare(`
      SELECT h.id, c.created_wall_ms AS at FROM hours h JOIN corrections c ON c.hour_id = h.id
      WHERE h.start_wall_ms >= ? AND (c.edit_id IS NULL OR c.field_edited = 1)
        AND c.id = (SELECT max(id) FROM corrections WHERE hour_id = h.id AND field = 'summary' AND undone_wall_ms IS NULL)
        AND (c.text LIKE 'Client: %' OR c.text LIKE 'Project: %')
    `).all(this.reader.cutoff() ?? 0) as { id: number; at: number }[]
    const examples: AttributionCorrection[] = []
    for (const row of rows) {
      // Read through the same deletion fences as Today. Raw titles stay in this member's reader.
      const hour = readHour(this.reader.db, row.id)
      if (!hour?.summary) continue
      const spans = this.reader.spans(hour.start_wall_ms, hour.end_wall_ms)
      const example = correctionExample(config, hour.summary, spans, Math.max(row.at, hour.end_wall_ms))
      if (example) examples.push(example)
    }
    return examples
  }

  /** The private stretches that touch a day. One kept while its session was going on lasts to that session's end, or midnight. */
  private kept(date: string): Kept[] {
    const [from, to] = [startOf(date), startOf(date, 1)]
    return this.queue.kept().filter((k) => k.startMs < to && k.until > from).map((k) => {
      const until = k.endMs > from ? Math.max(k.until, sessionEnd(this.reader, k.endMs)) : k.until
      if (until === k.until) return k
      this.queue.extend({ ...k, until })
      return { ...k, until }
    })
  }

  /** A computer day's blocks, excluding private stretches and any web work still waiting. */
  private blocks(date: string, config: SyncConfig, examples: Corrections, waiting: Stretch[] = [], options: { loud?: boolean; spans?: Span[] } = {}): DayBlock[] {
    const spans = options.spans ?? this.reader.spans(startOf(date), Math.min(this.reader.now(), startOf(date, 1)))
    const kept = this.kept(date)
    const visible = publicSpans(spans, kept)
    const open = waiting.length ? visible.flatMap((x) => (web(x) ? publicSpans([x], waiting) : [x])) : visible
    // What someone wrote about an hour can be about the part they kept private.
    const rules = config.appRules
    const muted = rules?.length ? spans.flatMap((s) => appCuts(rules, s.s, s.e, s.app_name, s.app_id)) : []
    const hidden = options.loud ? muted : [...kept, ...muted]
    const quiet = (h: { start_ms: number }) => hidden.some((k) => k.startMs < h.start_ms + HOUR_MS && k.until > h.start_ms)
    return daySnapshot(this.reader.day(date, { spans }), config, examples, open, quiet)
  }

  /** Web work waits until local midnight. Send now releases only the selected firm date. */
  private waiting(date: string, zone: string) {
    if (date < dateOf(this.reader.now())) return []
    const legacy = this.queue.released(date)
    const first = localDate(startOf(date), zone)
    const last = localDate(startOf(date, 1) - 1, zone)
    return datesBetween(first, last).map((day) => ({
      startMs: Math.max(dayStart(day, zone), legacy, this.queue.released(releaseKey(day, zone))),
      until: dayEnd(day, zone),
    })).filter((w) => w.startMs < w.until)
  }

  /** What stays here, and what waits, on each firm day of a week. */
  days(start: string): FirmDay[] | null {
    const config = this.queue.config()
    if (!config) return null
    const zone = config.timeZone
    const now = this.reader.now()
    const today = localDate(now, zone)
    const days = datesBetween(start, addDays(start, 6)).filter((date) => date <= today)
    if (!days.length) return []
    const here: DayBlock[] = []
    const matched: DayBlock[] = []
    const sent: DayBlock[] = []
    const from = dayStart(start, zone)
    const to = Math.min(now, dayStart(addDays(start, 7), zone))
    let read: AttributionCorrection[] | undefined
    const examples = () => (read ??= this.examples(config))
    for (const date of datesBetween(dateOf(from), dateOf(to - 1))) {
      const all = this.blocks(date, config, examples)
      const waiting = this.waiting(date, zone)
      here.push(...all.filter((b) => !b.clientId))
      if (waiting.length) {
        matched.push(...all.filter((b) => b.clientId))
        sent.push(...this.blocks(date, config, examples, waiting).filter((b) => b.clientId))
      }
    }
    return days.map((date) => {
      const a = dayStart(date, zone)
      const b = dayEnd(date, zone)
      const length = (blocks: Interval[]) => blocks.reduce((n, x) => n + Math.max(0, Math.min(b, x.endMs) - Math.max(a, x.startMs)), 0)
      const held = this.queue.held({ startMs: a, endMs: b })
      const theirs = length(here.flatMap((x) => inside(x, held)))
      return { date, here_ms: length(here) - theirs, waits_ms: length(matched) - length(sent) }
    })
  }

  /** What the firm gets of the time between two moments. */
  share(startMs: number, endMs: number): FirmShare | null {
    return this.shares([{ startMs, endMs }])?.[0] ?? null
  }

  /** The same for several stretches of one day, which is read once for all of them. */
  shares(spans: Interval[]): FirmShare[] | null {
    const config = this.queue.config()
    if (!config) return null
    if (!spans.length) return []
    const date = dateOf(spans[0]!.startMs)
    const day = { startMs: startOf(date), endMs: Math.min(this.reader.now(), startOf(date, 1)) }
    const recorded = this.reader.spans(day.startMs, day.endMs)
    const active = recorded.map(({ s, e }) => ({ startMs: s, endMs: e }))
    let read: AttributionCorrection[] | undefined
    const examples = () => (read ??= this.examples(config))
    const all = this.blocks(date, config, examples, [], { spans: recorded })
    const waiting = this.waiting(date, config.timeZone)
    const now = waiting.length ? this.blocks(date, config, examples, waiting, { spans: recorded }) : all
    const held = this.queue.held(day)
    const retained = all.flatMap(b => b.clientId ? [] : inside(b, held))
    const kept = this.kept(date)
    return spans.map((span) => {
      const { startMs, endMs } = span
      const matches = (b: DayBlock) => b.clientId && b.startMs < endMs && b.endMs > startMs
      const matched = all.filter(matches)
      // Time that matches no client here any more can still be with the firm, and be kept private.
      const other = inside(span, retained)
      if (!matched.length && !other.length) return { state: kept.some((k) => k.startMs < endMs && k.until > startMs) ? 'private' : 'here', clients: [], waits: false }
      const length = (blocks: Interval[]) => inside(span, blocks).reduce((sum, b) => sum + b.endMs - b.startMs, 0)
      const ms = length([...matched, ...other])
      const ids = other.length ? [] : matched.map(b => b.clientId)
      return {
        state: 'firm',
        clients: config.clients.filter((c) => ids.includes(c.id)).map((c) => c.name),
        waits: !other.length && !now.some(matches),
        ...(Math.round(ms / 60_000) < Math.round(length(active) / 60_000) && { partial_ms: ms }),
      }
    })
  }

  /** Keeps a stretch private, taking back what the firm already had of it, or lets the firm have it. */
  keep(startMs: number, endMs: number, on: boolean): void {
    this.queue.keep({ startMs, endMs }, on)
    for (let day = dateOf(startMs); day <= dateOf(endMs); day = dateOf(startOf(day, 1))) this.dirty.add(day)
  }

  release(date: string): void {
    const config = this.queue.config()
    if (!config) throw new Error('sync_config_unavailable')
    const now = this.reader.now()
    this.queue.release(releaseKey(date, config.timeZone), now)
    this.dirty.add(dateOf(now))
  }

  private *backfill(dates: Set<string>) {
    for (const day of this.queue.dates()) dates.add(day)
    for (const day of this.reader.activityDays()) {
      dates.delete(day)
      yield day
    }
    // A deleted or expired date may now exist only in the queue.
    yield* dates
  }

  async batch(request: SyncRequest, catchUp: () => void) {
    if (request.type === 'sync-reject') {
      this.queue.reject(request.blocks)
      return { type: 'sync-batch' as const, deviceId: this.queue.deviceId, blocks: [] }
    }
    const saved = this.queue.config()
    const config = (request.type === 'sync' && request.config) || saved
    if (!config) throw new Error('sync_config_unavailable')
    if (request.type === 'sync-ack') {
      for (const day of this.queue.ack(request.blocks, request.held)) this.released.add(day)
    } else {
      if (JSON.stringify(config) !== JSON.stringify(saved)) {
        this.queue.setConfig(config)
        this.onClients()
        this.full = true
      }
      const today = dateOf(this.reader.now())
      const yesterday = dateOf(startOf(today, -1))
      if (this.today !== today && this.today !== yesterday) this.full = true
      this.today = today
      this.dirty.add(today)
      this.dirty.add(yesterday)
      const cutoff = this.reader.cutoff()
      if (cutoff !== null) {
        const first = dateOf(cutoff)
        this.dirty.add(first)
        this.dirty.add(dateOf(startOf(first, -1)))
      }
    }

    catchUp()
    for (;;) {
      // Wait for all pieces of a split to arrive before rebuilding their parent.
      if (this.released.size && !this.queue.hasPending()) {
        for (const day of this.released) this.dirty.add(day)
        this.released.clear()
      }
      if (!this.full && !this.dirty.size) break
      // Derivation clears its mark with the last intervals. Keep the full scan pending for the next retry.
      if (this.full && this.reader.db.prepare(`SELECT 1 FROM meta WHERE key IN ('derive_from', 'derive_backfill_from') LIMIT 1`).get()) {
        throw new Error('sync_derivation_pending')
      }
      const dates = this.full ? this.backfill(this.dirty) : this.dirty
      this.dirty = new Set()
      this.full = false
      try {
        const examples = this.reader.read(() => this.examples(config))
        let count = 0
        for (const date of dates) {
          // Time matched to no client never leaves this computer.
          const blocks = this.reader.read(() => this.blocks(date, config, examples, this.waiting(date, config.timeZone)))
          this.queue.replaceDay(date, blocks.filter((b) => b.clientId), () => this.reader.read(() => ({
            here: this.blocks(date, config, examples),
            // What matches only by words that stay on this computer.
            hushed: this.kept(date).length ? this.blocks(date, config, examples, [], { loud: true }).filter((b) => b.clientId) : [],
          })))
          if (++count % 3 === 0) await setImmediate()
        }
      } catch (err) {
        this.full = true
        throw err
      }
      // An edit or deletion may have committed while a long backfill yielded to the screens.
      catchUp()
    }
    return { type: 'sync-batch' as const, deviceId: this.queue.deviceId, blocks: this.queue.pending(request.type === 'sync-ack' || request.config !== null) }
  }
}
