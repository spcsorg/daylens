// Opened by the sync utility process in the verified member's folder.
import Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DayBlock, SyncBlock, SyncConfig } from '../shared/desktopSync.ts'

export type Interval = Pick<DayBlock, 'startMs' | 'endMs'>
/** `until`: where the session kept private ended, when it went on after they kept it. */
export type Kept = Interval & { until: number }
type Identity = Pick<DayBlock, 'id' | 'startMs' | 'endMs' | 'kind'> & { sentEndMs: number | null }

export class SyncQueue {
  private readonly db: Database.Database
  readonly deviceId: string

  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const db = new Database(file)
    this.db = db
    db.exec(`
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS device (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), id TEXT NOT NULL, config TEXT);
      CREATE TABLE IF NOT EXISTS blocks (
        id TEXT PRIMARY KEY, day TEXT NOT NULL, startMs INTEGER NOT NULL, endMs INTEGER NOT NULL, kind TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1, digest BLOB, pending TEXT,
        sentEndMs INTEGER
      );
      CREATE TABLE IF NOT EXISTS kept (startMs INTEGER PRIMARY KEY, endMs INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS released (day TEXT PRIMARY KEY, until INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS active_day ON blocks(day) WHERE digest IS NOT NULL;
      CREATE INDEX IF NOT EXISTS pending_order ON blocks(startMs, id) WHERE pending IS NOT NULL;
    `)
    // `sentEndMs`: the end the firm may have, null for a block never handed over. An earlier version's may all have gone.
    // Both or neither: a column added and left empty would read as nothing sent.
    try {
      db.transaction(() => {
        if ((db.pragma('table_info(blocks)') as { name: string }[]).some((c) => c.name === 'sentEndMs')) return
        db.exec('ALTER TABLE blocks ADD COLUMN sentEndMs INTEGER; UPDATE blocks SET sentEndMs = endMs')
      })()
    } catch (err) {
      db.close()
      throw err
    }
    db.prepare('INSERT OR IGNORE INTO device (singleton, id) VALUES (1, ?)').run(randomUUID())
    this.deviceId = db.prepare('SELECT id FROM device').pluck().get() as string
  }

  config(): SyncConfig | null {
    const value = this.db.prepare('SELECT config FROM device').pluck().get() as string | null
    return value === null ? null : JSON.parse(value)
  }

  setConfig(config: SyncConfig): void {
    this.db.prepare('UPDATE device SET config = @body WHERE config IS NOT @body').run({ body: JSON.stringify(config) })
  }

  /** The stretches the person kept private. */
  kept(): Kept[] {
    return this.db.prepare<[], Kept>('SELECT startMs, endMs, until FROM kept ORDER BY startMs').all()
  }

  /** Keeps a stretch private, or lets the firm have it again. */
  keep({ startMs, endMs }: Interval, on: boolean): void {
    this.db.transaction(() => {
      const overlaps = this.db.prepare<[number, number], Kept>('SELECT startMs, endMs, until FROM kept WHERE startMs < ? AND until > ?').all(endMs, startMs)
      this.db.prepare('DELETE FROM kept WHERE startMs < ? AND until > ?').run(endMs, startMs)
      const add = this.db.prepare<Kept>('INSERT INTO kept (startMs, endMs, until) VALUES (@startMs, @endMs, @until)')
      if (on) add.run({ startMs: Math.min(startMs, ...overlaps.map((x) => x.startMs)), endMs: Math.max(endMs, ...overlaps.map((x) => x.endMs)), until: Math.max(endMs, ...overlaps.map((x) => x.until)) })
      else for (const x of overlaps) {
        if (x.startMs < startMs) add.run({ startMs: x.startMs, endMs: Math.min(x.endMs, startMs), until: startMs })
        if (x.endMs > endMs) add.run({ ...x, startMs: endMs })
      }
    })()
  }

  /** Remembers how far a private stretch has gone on. */
  extend({ startMs, until }: Kept): void {
    this.db.prepare('UPDATE kept SET until = ? WHERE startMs = ? AND until < ?').run(until, startMs, until)
  }

  /** Up to when the person sent a day's web work before the day was over. */
  released(day: string): number {
    return (this.db.prepare('SELECT until FROM released WHERE day = ?').pluck().get(day) as number | undefined) ?? 0
  }

  release(day: string, until: number): void {
    this.db.prepare('INSERT INTO released (day, until) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET until = max(until, excluded.until)').run(day, until)
  }

  dates(): string[] {
    return this.db.prepare('SELECT DISTINCT day FROM blocks WHERE digest IS NOT NULL ORDER BY day').pluck().all() as string[]
  }

  replaceDay(date: string, blocks: readonly DayBlock[]): void {
    const active = this.db.prepare<[string], Identity>('SELECT id, startMs, endMs, kind, sentEndMs FROM blocks WHERE day = ? AND digest IS NOT NULL')
    const save = this.db.prepare(`
      INSERT INTO blocks (id, day, startMs, endMs, kind, digest, pending) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        day = excluded.day, startMs = excluded.startMs, endMs = excluded.endMs, kind = excluded.kind,
        digest = excluded.digest,
        pending = CASE WHEN blocks.digest IS excluded.digest THEN blocks.pending ELSE excluded.pending END,
        revision = revision + (blocks.digest IS NOT excluded.digest)
      WHERE blocks.digest IS NOT excluded.digest OR blocks.day <> excluded.day
    `)
    const drop = this.db.prepare('DELETE FROM blocks WHERE id = ?')
    this.db.transaction(() => {
      const missing = new Map(active.all(date).map((row) => [row.id, row] as const))
      // Project explicitly so incidental local fields can never enter the outbox.
      for (const { id, startMs, endMs, kind, label, summary, app, clientId, projectId, confidence, attribution } of blocks) {
        missing.delete(id)
        const payload = JSON.stringify({ id, startMs, endMs, kind, label, summary, app, clientId, projectId, confidence, attribution, deleted: false })
        save.run(id, date, startMs, endMs, kind, createHash('sha256').update(payload).digest(), payload)
      }
      for (const { sentEndMs, ...row } of missing.values()) {
        // What was never handed over just goes: taking it back would tell the firm when it was.
        if (sentEndMs === null) {
          drop.run(row.id)
          continue
        }
        const tombstone = { ...row, endMs: sentEndMs, label: null, summary: null, app: null, clientId: null, projectId: null, confidence: null, attribution: null, deleted: true }
        save.run(row.id, date, row.startMs, sentEndMs, row.kind, null, JSON.stringify(tombstone))
      }
    })()
  }

  /** The next blocks to upload. `sending` false only looks: while offline, nothing is handed over. */
  pending(sending = true): SyncBlock[] {
    const blocks: SyncBlock[] = this.db.prepare<[], { pending: string; revision: number }>(
      'SELECT pending, revision FROM blocks WHERE pending IS NOT NULL ORDER BY startMs, id LIMIT 100',
    ).all().map(({ pending, revision }) => ({ ...JSON.parse(pending), revision }))
    if (sending) {
      const sent = this.db.prepare('UPDATE blocks SET sentEndMs = ? WHERE id = ?')
      this.db.transaction(() => blocks.forEach((b) => sent.run(b.endMs, b.id)))()
    }
    return blocks
  }

  ack(blocks: readonly SyncBlock[]): void {
    // Drop acknowledged content. Keep its digest and revision for later corrections or deletions.
    const clear = this.db.prepare('UPDATE blocks SET pending = NULL WHERE id = ? AND revision = ?')
    this.db.transaction(() => {
      for (const { id, revision } of blocks) clear.run(id, revision)
    })()
  }

  close(): void {
    this.db.close()
  }
}
