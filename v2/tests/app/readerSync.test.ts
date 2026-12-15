import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { SyncQueue } from '../../app/main/syncQueue.ts'
import { Reader } from '../../app/reader/queries.ts'
import { ReaderSync } from '../../app/reader/sync.ts'
import type { SyncConfig } from '../../app/shared/desktopSync.ts'
import { DB_FILE } from '../../capture/store.ts'
import { openReadOnly } from '../../retrieval/reader.ts'
import { changesSince } from '../../storage/changes.ts'
import { HOUR, MIN, T0, rig } from '../storage/support.ts'
import { app, focus, resetSeq } from '../support/lines.ts'

process.env.TZ = 'Etc/GMT+5'

test('reader sync submits only corrected fields and reconciles older work before returning the next batch', async (t) => {
  resetSeq()
  const r = rig(undefined, { holdDeletions: true })
  const notes = app('com.example.planner', { name: 'Planner' })
  const start = T0 + 9 * HOUR
  r.feed(focus(notes, 'Bakery private route', start + 5 * MIN))
  r.feed(focus(notes, 'Bakery private route', start + 25 * MIN, 'reconcile'))
  r.clock.t = start + 2 * HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  const hour = r.storage.writeHour({
    start_wall_ms: start, tz: 'Example/Town', status: 'written', title: 'Generated title', summary: 'Generated summary',
  }, r.storage.hourBasis(start))
  const title = r.storage.correct(hour.id, 'title', 'Route planning')
  const db = openReadOnly(path.join(r.dir, DB_FILE))
  const reader = new Reader(db, () => r.clock.t + 1200 * 24 * HOUR)
  const queue = new SyncQueue(':memory:')
  t.after(() => {
    queue.close()
    db.close()
    r.close()
  })
  const sync = new ReaderSync(reader, queue)
  let seq = 0
  const catchUp = () => {
    for (const change of changesSince(db, seq)) {
      seq = change.seq
      sync.changed(change)
    }
  }
  const config: SyncConfig = {
    clients: [{ id: 'bakery', name: 'Bakery', code: 'BAK', aliases: [], domains: [], emailDomains: [] }],
    projects: [], timeZone: 'Etc/GMT+5',
  }
  const run = (config: SyncConfig | null) => sync.batch({ type: 'sync', config }, catchUp)
  const reads = t.mock.method(reader, 'day')
  await assert.rejects(run(null))
  const first = await run(config)
  assert.equal(first.type, 'sync-batch')
  assert.equal(first.deviceId, queue.deviceId)
  assert.equal(first.blocks.length, 1)
  assert.ok(reads.mock.callCount() <= 4, 'empty years are skipped')
  const row = first.blocks[0]!
  assert.equal(row.startMs, start + 5 * MIN)
  assert.equal(row.label, 'Route planning')
  assert.equal(row.summary, null)
  assert.equal(row.clientId, 'bakery')
  assert.doesNotMatch(JSON.stringify(first), /Generated|private route/)
  assert.equal(reader.day('2026-10-16').hours[0]!.summary, 'Generated summary')
  assert.deepEqual(await run(null), first)

  r.storage.undoCorrection(title)
  r.storage.correct(hour.id, 'summary', 'Checked delivery times.')
  const ack = await sync.batch({ type: 'sync-ack', blocks: first.blocks }, catchUp)
  assert.equal(ack.blocks[0]?.revision, 2)
  assert.equal(ack.blocks[0]?.summary, 'Checked delivery times.')
  assert.doesNotMatch(JSON.stringify(ack), /Generated|Route planning/)
  const removed = await run({ ...config, clients: [] })
  assert.equal(removed.blocks[0]?.clientId, null)
  assert.equal(removed.blocks[0]?.revision, 3)
  assert.deepEqual((await sync.batch({ type: 'sync-ack', blocks: removed.blocks }, catchUp)).blocks, [])

  r.storage.deleteRange(start, start + HOUR)
  const deletion = await run(null)
  assert.equal(deletion.blocks[0]?.deleted, true)
  assert.equal(deletion.blocks[0]?.summary, null)
  assert.equal(deletion.blocks[0]?.revision, 4)
})
