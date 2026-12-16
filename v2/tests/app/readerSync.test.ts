import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { SyncQueue } from '../../app/main/syncQueue.ts'
import { startWorkSync } from '../../app/main/workSync.ts'
import { Reader } from '../../app/reader/queries.ts'
import { ReaderSync } from '../../app/reader/sync.ts'
import type { SyncConfig } from '../../app/shared/desktopSync.ts'
import { DB_FILE } from '../../capture/store.ts'
import { openReadOnly } from '../../retrieval/reader.ts'
import { changesSince } from '../../storage/changes.ts'
import { HOUR, MIN, T0, rig } from '../storage/support.ts'
import { app, focus, resetSeq } from '../support/lines.ts'

process.env.TZ = 'Etc/GMT+5'

test('sync automatically retries the full history after startup derivation finishes', async (t) => {
  resetSeq()
  const r = rig()
  const notes = app('com.example.planner', { name: 'Planner' })
  const later = T0 + 3 * 24 * HOUR
  // Capture committed these observations just before shutdown. Resume one row per step.
  r.store.onFlushed = () => {}
  r.feed(focus(notes, 'Stock', T0))
  r.feed(focus(notes, 'Orders', T0 + MIN))
  r.feed(focus(notes, 'Deliveries', later))
  r.feed(focus(notes, 'Deliveries', later + 20 * MIN, 'reconcile'))
  r.store.flush()
  const step = r.storage.derived.backfillStep.bind(r.storage.derived)
  t.mock.method(r.storage.derived, 'backfillStep', () => step(1))
  r.storage.start()
  const db = openReadOnly(path.join(r.dir, DB_FILE))
  const queue = new SyncQueue(':memory:')
  t.after(() => {
    queue.close()
    db.close()
    r.close()
  })
  const reader = new Reader(db, () => later + 7 * 24 * HOUR)
  assert.equal(reader.spans(later, later + HOUR).length, 0)
  const sync = new ReaderSync(reader, queue)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const states: string[] = []
  const starts: number[] = []
  const worker = startWorkSync({
    appVersion: '1.0',
    config: async () => ({ clients: [], projects: [], timeZone: 'Etc/GMT+5' }),
    read: msg => sync.batch(msg, () => {}).catch(() => ({ type: 'sync-error' as const })),
    status: value => states.push(value.state),
    async upload({ blocks }) {
      starts.push(...blocks.map(b => b.startMs))
      return { ok: true }
    },
  })
  t.after(worker.stop)
  await r.storage.derivationSettled()
  assert.equal(states.at(-1), 'offline')
  assert.equal(starts.length, 0)
  t.mock.timers.tick(5_000)
  await setImmediate()
  await setImmediate()
  assert.equal(states.at(-1), 'synced')
  assert.ok(starts.includes(later))
})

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

test('two explicit corrections teach only future repeats in the same app, and undo removes the inference', async t => {
  resetSeq()
  const r = rig()
  const queue = new SyncQueue(':memory:')
  t.after(() => { queue.close(); r.close() })
  const title = 'Pine Works quarter end schedules.xlsx'
  const times = Array.from({ length: 6 }, (_, i) => T0 + (9 + 24 * i) * HOUR)
  const insert = r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state) VALUES (?,?,?,-300,?,?,?,'ok')")
  for (const [i, at] of times.entries()) {
    const tool = i === 4 ? 'Teams' : 'Excel'
    insert.run(i, at + 5 * MIN, at + 25 * MIN, 'app.' + tool, tool, title)
  }
  const correct = (i: number, when: number) => {
    r.clock.t = when
    const at = times[i]!
    const row = r.storage.writeHour({ start_wall_ms: at, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(at))
    return r.storage.correct(row.id, 'summary', 'Client: Pine Works · Project: Annual plan')
  }
  correct(0, times[0]! + HOUR)
  const second = correct(2, times[3]! + HOUR)
  r.clock.t = times.at(-1)! + 72 * HOUR
  const config: SyncConfig = {
    clients: [{ id: 'pine', name: 'Pine Works', code: 'PW', aliases: [], domains: [], emailDomains: [] }],
    projects: [{ id: 'plan', clientId: 'pine', name: 'Annual plan', code: 'PL', keywords: [] }], timeZone: 'Etc/GMT+5',
  }
  const sync = new ReaderSync(new Reader(r.storage.db, () => r.clock.t), queue)
  let seq = 0
  const run = () => sync.batch({ type: 'sync', config }, () => {
    for (const change of changesSince(r.storage.db, seq)) {
      seq = change.seq
      sync.changed(change)
    }
  })
  const initial = await run()
  const at = (i: number) => initial.blocks.find(b => b.startMs === times[i]! + 5 * MIN)
  assert.equal(at(0)?.projectId, 'plan')
  assert.equal(at(1)?.projectId, null)
  assert.equal(at(3)?.projectId, null)
  assert.equal(at(4)?.projectId, null)
  assert.equal(at(5)?.projectId, 'plan')
  assert.equal(at(5)?.summary, null)
  assert.doesNotMatch(JSON.stringify(initial), /quarter end/i)
  queue.ack(initial.blocks)
  r.storage.undoCorrection(second)
  assert.equal((await run()).blocks.find(b => b.startMs === times[5]! + 5 * MIN)?.projectId, null)
})
