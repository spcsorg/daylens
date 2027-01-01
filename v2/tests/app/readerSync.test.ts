import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { SyncQueue } from '../../app/main/syncQueue.ts'
import { startWorkSync } from '../../app/main/workSync.ts'
import { dateOf, Reader } from '../../app/reader/queries.ts'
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
  r.feed(focus(notes, 'Bakery delivery route', start + 5 * MIN))
  r.feed(focus(notes, 'Bakery delivery route', start + 25 * MIN, 'reconcile'))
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
  assert.equal(row.label, 'App activity')
  assert.equal(row.summary, null)
  assert.equal(row.clientId, 'bakery')
  assert.doesNotMatch(JSON.stringify(first), /Generated|delivery route/)
  assert.equal(reader.day('2026-10-16').hours[0]!.summary, 'Generated summary')
  assert.deepEqual(await run(null), first)

  r.storage.undoCorrection(title)
  r.storage.correct(hour.id, 'summary', 'Checked delivery times.')
  const ack = await sync.batch({ type: 'sync-ack', blocks: first.blocks }, catchUp)
  assert.deepEqual(ack.blocks, [], 'changing what they wrote sends nothing')
  const removed = await run({ ...config, clients: [] })
  assert.deepEqual([removed.blocks[0]?.deleted, removed.blocks[0]?.revision, removed.blocks[0]?.clientId, removed.blocks[0]?.label], [false, 2, null, null], 'time of a client no longer theirs is still here, and says nothing else')
  assert.deepEqual((await sync.batch({ type: 'sync-ack', blocks: removed.blocks }, catchUp)).blocks, [])

  const again = await run(config)
  assert.deepEqual([again.blocks[0]?.clientId, again.blocks[0]?.revision], ['bakery', 3])
  await sync.batch({ type: 'sync-ack', blocks: again.blocks }, catchUp)
  r.storage.deleteRange(start, start + HOUR)
  const deletion = await run(null)
  assert.equal(deletion.blocks[0]?.deleted, true)
  assert.equal(deletion.blocks[0]?.summary, null)
  assert.equal(deletion.blocks[0]?.revision, 4)
})

test('the timesheet and session read only the requested days after a year of corrections', t => {
  const r = rig()
  const queue = new SyncQueue(':memory:')
  t.after(() => { queue.close(); r.close() })
  queue.setConfig({ clients: [{ id: 'pine', name: 'Pine Works', code: 'PW', aliases: [], domains: [], emailDomains: [] }], projects: [], timeZone: 'Etc/GMT+5' })
  const db = r.storage.db
  const start = T0 + 9 * HOUR
  db.exec(`
    WITH RECURSIVE days(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM days WHERE n < 364)
    INSERT INTO hours(start_wall_ms,end_wall_ms,tz,status,updated_wall_ms)
      SELECT ${start}+n*86400000, ${start + HOUR}+n*86400000, 'Example/Town', 'facts', ${start} FROM days;
    INSERT INTO corrections(hour_id,field,text,created_wall_ms) SELECT id,'summary','Client: Pine Works',end_wall_ms FROM hours;
    INSERT INTO intervals(obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state)
      SELECT id,start_wall_ms,end_wall_ms,-300,'notes','Notes','Weekly orders','ok' FROM hours;
  `)
  const last = start + 364 * 24 * HOUR
  const reader = new Reader(db, () => last + 24 * HOUR)
  const reads = t.mock.method(reader, 'spans')
  const sync = new ReaderSync(reader, queue)
  assert.equal(sync.days(dateOf(last - 6 * 24 * HOUR))!.filter(d => d.here_ms === 0).length, 7)
  assert.deepEqual(sync.share(last, last + HOUR), { state: 'firm', clients: ['Pine Works'], waits: false })
  assert.ok(reads.mock.callCount() <= 9, `${reads.mock.callCount()} span reads for one week and one session`)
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

test('only time matched to a client leaves, work waits a day, and a private stretch is taken back', async t => {
  resetSeq()
  const r = rig()
  const queue = new SyncQueue(':memory:')
  t.after(() => { queue.close(); r.close() })
  const insert = r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state,site) VALUES (?,?,?,-300,?,?,?,'ok',?)")
  const nine = T0 + 9 * HOUR
  const span = (n: number, from: number, minutes: number, app: string, title: string, site: string | null = null) => insert.run(n, nine + from * MIN, nine + (from + minutes) * MIN, 'app.' + app.toLowerCase(), app, title, site)
  span(1, 0, 20, 'Excel', 'Pine Works schedules.xlsx')
  span(2, 20, 30, 'Notes', 'Office plans')
  span(3, 70, 15, 'Chrome', 'Pine Works statements', 'portal.example')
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

  assert.deepEqual(await send(), [])
  assert.deepEqual(sync.days(day), [{ date: day, here_ms: 30 * MIN, waits_ms: 45 * MIN }])
  assert.deepEqual(sync.share(nine, nine + 50 * MIN), { state: 'firm', clients: ['Pine Works'], waits: true, partial_ms: 20 * MIN })
  assert.deepEqual(sync.share(nine + 15 * MIN, nine + 35 * MIN), { state: 'firm', clients: ['Pine Works'], waits: true, partial_ms: 5 * MIN })
  assert.deepEqual(sync.share(nine + 30 * MIN, nine + 85 * MIN), { state: 'firm', clients: ['Pine Works'], waits: true, partial_ms: 15 * MIN })
  assert.deepEqual(sync.share(nine + 20 * MIN, nine + 50 * MIN), { state: 'here', clients: [], waits: false })
  assert.deepEqual(sync.share(nine + 70 * MIN, nine + 85 * MIN), { state: 'firm', clients: ['Pine Works'], waits: true })
  assert.deepEqual(sync.shares([[0, 20], [20, 50], [70, 85]].map(([a, b]) => ({ startMs: nine + a! * MIN, endMs: nine + b! * MIN })))!.map((x) => [x.state, x.clients, x.waits]),
    [['firm', ['Pine Works'], true], ['here', [], false], ['firm', ['Pine Works'], true]], 'a day’s sessions, each with its own client')

  sync.release(day)
  assert.deepEqual(await send(), [[0, 20, 'Excel', null], [70, 85, 'Chrome', null], [105, 115, 'Excel', null]])
  assert.equal(sync.days(day)![0]!.waits_ms, 0)

  sync.keep(nine + 70 * MIN, nine + 85 * MIN, true)
  assert.deepEqual(await send(), [[70, 85, 'taken back', null]])
  assert.equal(sync.share(nine + 70 * MIN, nine + 85 * MIN)!.state, 'private')
  assert.equal(sync.days(day)![0]!.here_ms, 30 * MIN, 'private time isn’t offered for the timesheet')
  sync.changed()
  r.clock.t += 48 * HOUR
  assert.deepEqual(await send(), [], 'and never goes later')

  sync.keep(nine + 70 * MIN, nine + 85 * MIN, false)
  assert.deepEqual((await send()).map(b => b[2]), ['Chrome'])
})

const PINE: SyncConfig = { clients: [{ id: 'pine', name: 'Pine Works', code: 'PW', aliases: [], domains: [], emailDomains: [] }], projects: [], timeZone: 'Etc/GMT+5' }

/** A day from nine, its minutes filled as a test goes, and what each sync hands over. */
function workday(t: TestContext, config = PINE, nine = T0 + 9 * HOUR) {
  const r = rig()
  const queue = new SyncQueue(':memory:')
  t.after(() => { queue.close(); r.close() })
  let n = 0
  const add = (from: number, to: number, app: string, title: string, site: string | null) => {
    r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state,site) VALUES (?,?,?,-300,?,?,?,'ok',?)").run(++n, nine + from * MIN, nine + to * MIN, 'app.' + app.toLowerCase(), app, title, site)
    r.clock.t = nine + to * MIN
  }
  const sync = new ReaderSync(new Reader(r.storage.db, () => r.clock.t), queue)
  return {
    r, nine, sync,
    excel: (from: number, to: number) => add(from, to, 'Excel', 'Pine Works schedules.xlsx', null),
    chrome: (from: number, to: number) => add(from, to, 'Chrome', 'Pine Works statements', 'portal.example'),
    notes: (from: number, to: number) => add(from, to, 'Notes', 'Plans', null),
    titled: (from: number, to: number, app: string, title: string) => add(from, to, app, title, null),
    keep: (from: number, to: number, on = true) => sync.keep(nine + from * MIN, nine + to * MIN, on),
    offline: () => sync.batch({ type: 'sync', config: null }, () => {}),
    early: () => {
      queue.setConfig(config)
      sync.release(new Date(r.clock.t).toLocaleDateString('en-CA'))
    },
    async send() {
      const { blocks } = await sync.batch({ type: 'sync', config }, () => {})
      queue.ack(blocks)
      return blocks.map(b => [(b.startMs - nine) / MIN, (b.endMs - nine) / MIN, b.deleted])
    },
  }
}

test('a pause between two stretches of client work is not private time', async t => {
  const { nine, sync, excel, early, send } = workday(t)
  excel(0, 20)
  excel(30, 60)
  early()
  await send()
  assert.deepEqual(sync.share(nine, nine + HOUR), { state: 'firm', clients: ['Pine Works'], waits: false })
})

test('a mixed session counts held work once without naming it as a different client', async t => {
  const { nine, sync, excel, notes, early, send } = workday(t)
  excel(0, 20)
  notes(20, 35)
  early()
  await send()
  const client = { id: 'other', name: 'Plans', code: 'PL', aliases: [], domains: [], emailDomains: [] }
  const { blocks } = await sync.batch({ type: 'sync', config: { ...PINE, clients: [client] } }, () => {})
  await sync.batch({ type: 'sync-ack', blocks }, () => {})
  assert.deepEqual(sync.share(nine, nine + 35 * MIN), { state: 'firm', clients: [], waits: false })
  assert.deepEqual(sync.share(nine + 20 * MIN, nine + 35 * MIN), { state: 'firm', clients: ['Plans'], waits: false })
})

test('unsent time follows firm midnight and Send now only releases the selected firm day', async t => {
  const nine = Date.parse('2027-01-03T09:00:00-05:00')
  const { sync, chrome, notes, send } = workday(t, { ...PINE, timeZone: 'Africa/Kigali' }, nine)
  // Kigali reaches Monday at 5 PM on this computer.
  notes(440, 460)
  chrome(460, 500)
  notes(500, 530)
  assert.deepEqual(await send(), [])
  const sunday = { date: '2027-01-03', here_ms: 20 * MIN, waits_ms: 20 * MIN }
  assert.deepEqual(sync.days('2026-12-28')!.at(-1), sunday)
  assert.deepEqual(sync.days('2027-01-04'), [{ date: '2027-01-04', here_ms: 30 * MIN, waits_ms: 20 * MIN }])
  sync.release('2027-01-04')
  assert.deepEqual(await send(), [[480, 500, false]])
  assert.deepEqual(sync.days('2026-12-28')!.at(-1), sunday)
  assert.equal(sync.days('2027-01-04')![0]!.waits_ms, 0)
})

test('a firm day behind the computer includes both local dates without releasing later work', async t => {
  const nine = Date.parse('2027-01-03T09:00:00-05:00')
  const { sync, notes, chrome, send } = workday(t, { ...PINE, timeZone: 'America/Los_Angeles' }, nine)
  notes(880, 920)
  chrome(1060, 1100)
  assert.deepEqual(await send(), [])
  assert.deepEqual(sync.days('2026-12-28')!.at(-1), { date: '2027-01-03', here_ms: 40 * MIN, waits_ms: 20 * MIN })
  sync.release('2027-01-03')
  assert.deepEqual(await send(), [[1060, 1080, false]])
  assert.equal(sync.days('2027-01-04')![0]!.waits_ms, 20 * MIN)
})

test('a session kept private while it is going on stays private as it grows, and the next one goes', async t => {
  const { nine, sync, excel, keep, early, send } = workday(t)
  excel(0, 20)
  early()
  assert.deepEqual(await send(), [[0, 20, false]])
  keep(0, 20)
  excel(20, 50)
  assert.deepEqual(await send(), [[0, 20, true]])
  assert.equal(sync.share(nine, nine + 50 * MIN)!.state, 'private')
  excel(90, 100)
  early()
  assert.deepEqual(await send(), [[90, 100, false]])
  keep(0, 50, false)
  assert.deepEqual(await send(), [[0, 50, false]])
})

test('a session kept private stays private when it is too short for the day to show', async t => {
  const { excel, keep, early, send } = workday(t)
  excel(0, 0.5)
  keep(0, 0.5)
  excel(0.5, 1.5)
  excel(60, 70)
  early()
  assert.deepEqual(await send(), [[60, 70, false]])
})

test('sending web work early sends what there is, and the pages after it wait their turn', async t => {
  const { r, nine, sync, chrome, send } = workday(t)
  const day = new Date(T0).toLocaleDateString('en-CA')
  chrome(0, 10)
  assert.deepEqual(await send(), [])
  sync.release(day)
  assert.deepEqual(await send(), [[0, 10, false]])
  chrome(10, 15)
  chrome(40, 50)
  assert.deepEqual(await send(), [])
  assert.equal(sync.days(day)![0]!.waits_ms, 15 * MIN)
  assert.equal(sync.share(nine + 40 * MIN, nine + 50 * MIN)!.waits, true)
  r.clock.t = T0 + 24 * HOUR
  assert.deepEqual(await send(), [[0, 15, false], [40, 50, false]])
})

test('a day kept private in the evening never reaches the firm, however long the laptop stays closed or offline', async t => {
  const { r, nine, sync, excel, keep, offline, send } = workday(t)
  excel(0, 20)
  excel(60, 90)
  assert.deepEqual(await send(), [])
  assert.deepEqual(sync.share(nine, nine + 20 * MIN), { state: 'firm', clients: ['Pine Works'], waits: true })
  keep(0, 20)
  r.clock.t += 5 * 24 * HOUR
  await offline()
  assert.deepEqual(await send(), [[60, 90, false]])
})

test('work an earlier version sent the same day stays with the firm, and the rest waits', async t => {
  const { r, sync, excel, early, send } = workday(t)
  excel(0, 20)
  early()
  assert.deepEqual(await send(), [[0, 20, false]])
  ;(sync as unknown as { queue: { db: { exec(sql: string): void } } }).queue.db.exec('DELETE FROM released')
  excel(20, 50)
  sync.changed()
  assert.equal((await send()).some((b) => b[2]), false)
  r.clock.t = T0 + 24 * HOUR
  const last = await send()
  assert.equal(last.some((b) => b[2]), false)
  assert.equal(last.at(-1)![1], 50)
})

test('one thing in a session can be kept private for its day, and the rest still goes', async t => {
  const { r, nine, sync, excel, notes, titled, keep, send } = workday(t)
  const meeting = 'Meeting with Pine Works'
  excel(0, 30)
  titled(30, 42, 'Notes', meeting)
  notes(42, 50)
  await send()
  const session = { startMs: nine, endMs: nine + 50 * MIN }
  const keys = ['app.excel\0Pine Works schedules.xlsx', `app.notes\0${meeting}`, 'app.notes\0Plans'].map((k) => [k])
  const seen = () => sync.items(session, keys)!.map((x) => [x.state, x.clients.join(), x.waits])
  assert.deepEqual(seen(), [['firm', 'Pine Works', true], ['firm', 'Pine Works', true], ['here', '', false]])
  sync.keepItem(session, keys[1]!, true)
  assert.deepEqual(seen(), [['firm', 'Pine Works', true], ['private', '', false], ['here', '', false]])
  assert.deepEqual(sync.share(session.startMs, session.endMs), { state: 'firm', clients: ['Pine Works'], waits: true, partial_ms: 30 * MIN })
  // It comes back in front later the same day, and stays private.
  titled(60, 70, 'Notes', meeting)
  keep(0, 50)
  assert.deepEqual(seen().map((x) => x[0]), ['private', 'private', 'here'])
  sync.keepItem(session, keys[0]!, false)
  assert.deepEqual(seen().map((x) => x[0]), ['firm', 'private', 'here'])
  // The next day it is a new thing to decide.
  titled(24 * 60, 24 * 60 + 10, 'Notes', meeting)
  r.clock.t = nine + 72 * HOUR
  assert.deepEqual(await send(), [[0, 30, false], [24 * 60, 24 * 60 + 10, false]])
})

test('one thing already sent and then kept private is taken back, and Undo on the card gives all of it again', async t => {
  const { nine, sync, excel, titled, keep, early, send } = workday(t)
  excel(0, 30)
  titled(30, 42, 'Notes', 'Meeting with Pine Works')
  early()
  assert.equal((await send()).length, 2)
  sync.keepItem({ startMs: nine, endMs: nine + 42 * MIN }, ['app.notes\0Meeting with Pine Works'], true)
  assert.deepEqual(await send(), [[30, 42, true]])
  keep(0, 42, false)
  assert.deepEqual(await send(), [[30, 42, false]])
})

test('Undo on a session gives back only what was kept with it, never what was kept on its own', async t => {
  const { nine, sync, excel, titled, keep, early, send } = workday(t)
  const meeting = { startMs: nine, endMs: nine + 12 * MIN }, key = ['app.notes\0Meeting with Pine Works']
  titled(0, 12, 'Notes', 'Meeting with Pine Works')
  sync.keepItem(meeting, key, true)
  excel(60, 80)
  titled(80, 90, 'Notes', 'Meeting with Pine Works')
  keep(60, 90)
  keep(60, 90, false)
  early()
  assert.deepEqual(await send(), [[60, 80, false]])
  // With nothing else to give back, Undo on the card is for the thing itself.
  keep(0, 12, false)
  assert.deepEqual(await send(), [[0, 12, false], [80, 90, false]])
})

test('one thing given back out of a session kept while it was going on leaves the rest of it private', async t => {
  const { nine, sync, excel, titled, keep, early, send } = workday(t)
  excel(0, 20)
  keep(0, 20)
  sync.keepItem({ startMs: nine, endMs: nine + 20 * MIN }, ['app.excel\0Pine Works schedules.xlsx'], false)
  titled(20, 40, 'Word', 'Pine Works dismissal letter.docx')
  early()
  assert.deepEqual(await send(), [[0, 20, false]])
})

test('each thing given back out of a session kept whole goes, whichever it is, and the others stay', async t => {
  const { nine, sync, titled, keep, early, send } = workday(t)
  const session = { startMs: nine, endMs: nine + 30 * MIN }
  for (const [i, name] of ['one', 'two', 'three'].entries()) titled(i * 10, i * 10 + 10, 'Word', `Pine Works ${name}.docx`)
  keep(0, 30)
  sync.keepItem(session, ['app.word\0Pine Works two.docx'], false)
  early()
  assert.deepEqual(await send(), [[10, 20, false]])
  sync.keepItem(session, ['app.word\0Pine Works three.docx'], false)
  assert.deepEqual(await send(), [[10, 30, false]])
  titled(30, 40, 'Word', 'Pine Works four.docx')
  early()
  assert.deepEqual(await send(), [])
  keep(0, 40)
  assert.deepEqual(await send(), [[10, 30, true]])
})

test('files that differ only by a number in brackets are different things', async t => {
  const { nine, sync, titled, early, send } = workday(t)
  titled(0, 10, 'Word', 'Pine Works salaries (2025).docx')
  sync.keepItem({ startMs: nine, endMs: nine + 10 * MIN }, ['app.word\0Pine Works salaries (2025).docx'], true)
  titled(10, 20, 'Word', 'Pine Works salaries (2026).docx')
  titled(20, 30, 'Word', 'Pine Works scan (1)')
  early()
  assert.deepEqual((await send()).reduce((n, [a, b]) => n + Number(b) - Number(a), 0), 20)
})

test('a page given back out of a site is forgotten once the whole site is kept again', async t => {
  const { nine, sync, chrome, early, send } = workday(t)
  const session = { startMs: nine, endMs: nine + 10 * MIN }, page = 'portal.example\0Pine Works statements'
  chrome(0, 10)
  early()
  sync.keepItem(session, [page, 'portal.example\0'], true)
  sync.keepItem(session, [page], false)
  assert.deepEqual(await send(), [[0, 10, false]])
  sync.keepItem(session, ['portal.example\0'], false)
  sync.keepItem(session, ['portal.example\0'], true)
  assert.deepEqual(await send(), [[0, 10, true]])
})

test('a thing kept private stays so while its title counts messages or is saved, and a whole site covers its later pages', async t => {
  const { r, nine, sync, chrome, titled, early, send } = workday(t)
  const session = { startMs: nine, endMs: nine + HOUR }
  titled(0, 10, 'Mail', 'Pine Works (3) - jo@home.example')
  titled(10, 20, 'Word', 'Pine Works letter.docx - Saved')
  chrome(20, 30)
  sync.keepItem(session, ['app.mail\0Pine Works - jo@home.example', 'app.word\0Pine Works letter.docx', 'portal.example\0Pine Works statements', 'portal.example\0'], true)
  titled(30, 40, 'Mail', 'Pine Works (4) - jo@home.example')
  titled(40, 50, 'Word', '*Pine Works letter.docx')
  r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state,site) VALUES (99,?,?,-300,'app.chrome','Chrome','Pine Works loan','ok','portal.example')").run(nine + 50 * MIN, nine + 60 * MIN)
  r.clock.t = nine + HOUR
  early()
  assert.deepEqual(await send(), [])
  // A page given back leaves the rest of the site private.
  sync.keepItem(session, ['portal.example\0Pine Works loan'], false)
  assert.deepEqual(await send(), [[50, 60, false]])
  sync.keepItem(session, ['portal.example\0Pine Works loan'], true)
  assert.deepEqual(await send(), [[50, 60, true]])
})

test('a day stays until midnight at the firm too, when the computer is ahead of it', async t => {
  const { r, excel, send } = workday(t, { ...PINE, timeZone: 'Etc/GMT+12' })
  excel(0, 20)
  r.clock.t = T0 + 25 * HOUR
  assert.deepEqual(await send(), [])
  r.clock.t = T0 + 32 * HOUR
  assert.deepEqual(await send(), [[0, 20, false]])
})

test('a day that couldn’t be sent early waits again, and can still be kept private', async t => {
  const { r, sync, excel, keep, early, send } = workday(t)
  const day = new Date(T0).toLocaleDateString('en-CA')
  excel(0, 20)
  early()
  const before = sync.release(day, 0)
  assert.ok(before > 0)
  assert.deepEqual(await send(), [])
  assert.equal(sync.days(day)![0]!.waits_ms, 20 * MIN)
  keep(0, 20)
  r.clock.t = T0 + 48 * HOUR
  assert.deepEqual(await send(), [])
})

test('a client written on an hour never lands on what is left once the rest is kept private', async t => {
  const { r, nine, excel, notes, keep, early, send } = workday(t)
  excel(0, 20)
  notes(20, 40)
  r.clock.t = nine + 2 * HOUR
  const row = r.storage.writeHour({ start_wall_ms: nine, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(nine))
  r.storage.correct(row.id, 'summary', 'Client: Pine Works')
  keep(0, 20)
  early()
  assert.deepEqual(await send(), [])
})

test('time queued while offline and then kept private is never mentioned to the firm', async t => {
  const { excel, keep, offline, send } = workday(t)
  assert.deepEqual(await send(), [])
  excel(0, 20)
  await offline()
  keep(0, 20)
  assert.deepEqual(await send(), [])
})

test('words about an hour with a private stretch give none of its other time to a client', async t => {
  const { r, nine, excel, notes, keep, early, send } = workday(t)
  excel(0, 10)
  notes(30, 40)
  r.clock.t = nine + 2 * HOUR
  const row = r.storage.writeHour({ start_wall_ms: nine, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(nine))
  r.storage.correct(row.id, 'summary', 'Helped Pine Works.')
  early()
  assert.deepEqual(await send(), [[0, 10, false]])
  keep(0, 10)
  assert.deepEqual(await send(), [[0, 10, true]])
})

test('a change of the firm’s clients is told as soon as it is saved, so an open session can say anew what the firm gets', async t => {
  const r = rig()
  const queue = new SyncQueue(':memory:')
  t.after(() => { queue.close(); r.close() })
  let told = 0
  const sync = new ReaderSync(new Reader(r.storage.db, () => r.clock.t), queue, () => told++)
  const send = (config: SyncConfig, catchUp = () => {}) => sync.batch({ type: 'sync', config }, catchUp)
  await assert.rejects(send(PINE, () => { throw new Error('busy') }), /busy/)
  assert.equal(told, 1, 'even when the rest of that sync fails')
  await send(PINE)
  assert.equal(told, 1)
  await send({ ...PINE, clients: [] })
  assert.equal(told, 2)
})

test('web work not sent early goes once its day is over', async t => {
  const { r, chrome, send } = workday(t)
  chrome(0, 20)
  assert.deepEqual(await send(), [])
  r.clock.t = T0 + 24 * HOUR
  assert.deepEqual(await send(), [[0, 20, false]])
})

test('a second client that fits takes back nothing the first one had', async t => {
  const { sync, excel, early } = workday(t)
  excel(0, 20)
  early()
  const run = async (config: SyncConfig) => {
    const { blocks } = await sync.batch({ type: 'sync', config }, () => {})
    await sync.batch({ type: 'sync-ack', blocks }, () => {})
    return blocks.map(b => [b.deleted, b.clientId, b.confidence])
  }
  assert.deepEqual(await run(PINE), [[false, 'pine', null]])
  const second = { id: 'two', name: 'Schedules', code: 'SCH', aliases: [], domains: [], emailDomains: [] }
  assert.deepEqual(await run({ ...PINE, clients: [...PINE.clients, second] }), [[false, null, null]])
})

test('time the firm holds for a lost client says so, can be kept private, and isn’t offered again', async t => {
  const { nine, sync, excel, keep, early } = workday(t)
  excel(0, 20)
  early()
  const day = new Date(T0).toLocaleDateString('en-CA')
  const run = async (config: SyncConfig) => {
    const { blocks } = await sync.batch({ type: 'sync', config }, () => {})
    await sync.batch({ type: 'sync-ack', blocks }, () => {})
  }
  await run(PINE)
  await run({ ...PINE, clients: [] })
  assert.deepEqual(sync.share(nine, nine + 20 * MIN), { state: 'firm', clients: [], waits: false })
  assert.equal(sync.days(day)![0]!.here_ms, 0)
  keep(0, 20)
  await run({ ...PINE, clients: [] })
  assert.equal(sync.share(nine, nine + 20 * MIN)!.state, 'private')
})

test('time an earlier version sent that never matched a client isn’t said to be with the firm', async t => {
  resetSeq()
  const r = rig()
  const dir = mkdtempSync(path.join(tmpdir(), 'daylens-sync-'))
  const file = path.join(dir, 'sync.db')
  const nine = T0 + 9 * HOUR
  const day = new Date(T0).toLocaleDateString('en-CA')
  r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state) VALUES (1,?,?,-300,'app.notes','Notes','Plans','ok')").run(nine, nine + 20 * MIN)
  r.clock.t = nine + HOUR
  const old = new Database(file)
  old.exec('CREATE TABLE blocks (id TEXT PRIMARY KEY, day TEXT NOT NULL, startMs INTEGER NOT NULL, endMs INTEGER NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, digest BLOB, pending TEXT)')
  old.prepare("INSERT INTO blocks VALUES (?, ?, ?, ?, 'work', 1, x'00', NULL)").run(String(nine), day, nine, nine + 20 * MIN)
  old.close()
  const queue = new SyncQueue(file)
  t.after(() => { queue.close(); r.close(); rmSync(dir, { recursive: true, force: true }) })
  const sync = new ReaderSync(new Reader(r.storage.db, () => r.clock.t), queue)
  const { blocks } = await sync.batch({ type: 'sync', config: PINE }, () => {})
  assert.deepEqual(blocks.map(b => [b.deleted, b.clientId]), [[false, null]])
  await sync.batch({ type: 'sync-ack', blocks }, () => {})
  assert.equal(sync.share(nine, nine + 20 * MIN)!.state, 'here')
  assert.equal(sync.days(day)![0]!.here_ms, 20 * MIN)
})

test('firm midnight splits a single stretch between Sunday and the new year', async t => {
  const midnight = Date.parse('2034-12-31T18:15:00Z')
  const { sync, notes, chrome, send } = workday(t, { ...PINE, timeZone: 'Asia/Kathmandu' }, midnight)
  notes(-30, -10)
  chrome(-10, 20)
  notes(20, 35)
  assert.deepEqual(await send(), [])
  const sunday = sync.days('2034-12-25')!
  assert.equal(sunday.length, 7)
  assert.deepEqual(sunday.at(-1), { date: '2034-12-31', here_ms: 20 * MIN, waits_ms: 10 * MIN })
  assert.deepEqual(sync.days('2035-01-01'), [{ date: '2035-01-01', here_ms: 15 * MIN, waits_ms: 20 * MIN }])
})

test('Send now releases only the selected firm day while both days are still on the laptop', async t => {
  const midnight = Date.parse('2034-12-31T18:15:00Z')
  const { sync, chrome, send } = workday(t, { ...PINE, timeZone: 'Asia/Kathmandu' }, midnight)
  chrome(-10, 20)
  assert.deepEqual(await send(), [])
  sync.release('2035-01-01')
  assert.deepEqual(await send(), [[0, 20, false]])
  chrome(20, 25)
  assert.equal(sync.days('2034-12-25')!.at(-1)!.waits_ms, 10 * MIN)
  assert.equal(sync.days('2035-01-01')![0]!.waits_ms, 5 * MIN)
  assert.equal(sync.share(midnight - 10 * MIN, midnight)!.waits, true)
  assert.equal(sync.share(midnight, midnight + 20 * MIN)!.waits, false)
})

test('one firm day includes both sides of laptop midnight and stops at the firm’s today', async t => {
  const midnight = Date.parse('2035-01-01T05:00:00Z')
  const { sync, notes, chrome, send } = workday(t, { ...PINE, timeZone: 'America/Los_Angeles' }, midnight)
  notes(-15, 15)
  chrome(15, 35)
  assert.deepEqual(await send(), [])
  assert.deepEqual(sync.days('2034-12-25')!.at(-1), { date: '2034-12-31', here_ms: 30 * MIN, waits_ms: 20 * MIN })
  assert.deepEqual(sync.days('2035-01-01'), [])
  sync.release('2034-12-31')
  assert.deepEqual(await send(), [[15, 35, false]])
})

test('web work still waits when the firm clock jumps from 23:59 to 01:00', async t => {
  const jump = Date.parse('2034-09-03T04:00:00Z')
  const { sync, chrome, send } = workday(t, { ...PINE, timeZone: 'America/Santiago' }, jump)
  chrome(-20, -5)
  assert.deepEqual(await send(), [])
  chrome(-5, 10)
  assert.deepEqual(sync.days('2034-08-28')!.slice(-2), [
    { date: '2034-09-02', here_ms: 0, waits_ms: 20 * MIN },
    { date: '2034-09-03', here_ms: 0, waits_ms: 10 * MIN },
  ])
})

test('the next batch rematches an older day when the first upload never reached the firm', async t => {
  const { sync, excel, r, nine } = workday(t)
  excel(0, 20)
  r.clock.t += 5 * 24 * HOUR
  const run = (config: SyncConfig) => sync.batch({ type: 'sync', config }, () => {})
  const first = await run(PINE)
  assert.equal(first.blocks[0]?.clientId, 'pine')
  const retry = await run({ ...PINE, clients: [{ ...PINE.clients[0]!, id: 'replacement' }] })
  assert.equal(retry.blocks[0]?.clientId, null)
  const next = await sync.batch({ type: 'sync-ack', blocks: retry.blocks, held: [] }, () => {})
  assert.deepEqual(next.blocks.map(b => [b.clientId, b.startMs, b.endMs, b.revision]), [['replacement', nine, nine + 20 * MIN, 3]])
  assert.deepEqual((await sync.batch({ type: 'sync-ack', blocks: next.blocks }, () => {})).blocks, [])
})

test('an excluded browser still silences mixed notes before the rest of today’s web work is sent', async t => {
  const config = { ...PINE, appRules: [{ name: 'Chrome', from: T0 }] }
  const { r, nine, sync, chrome, excel, early } = workday(t, config)
  chrome(2, 8)
  excel(10, 24)
  r.clock.t = nine + HOUR
  const row = r.storage.writeHour({ start_wall_ms: nine, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(nine))
  r.storage.correct(row.id, 'summary', 'Hidden browser detail.')
  early()
  const { blocks } = await sync.batch({ type: 'sync', config }, () => {})
  assert.deepEqual(blocks.map(b => [b.app, b.summary]), [['Excel', null]])
})

test('a private window ends clean work, and a later privacy edit withdraws only the affected time', async t => {
  const config: SyncConfig = { ...PINE, cleanHours: true,
    projects: [{ id: 'tax', clientId: 'pine', name: 'Tax filing', code: 'TAX', keywords: ['VAT'] }] }
  const { r, nine, sync, titled, early } = workday(t, config)
  const title = 'Pine Works VAT return'
  titled(0, 30, 'Excel', title + ' draft')
  titled(30, 31, 'Excel', title + ' doctor')
  titled(31, 60, 'Excel', title)
  titled(60, 66, 'Excel', title + ' film')
  titled(66, 73, 'Excel', title)
  r.storage.db.prepare("update intervals set app_id='excel.exe', site=case when obs_id=5 then 'bank.example' end").run()
  const send = () => sync.batch({ type: 'sync', config }, () => {})
  assert.deepEqual((await send()).blocks, [])
  early()
  const first = await send()
  assert.deepEqual(first.blocks.map(b => [b.startMs, b.endMs, b.groupStartMs, b.projectId, b.label]), [
    [nine, nine + 30 * MIN, nine, 'tax', 'VAT return'],
    [nine + 31 * MIN, nine + 60 * MIN, nine + 31 * MIN, 'tax', 'VAT return'],
  ])
  assert.doesNotMatch(JSON.stringify(first), /Pine Works|doctor|film|bank|example|title|url|site/i)
  await sync.batch({ type: 'sync-ack', blocks: first.blocks }, () => {})
  sync.keepItem({ startMs: nine, endMs: nine + 30 * MIN }, ['excel.exe\0Pine Works VAT return draft'], true)
  const withdrawn = await send()
  assert.deepEqual(withdrawn.blocks.map(b => [b.startMs, b.deleted]), [[nine, true]])
})

test('keeping an earlier correction private withdraws its influence on later matches', async t => {
  const config: SyncConfig = { ...PINE, cleanHours: true,
    projects: [{ id: 'annual', clientId: 'pine', name: 'Annual plan', code: 'AP', keywords: [] }] }
  const { r, nine, sync, titled, keep } = workday(t, config)
  for (const i of [0, 1, 2]) {
    const minute = i * 24 * 60
    titled(minute, minute + 20, 'Excel', 'Pine Works ledger')
    r.storage.db.prepare("update intervals set app_id='excel.exe'").run()
    if (i === 2) break
    const at = nine + i * 24 * HOUR
    r.clock.t = at + HOUR
    const row = r.storage.writeHour({ start_wall_ms: at, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(at))
    r.storage.correct(row.id, 'summary', 'Client: Pine Works · Project: Annual plan')
  }
  r.clock.t = nine + 5 * 24 * HOUR
  const send = () => sync.batch({ type: 'sync', config }, () => {})
  const first = await send()
  assert.deepEqual(first.blocks.map(b => b.projectId), ['annual', 'annual', 'annual'])
  await sync.batch({ type: 'sync-ack', blocks: first.blocks }, () => {})
  keep(0, 20)
  const update = await send()
  assert.deepEqual(update.blocks.map(b => [b.startMs, b.deleted, b.projectId]),
    [[nine, true, null], [nine + 48 * HOUR, false, null]])
})

test('an unnamed task stays here through release until its exact active windows are confirmed', async t => {
  const config: SyncConfig = { ...PINE, cleanHours: true,
    projects: [{ id: 'pay', clientId: 'pine', name: 'Pay run', code: 'PAY', keywords: ['payroll'] }] }
  const { r, nine, sync, titled, early } = workday(t, config)
  titled(0, 10, 'Excel', 'Payroll draft')
  titled(11, 24, 'Word', 'Payroll check')
  titled(24, 27, 'Word', 'Payroll doctor')
  titled(27, 38, 'Word', 'Payroll check')
  r.storage.db.prepare("update intervals set app_id=case when app_name='Excel' then 'excel.exe' else 'winword.exe' end").run()
  early()
  const run = () => sync.batch({ type: 'sync', config }, () => {})
  assert.deepEqual((await run()).blocks, [])
  const review = () => sync.days(dateOf(nine))![0]!.reviews
  const [item] = review()!
  assert.equal(review()!.length, 1)
  assert.equal(item!.activeMs, 23 * MIN)
  assert.equal(item!.clientId, null)
  assert.deepEqual(item!.options, ['pay'])
  assert.doesNotMatch(JSON.stringify(item), /draft|check|doctor|app_id|url/i)
  const choice = { startMs: nine, key: item!.key, projectId: 'pay' }
  assert.equal(sync.review({ ...choice, key: 'stale' }), false)
  assert.equal(sync.review({ ...choice, projectId: 'elsewhere' }), false)
  assert.deepEqual((await run()).blocks, [])
  assert.equal(sync.review(choice), true)
  const sent = await run()
  assert.deepEqual(sent.blocks.map(b => [b.startMs, b.endMs, b.projectId, b.attribution]),
    [[nine, nine + 10 * MIN, 'pay', 'corrected'], [nine + 11 * MIN, nine + 24 * MIN, 'pay', 'corrected']])
  assert.doesNotMatch(JSON.stringify(sent), /draft|check|doctor|app_id|url|key|options/i)
  await sync.batch({ type: 'sync-ack', blocks: sent.blocks }, () => {})
  assert.equal(sync.review({ ...choice, projectId: null }), true)
  const removed = await run()
  assert.deepEqual(removed.blocks.map(b => b.deleted), [true, true])
  assert.equal(review(), undefined)
  assert.equal(sync.review(choice), false)
})

test('two personal reviews teach only later identical named work and undo removes the lesson', async t => {
  const config: SyncConfig = { ...PINE, cleanHours: true,
    projects: ['annual', 'tax'].map(id => ({ id, clientId: 'pine', name: id, code: id, keywords: [] })) }
  const { r, nine, sync, titled } = workday(t, config)
  const work = 'Pine Works supplier payments'
  for (let i = 0; i < 5; i++) {
    const start = 1440 * i
    titled(start, start + 30, 'Excel', work)
    titled(start + 30, start + 45, 'Word', work + (i === 4 ? ' different' : ' draft'))
  }
  r.storage.db.prepare("update intervals set app_id=case when app_name='Excel' then 'excel.exe' else 'winword.exe' end").run()
  const run = () => sync.batch({ type: 'sync', config }, () => {})
  const choice = (i: number) => {
    const startMs = nine + 24 * HOUR * i
    const key = sync.days(dateOf(startMs))![0]!.reviews![0]!.key
    return { startMs, projectId: 'annual', key }
  }
  r.clock.t = nine + HOUR
  await run()
  assert.equal(sync.review(choice(0)), true)
  r.clock.t = nine + 49 * HOUR
  const second = choice(1)
  assert.equal(sync.review(second), true)
  r.clock.t = nine + 6 * 24 * HOUR
  const first = await run()
  assert.deepEqual(first.blocks.filter((_, i) => i % 2 === 0).map(b => [b.projectId, b.attribution]), [
    ['annual', 'corrected'], ['annual', 'corrected'], [null, 'auto'], ['annual', 'auto'], [null, 'auto'],
  ])
  await sync.batch({ type: 'sync-ack', blocks: first.blocks }, () => {})
  assert.equal(sync.review({ ...second, projectId: null }), true)
  const changed = await run()
  assert.deepEqual(changed.blocks.map(b => [b.groupStartMs, b.projectId]), [1, 1, 3, 3].map(i => [nine + i * 24 * HOUR, null]))
})

test('keeping a later recurrence private also withdraws an earlier lesson and revises other days', async t => {
  const config: SyncConfig = { ...PINE, cleanHours: true,
    projects: [{ id: 'annual', clientId: 'pine', name: 'Annual plan', code: 'AP', keywords: [] }] }
  const { r, nine, sync, titled } = workday(t, config)
  const work = 'Pine Works supplier payments'
  for (const i of [0, 1, 2]) titled(i * 1440, i * 1440 + 20, 'Excel', work)
  titled(180, 200, 'Excel', work)
  r.storage.db.prepare("update intervals set app_id='excel.exe'").run()
  const run = () => sync.batch({ type: 'sync', config }, () => {})
  r.clock.t = nine + HOUR
  await run()
  for (const i of [0, 1]) {
    const startMs = nine + i * 24 * HOUR
    r.clock.t = startMs + HOUR
    const row = sync.days(dateOf(startMs))![0]!.reviews![0]!
    assert.equal(sync.review({ startMs, key: row.key, projectId: 'annual' }), true)
  }
  r.clock.t = nine + 7 * 24 * HOUR
  const initial = await run()
  const learned = nine + 48 * HOUR
  assert.equal(initial.blocks.find(b => b.startMs === learned)?.projectId, 'annual')
  await sync.batch({ type: 'sync-ack', blocks: initial.blocks }, () => {})
  sync.keepItem({ startMs: nine + 180 * MIN, endMs: nine + 200 * MIN }, ['excel.exe\0' + work], true)
  const next = await run()
  assert.equal(next.blocks.find(b => b.startMs === learned)?.projectId, null)
  assert.equal(next.blocks.find(b => b.startMs === nine)?.deleted, true)
})

test('a growing task cannot be reviewed until its joining window has closed', async t => {
  const config: SyncConfig = { ...PINE, cleanHours: true,
    projects: [{ id: 'annual', clientId: 'pine', name: 'Annual plan', code: 'AP', keywords: [] }] }
  const { r, nine, sync, titled } = workday(t, config)
  titled(0, 10, 'Excel', 'Pine Works supplier payments')
  r.storage.db.prepare("update intervals set app_id='excel.exe'").run()
  await sync.batch({ type: 'sync', config }, () => {})
  const rows = () => sync.days(dateOf(nine))![0]!.reviews
  assert.equal(rows(), undefined)
  r.clock.t += 2 * MIN
  assert.equal(rows(), undefined)
  r.clock.t++
  const choice = { startMs: nine, projectId: 'annual', key: rows()![0]!.key }
  r.clock.t -= MIN
  assert.equal(sync.review(choice), false)
  r.clock.t += MIN
  assert.equal(sync.review(choice), true)
})
