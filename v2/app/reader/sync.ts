import { setImmediate } from 'node:timers/promises'
import { readHour } from '../../storage/hours.ts'
import type { Change } from '../../storage/changes.ts'
import { correctionExample, daySnapshot, type AttributionCorrection } from '../main/attributeWork.ts'
import type { SyncQueue } from '../main/syncQueue.ts'
import type { SyncBlock, SyncConfig } from '../shared/desktopSync.ts'
import { dateOf, startOf, type Reader } from './queries.ts'

export type SyncRequest = { type: 'sync'; config: SyncConfig | null } | { type: 'sync-ack'; blocks: SyncBlock[] }

export class ReaderSync {
  private readonly reader: Reader
  private readonly queue: SyncQueue
  private full = true
  private dirty = new Set<string>()
  private today = ''

  constructor(reader: Reader, queue: SyncQueue) {
    this.reader = reader
    this.queue = queue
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
      const spans = this.reader.recorded(hour.start_wall_ms, hour.end_wall_ms)
      const example = correctionExample(config, hour.summary, spans, Math.max(row.at, hour.end_wall_ms))
      if (example) examples.push(example)
    }
    return examples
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
    const saved = this.queue.config()
    const config = (request.type === 'sync' && request.config) || saved
    if (!config) throw new Error('sync_config_unavailable')
    if (request.type === 'sync-ack') this.queue.ack(request.blocks)
    else {
      if (JSON.stringify(config) !== JSON.stringify(saved)) {
        this.queue.setConfig(config)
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
    while (this.full || this.dirty.size) {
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
          const blocks = this.reader.read(() => {
            const spans = this.reader.recorded(startOf(date), Math.min(this.reader.now(), startOf(date, 1)))
            return daySnapshot(this.reader.day(date, { spans }), config, examples, spans)
          })
          this.queue.replaceDay(date, blocks)
          if (++count % 3 === 0) await setImmediate()
        }
      } catch (err) {
        this.full = true
        throw err
      }
      // An edit or deletion may have committed while a long backfill yielded to the screens.
      catchUp()
    }
    return { type: 'sync-batch' as const, deviceId: this.queue.deviceId, blocks: this.queue.pending() }
  }
}
