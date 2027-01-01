// Opened by the sync utility process in the verified member's folder.
import Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Decision } from './cleanReview.ts'
import type { DayBlock, HeldReceipt, SyncBlock, SyncConfig } from '../shared/desktopSync.ts'

export type Interval = Pick<DayBlock, 'startMs' | 'endMs'>
/** `until`: where the session kept private ended, when it went on after they kept it. */
export type Kept = Interval & { until: number }
type Identity = Pick<DayBlock, 'id' | 'startMs' | 'endMs' | 'kind' | 'clientId' | 'projectId'> & { sentEndMs: number | null }
/** A day as it is now: every stretch still here and not kept private, matched or not, and those matched only by words that stay here. */
export type DayNow = { here: readonly Interval[]; hushed: readonly Interval[] }

const wholeSite = (key: string) => key.slice(0, key.indexOf('\u0000') + 1)

/** The spans outside the stretches the person kept private. */
export function publicSpans<T extends { s: number; e: number }>(spans: readonly T[], kept: readonly Pick<Kept, 'startMs' | 'until'>[]): T[] {
  if (!kept.length) return [...spans]
  const cuts: { startMs: number; until: number }[] = []
  for (const cut of [...kept].sort((a, b) => a.startMs - b.startMs)) {
    if (cut.until <= cut.startMs) continue
    const last = cuts.at(-1)
    if (last && cut.startMs <= last.until) last.until = Math.max(last.until, cut.until)
    else cuts.push({ startMs: cut.startMs, until: cut.until })
  }
  const left: T[] = []
  for (const x of spans) {
    let s = x.s
    let lo = 0
    let hi = cuts.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (cuts[mid]!.until <= s) lo = mid + 1
      else hi = mid
    }
    for (let i = lo; i < cuts.length && cuts[i]!.startMs < x.e; i++) {
      const cut = cuts[i]!
      if (s < cut.startMs) left.push({ ...x, s, e: cut.startMs })
      s = cut.until
    }
    if (s < x.e) left.push(s === x.s ? x : { ...x, s })
  }
  return left
}

const HOUR_MS = 3_600_000
const overlaps = (a: Interval, b: Interval) => a.startMs < b.endMs && a.endMs > b.startMs

/** The parts of a stretch outside all of the cuts. */
const outside = ({ startMs, endMs }: Interval, cuts: readonly Interval[]): Interval[] =>
  cuts.reduce<Interval[]>((left, cut) => left.flatMap((x) => (overlaps(x, cut)
    ? [{ startMs: x.startMs, endMs: cut.startMs }, { startMs: cut.endMs, endMs: x.endMs }].filter((p) => p.endMs > p.startMs)
    : [x])), [{ startMs, endMs }])

/** The parts of a stretch inside any of the others, touching parts joined. */
export function inside(span: Interval, others: readonly Interval[]): Interval[] {
  const parts: Interval[] = []
  for (const x of others.filter((o) => overlaps(o, span)).sort((a, b) => a.startMs - b.startMs)) {
    const startMs = Math.max(span.startMs, x.startMs)
    const endMs = Math.min(span.endMs, x.endMs)
    const last = parts.at(-1)
    if (last && startMs <= last.endMs) last.endMs = Math.max(last.endMs, endMs)
    else parts.push({ startMs, endMs })
  }
  return parts
}

// A piece split off a block is named for it, so the server can find what it came from.
const root = (id: string) => id.split('+')[0]!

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
        sentEndMs INTEGER, clientId TEXT, projectId TEXT
      );
      CREATE TABLE IF NOT EXISTS legacy (id TEXT PRIMARY KEY, boundary INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, startMs INTEGER NOT NULL, endMs INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reviewed (startMs INTEGER PRIMARY KEY, endMs INTEGER, key TEXT, projectId TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS kept (startMs INTEGER PRIMARY KEY, endMs INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS released (day TEXT PRIMARY KEY, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS kept_items (day TEXT NOT NULL, item BLOB NOT NULL, PRIMARY KEY (day, item)) WITHOUT ROWID;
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
      // An earlier version dropped blocks the firm may still have, where two merged. Each is asked about once more.
      db.transaction(() => {
        if ((db.pragma('table_info(blocks)') as { name: string }[]).some((c) => c.name === 'clientId')) return
        db.exec("ALTER TABLE blocks ADD COLUMN clientId TEXT; ALTER TABLE blocks ADD COLUMN projectId TEXT; UPDATE blocks SET digest = x'00' WHERE digest IS NULL; INSERT OR IGNORE INTO legacy SELECT id, sentEndMs FROM blocks WHERE sentEndMs IS NOT NULL")
      })()
      db.transaction(() => {
        if ((db.pragma('table_info(blocks)') as { name: string }[]).some((c) => c.name === 'sentStartMs')) return
        db.exec(`ALTER TABLE blocks ADD COLUMN sentStartMs INTEGER;
          ALTER TABLE blocks ADD COLUMN sentClientId TEXT;
          ALTER TABLE blocks ADD COLUMN sentProjectId TEXT;
          UPDATE blocks SET sentStartMs = startMs, sentClientId = clientId, sentProjectId = projectId WHERE sentEndMs IS NOT NULL`)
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

  decisions(): Decision[] {
    return this.db.prepare<[], Decision>('SELECT * FROM reviewed').all()
  }

  decide(d: Decision): void {
    this.db.prepare<Decision>('INSERT OR REPLACE INTO reviewed VALUES (@startMs, @endMs, @key, @projectId, @at)').run(d)
  }

  forgetDecision(startMs: number, keepPrivate = false): void {
    this.db.transaction(() => {
      // Zero keeps just the reviewed interval private without extending into the next task.
      if (keepPrivate) this.db.prepare('INSERT INTO kept SELECT startMs, 0, endMs FROM reviewed WHERE startMs = ?').run(startMs)
      this.db.prepare('DELETE FROM reviewed WHERE startMs = ?').run(startMs)
    })()
  }

  /** The stretches the person kept private. */
  kept(): Kept[] {
    return this.db.prepare<[], Kept>('SELECT startMs, endMs, until FROM kept ORDER BY startMs').all()
  }

  /** Keeps a stretch private, or lets the firm have it again. `rest`: what its session goes on to stays private. */
  keep({ startMs, endMs }: Interval, on: boolean, rest = false): void {
    this.db.transaction(() => {
      const overlaps = this.db.prepare<[number, number], Kept>('SELECT startMs, endMs, until FROM kept WHERE startMs < ? AND until > ?').all(endMs, startMs)
      this.db.prepare('DELETE FROM kept WHERE startMs < ? AND until > ?').run(endMs, startMs)
      const add = this.db.prepare<Kept>('INSERT INTO kept (startMs, endMs, until) VALUES (@startMs, @endMs, @until) ON CONFLICT (startMs) DO UPDATE SET endMs = max(endMs, excluded.endMs), until = max(until, excluded.until)')
      if (on) add.run({ startMs: Math.min(startMs, ...overlaps.map((x) => x.startMs)), endMs: Math.max(endMs, ...overlaps.map((x) => x.endMs)), until: Math.max(endMs, ...overlaps.map((x) => x.until)) })
      else for (const x of overlaps) {
        // What comes before one thing in a session no longer goes on with it: 0 says so.
        if (x.startMs < startMs) add.run({ startMs: x.startMs, endMs: rest ? 0 : Math.min(x.endMs, startMs), until: startMs })
        if (x.endMs > endMs || (!x.endMs && x.until > endMs)) add.run({ ...x, startMs: endMs })
        else if (rest && x.endMs) add.run({ startMs: endMs, endMs, until: Math.max(x.until, endMs) })
      }
    })()
  }

  // A title is never written down here, not even one kept private.
  private named = (key: string) => createHash('sha256').update(this.deviceId).update('\0').update(key).digest()

  /** A page given back out of a site kept whole, found by its site. */
  private exception = (key: string) => Buffer.concat([this.named(wholeSite(key)), this.named(key)])

  /** Whether the person kept a thing private that day, for as often as it comes back. Null when they kept none. */
  keptItems(day: string): ((key: string) => boolean) | null {
    const rows = this.db.prepare<[string], Buffer>('SELECT item FROM kept_items WHERE day = ?').pluck().all(day) as Buffer[]
    if (!rows.length) return null
    const items = new Set(rows.map((x) => x.toString('hex')))
    const has = (key: string) => items.has(this.named(key).toString('hex'))
    return (key) => (has(key) || has(wholeSite(key))) && !items.has(this.exception(key).toString('hex'))
  }

  /** A key with no page after its site is the whole site, and a page given back out of one is remembered as an exception. */
  keepItems(day: string, keys: readonly string[], on: boolean): void {
    const add = this.db.prepare('INSERT OR IGNORE INTO kept_items (day, item) VALUES (?, ?)')
    const drop = this.db.prepare('DELETE FROM kept_items WHERE day = ? AND item = ?')
    const has = this.db.prepare('SELECT 1 FROM kept_items WHERE day = ? AND item = ?')
    const clear = this.db.prepare('DELETE FROM kept_items WHERE day = ? AND length(item) = 64 AND substr(item, 1, 32) = ?')
    this.db.transaction(() => {
      for (const key of keys) (on ? add : drop).run(day, this.named(key))
      for (const key of keys) {
        if (key === wholeSite(key)) clear.run(day, this.named(key))
        else (!on && has.get(day, this.named(wholeSite(key))) ? add : drop).run(day, this.exception(key))
      }
    })()
  }

  /** Remembers how far a private stretch has gone on. */
  extend({ startMs, until }: Kept): void {
    this.db.prepare('UPDATE kept SET until = ? WHERE startMs = ? AND until < ?').run(until, startMs, until)
  }

  /** Up to when the person sent a day's work before the day was over. */
  released(day: string): number {
    return (this.db.prepare('SELECT until FROM released WHERE day = ?').pluck().get(day) as number | undefined) ?? 0
  }

  release(day: string, until: number): void {
    this.db.prepare('INSERT INTO released (day, until) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET until = excluded.until').run(day, until)
  }

  dates(): string[] {
    return this.db.prepare('SELECT DISTINCT day FROM blocks WHERE digest IS NOT NULL ORDER BY day').pluck().all() as string[]
  }

  /**
   * `blocks`: what of the day is matched to a client now. A block the firm may have that no longer is one of them is taken
   * back only if it isn't here any more or was kept private. Otherwise it goes up as still here, naming no client, and the
   * server keeps it if it had one: a client lost or renamed, or two that now fit, takes nothing back.
   */
  replaceDay(date: string, blocks: readonly DayBlock[], now: () => DayNow = () => ({ here: [], hushed: [] })): void {
    const active = this.db.prepare<[string], Identity>(`SELECT id, coalesce(sentStartMs, startMs) AS startMs, endMs, kind, sentEndMs, sentClientId AS clientId, sentProjectId AS projectId
      FROM blocks WHERE day = ? AND (digest IS NOT NULL OR pending IS NOT NULL)`)
    const save = this.db.prepare(`
      INSERT INTO blocks (id, day, startMs, endMs, kind, digest, pending, clientId, projectId, sentEndMs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        day = excluded.day, startMs = excluded.startMs, endMs = excluded.endMs, kind = excluded.kind,
        digest = excluded.digest,
        pending = CASE WHEN blocks.digest IS excluded.digest THEN blocks.pending ELSE excluded.pending END,
        revision = revision + (blocks.digest IS NOT excluded.digest),
        clientId = CASE WHEN excluded.clientId IS NULL THEN blocks.clientId ELSE excluded.clientId END,
        projectId = CASE WHEN excluded.clientId IS NULL THEN blocks.projectId ELSE excluded.projectId END
      WHERE blocks.digest IS NOT excluded.digest OR blocks.day <> excluded.day OR (excluded.clientId IS NOT NULL AND (blocks.clientId IS NOT excluded.clientId OR blocks.projectId IS NOT excluded.projectId))
    `)
    const drop = this.db.prepare('DELETE FROM blocks WHERE id = ?')
    const config = this.config()
    const clients = new Set(config?.clients.map((c) => c.id))
    const projects = new Set(config?.projects.map((p) => p.id))
    const lost = (row: Identity) => !!config && !!row.clientId && (!clients.has(row.clientId) || (!!row.projectId && !projects.has(row.projectId)))
    this.db.transaction(() => {
      // Rebuild tentative pieces from their parent until the first handoff, even after a restart.
      this.db.prepare("DELETE FROM blocks WHERE day = ? AND sentEndMs IS NULL AND instr(id, '+') > 0").run(date)
      const sent = active.all(date)
      const boundaries = new Map(this.db.prepare<[string], {id: string; boundary: number}>(
        'SELECT id, boundary FROM legacy JOIN blocks USING (id) WHERE day = ?',
      ).all(date).map((r) => [r.id, r.boundary]))
      let read: DayNow | undefined
      const day = () => (read ??= now())
      // What the firm has for a client this person has lost stays where it is, unless they move it themselves.
      const frozen = sent.flatMap((row) => (row.sentEndMs !== null && lost(row) ? inside({ startMs: row.startMs, endMs: row.sentEndMs }, day().here) : []))
      const next = blocks.flatMap((block) => (block.attribution === 'corrected' || !frozen.length ? [block] : outside(block, frozen).map((part) =>
        ({ ...block, ...part, id: part.startMs === block.startMs ? block.id : String(part.startMs) }))))
        .flatMap((block) => {
          // A legacy ID may still belong to an archived client. Its old extent must not swallow new time.
          const parts: DayBlock[] = []
          let tail = block
          for (;;) {
            const end = boundaries.get(tail.id)
            if (!end || end <= tail.startMs || end >= tail.endMs) break
            parts.push({ ...tail, endMs: end })
            tail = { ...tail, startMs: end, id: String(end) }
          }
          return [...parts, tail]
        })
      const taken = new Set(next.map((block) => block.id))
      // Project explicitly so incidental local fields can never enter the outbox.
      for (const { id, startMs, endMs, kind, label, summary, app, clientId, projectId, confidence, attribution, groupStartMs } of next) {
        const payload = JSON.stringify({ id, startMs, endMs, kind, label, summary, app, clientId, projectId, confidence, attribution, groupStartMs, deleted: false })
        save.run(id, date, startMs, endMs, kind, createHash('sha256').update(payload).digest(), payload, clientId, projectId, null)
      }
      const privately = this.kept()
      // The firm keeps the words of a block that stays only where nothing in its hour is private.
      const quiet = (startMs: number) => {
        const hour = new Date(startMs).setMinutes(0, 0, 0)
        return privately.some((k) => k.startMs < hour + HOUR_MS && k.until > hour)
      }
      for (const { sentEndMs, ...row } of sent) {
        const replaced = taken.has(row.id)
        // What was never handed over just goes: taking it back would tell the firm when it was.
        if (sentEndMs === null) {
          if (!replaced) drop.run(row.id)
          continue
        }
        const span = { startMs: row.startMs, endMs: sentEndMs }
        let rest = outside(span, next)
        if (rest.length) rest = rest.flatMap((part) => inside(part, day().here))
        if (rest.length && !lost({ ...row, sentEndMs })) rest = rest.flatMap((part) => outside(part, day().hushed))
        // An earlier version's row names no client here, so what other blocks now cover is still asked about: the server
        // keeps that only if its client or project is lost. Confidence 0 says so.
        const covered = row.clientId ? [] : inside(span, next.filter((block) => block.id !== row.id && block.attribution !== 'corrected'))
        const pieces = [...rest.map((part) => ({ part, confidence: null })), ...covered.map((part) => ({ part, confidence: 0 }))]
        if (!pieces.length) {
          if (replaced) continue
          const tombstone = { id: row.id, startMs: row.startMs, endMs: sentEndMs, kind: row.kind, label: null, summary: null, app: null, clientId: null, projectId: null, confidence: null, attribution: null, deleted: true }
          save.run(row.id, date, row.startMs, sentEndMs, row.kind, null, JSON.stringify(tombstone), null, null, null)
          continue
        }
        pieces.forEach(({ part, confidence }, i) => {
          const own = i === 0 && !replaced
          const id = own ? row.id : `${row.id}+${part.startMs}`
          const payload = JSON.stringify({ id, ...part, kind: row.kind, label: null, summary: quiet(part.startMs) ? '' : null, app: null, clientId: null, projectId: null, confidence, attribution: null, deleted: false })
          // Until sent, a new piece exists at the firm only under its parent.
          save.run(id, date, part.startMs, part.endMs, row.kind, createHash('sha256').update(payload).digest(), payload,
            own ? null : row.clientId, own ? null : row.projectId, null)
        })
      }
    })()
  }

  /** What of a stretch has been handed over and not taken back, which the firm may have. */
  held(span: Interval): Interval[] {
    return inside(span, this.db.prepare<[number, number], Interval>(
      `SELECT startMs, endMs FROM (
        SELECT sentStartMs AS startMs, sentEndMs AS endMs FROM blocks WHERE digest IS NOT NULL AND sentClientId IS NOT NULL
        UNION ALL SELECT r.startMs, r.endMs FROM receipts r JOIN blocks b USING (id) WHERE b.digest IS NOT NULL AND b.sentClientId IS NULL
      ) WHERE startMs < ? AND endMs > ?`,
    ).all(span.endMs, span.startMs))
  }

  /** The next blocks to upload. `sending` false only looks: while offline, nothing is handed over. */
  pending(sending = true): SyncBlock[] {
    const rows = this.db.prepare<[], { id: string; sentEndMs: number | null }>(
      'SELECT id, sentEndMs FROM blocks WHERE pending IS NOT NULL ORDER BY startMs, id LIMIT 101',
    ).all()
    let batch = rows.slice(0, 100)
    if (rows.length > 100 && this.db.prepare("SELECT 1 FROM blocks WHERE pending IS NOT NULL AND instr(id, '+') LIMIT 1").get()) {
      // Keep siblings together. For oversized families, send descendants before shortening their source.
      const pending = this.db.prepare<[], typeof rows[number]>(
        'SELECT id, sentEndMs FROM blocks WHERE pending IS NOT NULL ORDER BY startMs, id',
      ).all()
      const later = new Set(pending.slice(100).map((r) => root(r.id)))
      batch = batch.filter((r) => !later.has(root(r.id)))
      if (!batch.length) batch = pending.filter((r) => root(r.id) === root(rows[0]!.id))
        .sort((a, b) => b.id.length - a.id.length).slice(0, 100)
    }
    const read = this.db.prepare<[string], { pending: string; revision: number }>('SELECT pending, revision FROM blocks WHERE id = ?')
    const blocks: SyncBlock[] = batch.map(({ id }) => {
      const { pending, revision } = read.get(id)!
      return { ...JSON.parse(pending), revision }
    })
    if (sending) {
      const prior = this.db.prepare<[string], Pick<Identity, 'startMs' | 'sentEndMs' | 'clientId' | 'projectId'>>(
        'SELECT coalesce(sentStartMs, startMs) AS startMs, sentEndMs, sentClientId AS clientId, sentProjectId AS projectId FROM blocks WHERE id = ?',
      )
      this.beforeUpload.clear()
      const sent = this.db.prepare('UPDATE blocks SET sentStartMs = startMs, sentEndMs = endMs, sentClientId = clientId, sentProjectId = projectId WHERE id = ?')
      this.db.transaction(() => {
        for (const { id } of blocks) {
          this.beforeUpload.set(id, prior.get(id)!)
          sent.run(id)
        }
      })()
    }
    return blocks
  }

  private beforeUpload = new Map<string, Pick<Identity, 'startMs' | 'sentEndMs' | 'clientId' | 'projectId'>>()

  /** Only a definite refusal rolls back a handoff. A lost reply may mean the firm has it. */
  reject(blocks: readonly SyncBlock[]): void {
    const restore = this.db.prepare('UPDATE blocks SET sentStartMs = ?, sentEndMs = ?, sentClientId = ?, sentProjectId = ?, clientId = ?, projectId = ? WHERE id = ? AND revision = ?')
    this.db.transaction(() => {
      for (const { id, revision } of blocks) {
        const old = this.beforeUpload.get(id)
        if (old) restore.run(old.sentEndMs === null ? null : old.startMs, old.sentEndMs, old.clientId, old.projectId, old.clientId, old.projectId, id, revision)
      }
    })()
    this.beforeUpload.clear()
  }

  ack(blocks: readonly SyncBlock[], held?: readonly HeldReceipt[]): Set<string> {
    const changed = new Set<string>()
    // Drop acknowledged content. Keep its digest and revision for later corrections or deletions.
    const clear = this.db.prepare<[string, number], { day: string; sentClientId: string | null }>(
      'UPDATE blocks SET pending = NULL WHERE id = ? AND revision = ? AND pending IS NOT NULL RETURNING day, sentClientId',
    )
    const forget = this.db.prepare('DELETE FROM receipts WHERE id = ?')
    const release = this.db.prepare(`UPDATE blocks SET digest = NULL, sentClientId = NULL, sentProjectId = NULL,
      clientId = NULL, projectId = NULL WHERE id = ?`)
    const limit = this.db.prepare('UPDATE blocks SET sentStartMs = ?, sentEndMs = ? WHERE id = ?')
    const remember = this.db.prepare('INSERT INTO receipts VALUES (?, ?, ?)')
    this.db.transaction(() => {
      for (const { id, revision, startMs, endMs, deleted, clientId, label, kind } of blocks) {
        const row = clear.get(id, revision)
        if (!row) continue
        forget.run(id)
        // Older servers omit receipts. Only an explicit answer can release time after a lost reply.
        if (!held || deleted || clientId || label !== null || kind !== 'work') continue
        const part = held.find((x) => x.id === id)
        if (!part) {
          release.run(id)
          if (row.sentClientId) changed.add(row.day)
        } else if (part.startMs >= startMs && part.endMs <= endMs && part.endMs > part.startMs) {
          if (row.sentClientId && (part.startMs !== startMs || part.endMs !== endMs)) changed.add(row.day)
          limit.run(part.startMs, part.endMs, id)
          remember.run(id, part.startMs, part.endMs)
        }
      }
    })()
    return changed
  }

  hasPending(): boolean {
    return !!this.db.prepare('SELECT 1 FROM blocks WHERE pending IS NOT NULL LIMIT 1').get()
  }

  close(): void {
    this.db.close()
  }
}
