import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SyncQueue } from '../../app/main/syncQueue.ts'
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
  queue.keep({ startMs: 10, endMs: 20 }, true)
  queue.keep({ startMs: 15, endMs: 40 }, true)
  queue.keep({ startMs: 60, endMs: 70 }, true)
  assert.deepEqual(queue.kept(), [{ startMs: 10, endMs: 40 }, { startMs: 60, endMs: 70 }])
  queue.keep({ startMs: 20, endMs: 30 }, false)
  assert.deepEqual(queue.kept(), [{ startMs: 10, endMs: 20 }, { startMs: 30, endMs: 40 }, { startMs: 60, endMs: 70 }])
})
