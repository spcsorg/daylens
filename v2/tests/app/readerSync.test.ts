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
    config: async () => ({ clients: [{ id: 'shop', name: 'Deliveries', code: 'DEL', aliases: ['Stock', 'Orders'], domains: [], emailDomains: [] }], projects: [], timeZone: 'Etc/GMT+5' }),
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
  assert.deepEqual([removed.blocks[0]?.deleted, removed.blocks[0]?.revision], [true, 3], 'what matches no client any more is taken back')
  assert.deepEqual((await sync.batch({ type: 'sync-ack', blocks: removed.blocks }, catchUp)).blocks, [])

  const again = await run(config)
  assert.deepEqual([again.blocks[0]?.clientId, again.blocks[0]?.revision], ['bakery', 4])
  await sync.batch({ type: 'sync-ack', blocks: again.blocks }, catchUp)
  r.storage.deleteRange(start, start + HOUR)
  const deletion = await run(null)
  assert.equal(deletion.blocks[0]?.deleted, true)
  assert.equal(deletion.blocks[0]?.summary, null)
  assert.equal(deletion.blocks[0]?.revision, 5)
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

test('only time matched to a client leaves, web work waits a day, and a private stretch is taken back with its words', async t => {
  resetSeq()
  const r = rig()
  const queue = new SyncQueue(':memory:')
  t.after(() => { queue.close(); r.close() })
  const insert = r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state,site) VALUES (?,?,?,-300,?,?,?,'ok',?)")
  const nine = T0 + 9 * HOUR
  const span = (n: number, from: number, minutes: number, app: string, title: string, site: string | null = null) => insert.run(n, nine + from * MIN, nine + (from + minutes) * MIN, 'app.' + app.toLowerCase(), app, title, site)
  span(1, 0, 20, 'Excel', 'Pine Works schedules.xlsx')
  span(2, 20, 30, 'Notes', 'Holiday plans')
  span(3, 70, 15, 'Chrome', 'Pine Works statements', 'bank.example')
  span(4, 105, 10, 'Excel', 'Pine Works schedules.xlsx')
  r.clock.t = nine + 2 * HOUR
  const row = r.storage.writeHour({ start_wall_ms: nine + HOUR, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(nine + HOUR))
  r.storage.correct(row.id, 'summary', 'Moved my own savings.')
  const config: SyncConfig = { clients: [{ id: 'pine', name: 'Pine Works', code: 'PW', aliases: [], domains: [], emailDomains: [] }], projects: [], timeZone: 'Etc/GMT+5' }
  const sync = new ReaderSync(new Reader(r.storage.db, () => r.clock.t), queue)
  const day = new Date(T0).toLocaleDateString('en-CA')
  assert.equal(sync.share(nine, nine + HOUR), null, 'nothing to say before the firm has sent its clients')
  const send = async () => {
    const { blocks } = await sync.batch({ type: 'sync', config }, () => {})
    queue.ack(blocks)
    return blocks.map(b => [(b.startMs - nine) / MIN, (b.endMs - nine) / MIN, b.deleted ? 'taken back' : b.app, b.summary])
  }

  assert.deepEqual(await send(), [[0, 20, 'Excel', null], [105, 115, 'Excel', 'Moved my own savings.']])
  assert.deepEqual(sync.days(day), [{ date: day, here_ms: 30 * MIN, waits_ms: 15 * MIN }])
  assert.deepEqual(sync.share(nine + 20 * MIN, nine + 50 * MIN), { state: 'here', clients: [], waits: false })
  assert.deepEqual(sync.share(nine + 70 * MIN, nine + 85 * MIN), { state: 'firm', clients: ['Pine Works'], waits: true })

  sync.release(day)
  assert.deepEqual(await send(), [[70, 85, 'Chrome', 'Moved my own savings.']])
  assert.equal(sync.days(day)![0]!.waits_ms, 0)

  // Kept private: the page goes, and so do the words written about that hour.
  sync.keep(nine + 70 * MIN, nine + 85 * MIN, true)
  assert.deepEqual(await send(), [[70, 85, 'taken back', null], [105, 115, 'Excel', null]])
  assert.equal(sync.share(nine + 70 * MIN, nine + 85 * MIN)!.state, 'private')
  assert.equal(sync.days(day)![0]!.here_ms, 30 * MIN, 'private time isn’t offered for the timesheet')
  sync.changed()
  r.clock.t += 48 * HOUR
  assert.deepEqual(await send(), [], 'and never goes later')

  sync.keep(nine + 70 * MIN, nine + 85 * MIN, false)
  assert.deepEqual((await send()).map(b => b[2]), ['Chrome', 'Excel'])
})

test('a session kept private while it is going on stays private as it grows, and the next one goes', async t => {
  const r = rig()
  const queue = new SyncQueue(':memory:')
  t.after(() => { queue.close(); r.close() })
  const nine = T0 + 9 * HOUR
  let n = 0
  const excel = (from: number, to: number) => {
    r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state,site) VALUES (?,?,?,-300,'app.excel','Excel','Pine Works schedules.xlsx','ok',NULL)").run(++n, nine + from * MIN, nine + to * MIN)
    r.clock.t = nine + to * MIN
  }
  const sync = new ReaderSync(new Reader(r.storage.db, () => r.clock.t), queue)
  const send = async () => {
    const { blocks } = await sync.batch({ type: 'sync', config: { clients: [{ id: 'pine', name: 'Pine Works', code: 'PW', aliases: [], domains: [], emailDomains: [] }], projects: [], timeZone: 'Etc/GMT+5' } }, () => {})
    queue.ack(blocks)
    return blocks.map(b => [(b.startMs - nine) / MIN, (b.endMs - nine) / MIN, b.deleted])
  }
  excel(0, 20)
  assert.deepEqual(await send(), [[0, 20, false]])
  sync.keep(nine, nine + 20 * MIN, true)
  excel(20, 50)
  assert.deepEqual(await send(), [[0, 20, true]])
  assert.equal(sync.share(nine, nine + 50 * MIN)!.state, 'private')
  excel(90, 100)
  assert.deepEqual(await send(), [[90, 100, false]])
  sync.keep(nine, nine + 50 * MIN, false)
  assert.deepEqual(await send(), [[0, 50, false]])
})

test('web work not sent early goes once its day is over', async t => {
  const r = rig()
  const queue = new SyncQueue(':memory:')
  t.after(() => { queue.close(); r.close() })
  const nine = T0 + 9 * HOUR
  r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state,site) VALUES (1,?,?,-300,'app.chrome','Chrome','Pine Works statements','ok','bank.example')").run(nine, nine + 20 * MIN)
  r.clock.t = nine + HOUR
  const sync = new ReaderSync(new Reader(r.storage.db, () => r.clock.t), queue)
  const send = async () => (await sync.batch({ type: 'sync', config: { clients: [{ id: 'pine', name: 'Pine Works', code: 'PW', aliases: [], domains: [], emailDomains: [] }], projects: [], timeZone: 'Etc/GMT+5' } }, () => {})).blocks
  assert.deepEqual(await send(), [])
  r.clock.t = T0 + 24 * HOUR
  assert.deepEqual((await send()).map(b => b.app), ['Chrome'])
})
