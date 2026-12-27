// Opened by the sync utility process in the verified member's folder.
import Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DayBlock, SyncBlock, SyncConfig } from '../shared/desktopSync.ts'

export type Interval = Pick<DayBlock, 'startMs' | 'endMs'>
type Identity = Pick<DayBlock, 'id' | 'startMs' | 'endMs' | 'kind'>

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
        revision INTEGER NOT NULL DEFAULT 1, digest BLOB, pending TEXT
      );
      CREATE TABLE IF NOT EXISTS kept (startMs INTEGER NOT NULL, endMs INTEGER NOT NULL, PRIMARY KEY (startMs, endMs));
      CREATE TABLE IF NOT EXISTS released (day TEXT PRIMARY KEY);
      CREATE INDEX IF NOT EXISTS active_day ON blocks(day) WHERE digest IS NOT NULL;
      CREATE INDEX IF NOT EXISTS pending_order ON blocks(startMs, id) WHERE pending IS NOT NULL;
    `)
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
  kept(): Interval[] {
    return this.db.prepare<[], Interval>('SELECT startMs, endMs FROM kept ORDER BY startMs').all()
  }

  /** Keeps a stretch private, or lets the firm have it again. */
  keep({ startMs, endMs }: Interval, on: boolean): void {
    this.db.transaction(() => {
      const overlaps = this.db.prepare<[number, number], Interval>('SELECT startMs, endMs FROM kept WHERE startMs < ? AND endMs > ?').all(endMs, startMs)
      this.db.prepare('DELETE FROM kept WHERE startMs < ? AND endMs > ?').run(endMs, startMs)
      const add = this.db.prepare('INSERT OR IGNORE INTO kept (startMs, endMs) VALUES (?, ?)')
      if (on) add.run(Math.min(startMs, ...overlaps.map((x) => x.startMs)), Math.max(endMs, ...overlaps.map((x) => x.endMs)))
      else for (const x of overlaps) {
        if (x.startMs < startMs) add.run(x.startMs, startMs)
        if (x.endMs > endMs) add.run(endMs, x.endMs)
      }
    })()
  }

  /** Whether the person sent a day's web work before the day was over. */
  released(day: string): boolean {
    return this.db.prepare('SELECT 1 FROM released WHERE day = ?').get(day) !== undefined
  }

  release(day: string): void {
    this.db.prepare('INSERT OR IGNORE INTO released (day) VALUES (?)').run(day)
  }

  dates(): string[] {
    return this.db.prepare('SELECT DISTINCT day FROM blocks WHERE digest IS NOT NULL ORDER BY day').pluck().all() as string[]
  }

  replaceDay(date: string, blocks: readonly DayBlock[]): void {
    const active = this.db.prepare<[string], Identity>('SELECT id, startMs, endMs, kind FROM blocks WHERE day = ? AND digest IS NOT NULL')
    const save = this.db.prepare(`
      INSERT INTO blocks (id, day, startMs, endMs, kind, digest, pending) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        day = excluded.day, startMs = excluded.startMs, endMs = excluded.endMs, kind = excluded.kind,
        digest = excluded.digest,
        pending = CASE WHEN blocks.digest IS excluded.digest THEN blocks.pending ELSE excluded.pending END,
        revision = revision + (blocks.digest IS NOT excluded.digest)
      WHERE blocks.digest IS NOT excluded.digest OR blocks.day <> excluded.day
    `)
    this.db.transaction(() => {
      const missing = new Map(active.all(date).map((row) => [row.id, row] as const))
      // Project explicitly so incidental local fields can never enter the outbox.
      for (const { id, startMs, endMs, kind, label, summary, app, clientId, projectId, confidence, attribution } of blocks) {
        missing.delete(id)
        const payload = JSON.stringify({ id, startMs, endMs, kind, label, summary, app, clientId, projectId, confidence, attribution, deleted: false })
        save.run(id, date, startMs, endMs, kind, createHash('sha256').update(payload).digest(), payload)
      }
      for (const row of missing.values()) {
        const tombstone = { ...row, label: null, summary: null, app: null, clientId: null, projectId: null, confidence: null, attribution: null, deleted: true }
        save.run(row.id, date, row.startMs, row.endMs, row.kind, null, JSON.stringify(tombstone))
      }
    })()
  }

  pending(): SyncBlock[] {
    return this.db.prepare<[], { pending: string; revision: number }>(
      'SELECT pending, revision FROM blocks WHERE pending IS NOT NULL ORDER BY startMs, id LIMIT 100',
    ).all().map(({ pending, revision }) => ({ ...JSON.parse(pending), revision }))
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
