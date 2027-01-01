import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { publicSpans, SyncQueue } from '../../app/main/syncQueue.ts'
import type { DayBlock, SyncConfig } from '../../app/shared/desktopSync.ts'

const day = '2031-05-09'
const startMs = Date.parse(day + 'T09:00:00Z')
const block: DayBlock = {
  id: 'a', startMs, endMs: startMs + 60_000, kind: 'work', label: 'Delivery routes', summary: 'Planned deliveries.',
  app: 'Planner', clientId: 'bakery', projectId: 'routes', confidence: 0.9, attribution: 'auto',
}
const config: SyncConfig = {
  clients: [{ id: 'bakery', name: 'Example Bakery', code: 'BAK', aliases: ['Bakery'], domains: ['bakery.example'], emailDomains: [] }],
  projects: [{ id: 'routes', clientId: 'bakery', name: 'Deliveries', code: 'DEL', keywords: ['deliveries'] }],
  timeZone: 'Africa/Kigali',
}

test('reopening the member queue preserves identity, config and retries without duplicating acknowledged work', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'daylens-sync-'))
  const file = join(dir, 'member', 'sync.db')
  let queue = new SyncQueue(file)
  const other = new SyncQueue(join(dir, 'other.db'))
  t.after(() => {
    queue.close()
    other.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const { deviceId } = queue
  assert.match(deviceId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  queue.setConfig(config)
  const source = { ...block, rawTitle: 'Local only', url: 'https://private.example' }
  queue.replaceDay(day, [source])
  const sent = queue.pending()
  assert.deepEqual(sent, [{ ...block, revision: 1, deleted: false }])
  queue.close()

  queue = new SyncQueue(file)
  assert.equal(queue.deviceId, deviceId)
  assert.deepEqual(queue.config(), config)
  queue.replaceDay(day, [block])
  assert.deepEqual(queue.pending(), sent)
  queue.ack(sent)
  queue.close()

  queue = new SyncQueue(file)
  queue.replaceDay(day, [block])
  assert.deepEqual(queue.pending(), [])
  assert.deepEqual(queue.dates(), [day])
  assert.notEqual(other.deviceId, deviceId)
  assert.equal(other.config(), null)
  assert.deepEqual(other.pending(), [])
})

test('a late acknowledgement cannot clear an edit, deletion or restoration', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.replaceDay(day, [block])
  const original = queue.pending()
  const edited = { ...block, summary: 'Changed route.', projectId: null }
  queue.replaceDay(day, [edited])
  queue.ack(original)
  const update = queue.pending()
  assert.deepEqual(update, [{ ...edited, revision: 2, deleted: false }])

  queue.replaceDay(day, [])
  queue.ack(update)
  queue.replaceDay(day, [])
  assert.deepEqual(queue.dates(), [])
  const deletion = queue.pending()
  assert.deepEqual(deletion, [{
    id: block.id, startMs, endMs: block.endMs, kind: 'work', revision: 3, deleted: true,
    app: null, summary: null, label: null, clientId: null, projectId: null, confidence: null, attribution: null,
  }])
  queue.ack(deletion)
  queue.replaceDay(day, [])
  assert.deepEqual(queue.pending(), [])
  queue.replaceDay(day, [block])
  queue.ack(deletion)
  assert.deepEqual(queue.pending(), [{ ...block, revision: 4, deleted: false }])
})

test('an unchanged block can move to another local date without a false deletion', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.replaceDay(day, [block])
  queue.ack(queue.pending())
  queue.replaceDay('2031-05-08', [block])
  queue.replaceDay(day, [])
  assert.deepEqual(queue.dates(), ['2031-05-08'])
  assert.deepEqual(queue.pending(), [])
})

test('snapshots affect only their own day and backfill drains in batches of 100', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  const rows = Array.from({ length: 101 }, (_, i) => ({
    ...block, id: String(i), startMs: startMs + i * 60_000, endMs: block.endMs + i * 60_000,
  }))
  queue.replaceDay(day, rows)
  const next = { ...block, id: 'next', startMs: startMs + 86_400_000, endMs: block.endMs + 86_400_000 }
  queue.replaceDay('2031-05-10', [next])
  assert.deepEqual(queue.dates(), [day, '2031-05-10'])
  queue.ack([])
  const first = queue.pending()
  assert.equal(first.length, 100)
  queue.ack(first)
  assert.deepEqual(queue.pending(), [rows[100], next].map((row) => ({ ...row, revision: 1, deleted: false })))
  queue.ack(queue.pending())
  queue.replaceDay(day, rows.slice(1))
  assert.deepEqual(queue.pending().map((row) => [row.id, row.deleted]), [['0', true]])
})

test('a change only to who attributed a block sends a new revision', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.replaceDay(day, [block])
  queue.ack(queue.pending())
  const corrected = { ...block, attribution: 'corrected' as const }
  queue.replaceDay(day, [corrected])
  assert.deepEqual(queue.pending(), [{ ...corrected, revision: 2, deleted: false }])
})

test('private stretches join when they meet, and letting the firm have part of one leaves the rest', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  const kept = () => queue.kept().map((k) => [k.startMs, k.endMs, k.until])
  queue.keep({ startMs: 10, endMs: 20 }, true)
  queue.keep({ startMs: 15, endMs: 40 }, true)
  queue.keep({ startMs: 60, endMs: 70 }, true)
  assert.deepEqual(kept(), [[10, 40, 40], [60, 70, 70]])
  queue.keep({ startMs: 20, endMs: 30 }, false)
  assert.deepEqual(kept(), [[10, 20, 20], [30, 40, 40], [60, 70, 70]])
  queue.extend({ startMs: 60, endMs: 70, until: 90 })
  assert.deepEqual(kept().at(-1), [60, 70, 90])
  queue.keep({ startMs: 60, endMs: 80 }, false)
  assert.deepEqual(kept(), [[10, 20, 20], [30, 40, 40]], 'nothing is left of a session given back')
})

test('a block never handed over leaves without a word, and taking one back names only the time the firm may have', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.replaceDay(day, [block])
  assert.equal(queue.pending(false).length, 1)
  queue.replaceDay(day, [])
  assert.deepEqual(queue.pending(), [])

  queue.replaceDay(day, [block])
  queue.pending()
  queue.replaceDay(day, [{ ...block, endMs: block.endMs + 600_000 }])
  queue.pending(false)
  queue.replaceDay(day, [])
  assert.deepEqual(queue.pending().map((b) => [b.deleted, b.endMs]), [[true, block.endMs]])
})

test('blocks from an earlier version’s queue are still taken back, even if its upgrade was cut short', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'daylens-sync-'))
  const file = join(dir, 'sync.db')
  const old = new Database(file)
  old.exec(`CREATE TABLE blocks (id TEXT PRIMARY KEY, day TEXT NOT NULL, startMs INTEGER NOT NULL, endMs INTEGER NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, digest BLOB, pending TEXT);
    INSERT INTO blocks VALUES ('a', '${day}', ${startMs}, ${block.endMs}, 'work', 2, x'00', NULL);
    CREATE TRIGGER full BEFORE UPDATE ON blocks BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  assert.throws(() => new SyncQueue(file), /disk full/)
  old.exec('DROP TRIGGER full')
  old.close()
  const queue = new SyncQueue(file)
  t.after(() => {
    queue.close()
    rmSync(dir, { recursive: true, force: true })
  })
  queue.replaceDay(day, [])
  assert.deepEqual(queue.pending().map((b) => [b.id, b.revision, b.deleted, b.endMs]), [['a', 3, true, block.endMs]])
})

const lostAt = Date.UTC(2031, 4, 7, 9)
const lostBlock = (id: string, from: number, to: number) => ({
  id, startMs: lostAt + from * 60_000, endMs: lostAt + to * 60_000, kind: 'work' as const, label: 'Ledger', summary: null,
  app: 'Excel', clientId: 'gone', projectId: null, confidence: null, attribution: 'auto' as const,
})

test('what the firm has of a lost client is split around what is no longer here, and its pieces go in one upload', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  const earlier = Array.from({ length: 99 }, (_, i) => ({ ...lostBlock('e' + i, -200 + i, -199 + i), clientId: 'mine' }))
  queue.setConfig({ clients: [{ id: 'mine', name: 'Mine', code: 'M', aliases: [], domains: [], emailDomains: [] }], projects: [], timeZone: 'Etc/UTC' })
  queue.replaceDay('2031-05-07', [...earlier, lostBlock('a', 0, 60)])
  queue.ack(queue.pending())
  queue.ack(queue.pending())
  const here = [{ startMs: lostAt, endMs: lostAt + 20 * 60_000 }, { startMs: lostAt + 30 * 60_000, endMs: lostAt + 60 * 60_000 }]
  queue.replaceDay('2031-05-07', earlier.map((b) => ({ ...b, label: 'Edited' })), () => ({ here, hushed: [] }))
  const first = queue.pending()
  assert.equal(first.length, 99)
  assert.ok(first.every((b) => b.label === 'Edited'))
  queue.ack(first)
  assert.deepEqual(queue.pending().map((b) => [b.id, (b.startMs - lostAt) / 60_000, (b.endMs - lostAt) / 60_000, b.deleted, b.clientId]), [
    ['a', 0, 20, false, null], ['a+' + (lostAt + 30 * 60_000), 30, 60, false, null],
  ])
})

test('a refused first upload cannot freeze an hour that never reached the firm', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.setConfig(config)
  queue.replaceDay(day, [block])
  queue.reject(queue.pending())
  queue.setConfig({ ...config, clients: [], projects: [] })
  queue.replaceDay(day, [], () => ({ here: [block], hushed: [] }))
  assert.deepEqual(queue.pending(), [])
  assert.deepEqual(queue.held(block), [])
  queue.setConfig(config)
  queue.replaceDay(day, [block])
  assert.equal(queue.pending()[0]?.clientId, block.clientId)
})

test('all fragments can consult their original even when more than 100 survive', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.setConfig(config)
  queue.replaceDay(day, [block])
  queue.ack(queue.pending())
  const here = Array.from({ length: 205 }, (_, i) => ({ startMs: startMs + i * 200, endMs: startMs + i * 200 + 100 }))
  queue.replaceDay(day, [], () => ({ here, hushed: [] }))
  for (const n of [100, 100, 5]) {
    const batch = queue.pending()
    assert.equal(batch.length, n)
    assert.equal(batch.some((x) => x.id === block.id), n === 5)
    assert.deepEqual(queue.pending(), batch)
    queue.ack(batch)
  }
  assert.deepEqual(queue.pending(), [])
})

test('a beta 3 block cannot outvote a correction under a new ID', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.replaceDay(day, [{ ...block, clientId: null, projectId: null }])
  queue.ack(queue.pending())
  queue.replaceDay(day, [{ ...block, id: 'edited', attribution: 'corrected' }])
  assert.equal(queue.pending().find((b) => b.id === block.id)?.deleted, true)
})

test('a beta 3 anonymous receipt shows only the time the firm actually kept, even after restart', (t) => {
  const dir = mkdtempSync(tmpdir() + '/daylens-receipt-')
  const file = join(dir, 'queue.db')
  let queue = new SyncQueue(file)
  t.after(() => { queue.close(); rmSync(dir, { recursive: true, force: true }) })
  queue.replaceDay(day, [{ ...block, clientId: null, projectId: null, label: null }])
  const part = { startMs: startMs + 5000, endMs: block.endMs }
  queue.ack(queue.pending(), [{ id: block.id, ...part }])
  queue.close()
  queue = new SyncQueue(file)
  assert.deepEqual(queue.held(block), [part])
  queue.replaceDay(day, [])
  queue.ack(queue.pending())
  assert.deepEqual(queue.held(block), [])
})

test('changing privacy repeatedly offline rebuilds from what was sent, including after undo', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.setConfig(config)
  queue.replaceDay(day, [block])
  queue.ack(queue.pending())
  queue.setConfig({ ...config, clients: [], projects: [] })
  const edit = (...parts: number[][]) => {
    const here = parts.map(([a, b]) => ({ startMs: startMs + a! * 1000, endMs: startMs + b! * 1000 }))
    queue.replaceDay(day, [], () => ({ here, hushed: [] }))
    return queue.pending(false).map((b) => [(b.startMs - startMs) / 1000, (b.endMs - startMs) / 1000, b.deleted])
  }
  edit([0, 20], [30, 60])
  assert.deepEqual(edit([0, 20], [40, 60]), [[0, 20, false], [40, 60, false]])
  assert.deepEqual(edit(), [[0, 60, true]])
  assert.deepEqual(edit([0, 60]), [[0, 60, false]])
})

test('a longer automatic match on upgrade keeps the tail independent of a lost client', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'daylens-sync-'))
  const file = join(dir, 'queue.db')
  const old = new Database(file)
  old.exec(`CREATE TABLE blocks (id TEXT PRIMARY KEY, day TEXT NOT NULL, startMs INTEGER NOT NULL, endMs INTEGER NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, digest BLOB, pending TEXT);
    INSERT INTO blocks VALUES ('a', '${day}', ${startMs}, ${startMs + 30_000}, 'work', 2, x'00', NULL);
    INSERT INTO blocks VALUES ('${startMs + 30_000}', '${day}', ${startMs + 30_000}, ${block.endMs}, 'work', 2, x'00', NULL)`)
  old.close()
  const queue = new SyncQueue(file)
  t.after(() => { queue.close(); rmSync(dir, { recursive: true, force: true }) })
  const longer = { ...block, endMs: block.endMs + 60_000 }
  queue.replaceDay(day, [longer])
  assert.deepEqual(queue.pending().map(b => [b.startMs, b.endMs]), [[startMs, startMs + 30_000], [startMs + 30_000, block.endMs], [block.endMs, longer.endMs]])
  queue.ack(queue.pending())
  queue.replaceDay(day, [longer])
  assert.deepEqual(queue.pending(), [])
})

test('refusing a replacement restores the original client and start', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.setConfig(config)
  queue.replaceDay(day, [block])
  queue.ack(queue.pending())
  queue.replaceDay(day, [{ ...block, clientId: 'removed', projectId: null }])
  queue.reject(queue.pending())
  queue.replaceDay(day, [block], () => ({ here: [block], hushed: [] }))
  assert.equal(queue.pending()[0]?.clientId, block.clientId)
})

test('a refused mixed batch retries a valid replacement under its own client', (t) => {
  const queue = new SyncQueue(':memory:')
  t.after(() => queue.close())
  queue.setConfig(config)
  queue.replaceDay(day, [block])
  queue.ack(queue.pending())
  const replacement = { ...block, clientId: 'new', projectId: null }
  const clients = [{ ...config.clients[0]!, id: 'new' }]
  queue.setConfig({ ...config, clients: [...config.clients, ...clients] })
  queue.replaceDay(day, [replacement, { ...block, id: 'other', startMs: block.endMs, endMs: block.endMs + 5000 }])
  queue.reject(queue.pending())
  queue.replaceDay(day, [replacement])
  queue.ack(queue.pending())
  queue.setConfig({ ...config, clients })
  queue.replaceDay(day, [{ ...replacement, label: 'edited' }], () => ({ here: [block], hushed: [] }))
  assert.equal(queue.pending()[0]?.clientId, 'new')
})

test('after an interrupted upload only confirmed client time stays frozen', (t) => {
  for (const received of [undefined, [], [{ id: block.id, startMs, endMs: startMs + 30_000 }]]) {
    const queue = new SyncQueue(':memory:')
    t.after(() => queue.close())
    queue.setConfig(config)
    queue.replaceDay(day, [block])
    queue.pending()
    queue.setConfig({ ...config, clients: [], projects: [] })
    const now = () => ({ here: [block], hushed: [] })
    queue.replaceDay(day, [], now)
    queue.ack(queue.pending(), received)
    const kept = received === undefined ? block.endMs : received[0]?.endMs ?? startMs
    assert.deepEqual(queue.held(block), kept === startMs ? [] : [{ startMs, endMs: kept }])
    queue.replaceDay(day, [{ ...block, clientId: 'orchard', projectId: null }], now)
    assert.deepEqual(queue.pending().filter(x => x.clientId === 'orchard').map(x => [x.startMs, x.endMs]),
      kept === block.endMs ? [] : [[kept, block.endMs]])
  }
})

test('unordered, nested and adjacent privacy cuts are subtracted once from each foreground interval', () => {
  const cuts = [[55, 60], [10, 20], [15, 21], [18, 19], [21, 25], [40, 50], [2, 2]] as const
  const hidden = cuts.map(([startMs, until]) => Object.freeze({ startMs, until }))
  assert.deepEqual(publicSpans([{ s: 52, e: 57 }, { s: 0, e: 70 }, { s: 12, e: 23 }], hidden),
    [{ s: 52, e: 55 }, { s: 0, e: 10 }, { s: 25, e: 40 }, { s: 50, e: 55 }, { s: 60, e: 70 }])
})
