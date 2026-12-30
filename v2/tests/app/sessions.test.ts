// A day read as sessions: cut where work stopped or turned to something else, never at the clock's hours.
process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sessionAt } from '../../app/renderer/src/screens/today/sessionAt.ts'
import { hourName, hourOf, hoursShown } from '../../app/renderer/src/screens/today/hoursShown.ts'
import { Reader } from '../../app/reader/queries.ts'
import { app as appDetail, appsView } from '../../app/reader/apps.ts'
import { label, sessions, sessionsWeek } from '../../app/reader/sessions.ts'
import { summaryFor } from '../../app/reader/sessionWords.ts'
import { month as monthView, monthApp } from '../../app/reader/month.ts'
import { kindOfWork, Projects, projectTitle } from '../../app/reader/work.ts'
import { siteName, withSiteNames } from '../../app/shared/sites.ts'
import { studyBlock } from '../../app/shared/study.ts'
import type { DaySessions, SessionDetail, SessionView } from '../../app/shared/sessions.ts'
import { AgentStore } from '../../capture/agents/store.ts'
import { handleControl, type ControlReply } from '../../capture/control.ts'
import type { Line } from '../../capture/protocol.ts'
import { DB_FILE } from '../../capture/store.ts'
import { page } from '../retrieval/support.ts'
import { HOUR, MIN, T0, rig } from '../storage/support.ts'
import { app, focus, line, resetSeq } from '../support/lines.ts'

const notes = app('com.example.notes', { name: 'Notes' })
const mail = app('com.example.mail', { name: 'Mail' })
const cursor = app('com.example.cursor', { name: 'Cursor' })
const chrome = app('com.google.Chrome', { name: 'Chrome' })
const DAY = '2026-10-16'

type Rig = ReturnType<typeof rig>
type Item = [ReturnType<typeof app>, string, number]

/** Windows in front from `at`, minutes each; the computer sleeps after the last. */
function work(r: Rig, at: number, items: Item[]): void {
  let t = T0 + at * MIN
  r.feed(line('power', { state: 'resume_user' }, t))
  for (const [a, title, mins] of items) {
    for (let m = 0; m < mins; m++) r.feed(focus(a, title, t + m * MIN, m === 0 ? 'app_changed' : 'reconcile'))
    t += mins * MIN
  }
  r.feed(line('power', { state: 'sleep' }, t))
}

async function read<T>(r: Rig, fn: (reader: Reader) => T): Promise<T> {
  r.storage.start()
  await r.storage.derivationSettled()
  r.store.flush()
  const db = new Database(path.join(r.dir, DB_FILE), { readonly: true })
  try {
    return fn(new Reader(db, () => r.clock.t))
  } finally {
    db.close()
  }
}

const dayOf = (reader: Reader) => sessions.sessions({ record: reader } as never, { q: 'sessions', date: DAY }) as DaySessions
const detailOf = (reader: Reader, s: SessionView) => sessions.session({ record: reader } as never, { q: 'session', start_ms: s.start_ms, end_ms: s.end_ms }) as SessionDetail
const at = (ms: number) => (ms - T0) / MIN
const H = 60

test('Today reports the latest gap of at least 24 hours and only marks days missed from midnight to midnight', t => {
  const r = rig()
  t.after(() => r.close())
  const reader = new Reader(r.store.database, () => T0 + 22 * HOUR)
  const day = (date = DAY) => sessions.sessions({ record: reader } as never, { q: 'sessions', date })
  const point = (wall_ms: number) => ({ wall_ms, mono_us: null, boot: null })
  const gap = (reason: 'service_down' | 'paused' | 'service_starting', start: number, end: number | null) =>
    r.store.writeGapNow({ reason, scope: 'all', run: null, start: point(start), detail: { clean_stop: true, measured: 'monotonic' } }, end === null ? null : point(end))
  gap('service_starting', T0 - 12 * 24 * HOUR, T0 - 10 * 24 * HOUR)
  gap('paused', T0 - 9 * 24 * HOUR, T0 - 7 * 24 * HOUR)
  gap('service_down', T0 - 144 * HOUR, T0 - 120 * HOUR - 1)
  r.store.writeGapNow({ reason: 'service_down', scope: 'all', run: null, start: point(T0 - 48 * HOUR), detail: null }, point(T0))
  assert.equal(day().downtime, null, 'a gap imported from another computer cannot prompt opening this one at login')
  gap('paused', T0 - 46 * HOUR, T0)
  gap('service_down', T0 - 44 * HOUR, T0)
  assert.equal(day().downtime, null, 'the whole shutdown was intentionally paused')
  assert.equal(day('2026-10-08').downtime, null)
  const start_ms = T0 - 100 * HOUR
  const end_ms = T0 - 20 * HOUR
  const id = gap('service_down', start_ms, null)
  assert.equal(day().downtime, null)
  r.store.setGapEndNow(id, point(end_ms))
  const token = day().downtime!.token
  assert.ok(token && !token.includes(String(end_ms)))
  const known = { start_ms, end_ms, token, uncertain: false }
  assert.deepEqual(day().downtime, known)
  assert.deepEqual(day('2026-10-13').downtime, known)
  assert.equal(day('2026-10-11').downtime, null)
  assert.equal(day('2026-10-15').downtime, null)
  // Back for more than a week: said no more, though the days it missed still say so.
  const later = new Reader(r.store.database, () => end_ms + 7 * 24 * HOUR)
  assert.equal(later.downtime(), null)
  assert.deepEqual(later.downtime('2026-10-13'), known)
  r.store.writeGapNow({ reason: 'service_down', scope: 'all', run: null, start: point(T0 - 4 * HOUR), detail: { clean_stop: false, uncertain: true } }, point(T0 + 20 * HOUR))
  gap('service_down', T0 + 21 * HOUR, T0 + 22 * HOUR)
  const latest = day().downtime!
  assert.notEqual(latest.token, token)
  assert.deepEqual(latest, { start_ms: T0 - 4 * HOUR, end_ms: T0 + 20 * HOUR, token: latest.token, uncertain: true })
  assert.deepEqual(day('2026-10-13').downtime, known)
})

test('the edge of deleted time is never presented as a restart or a shutdown', async t => {
  const r = rig()
  t.after(() => r.close())
  r.clock.t = T0 + 12 * HOUR
  const reader = new Reader(r.store.database, () => r.clock.t)
  const point = (wall_ms: number) => ({ wall_ms, mono_us: null, boot: null })
  r.store.writeGapNow({ reason: 'service_down', scope: 'all', run: null, start: point(T0 - 72 * HOUR), detail: { clean_stop: true } }, point(T0))
  assert.ok(reader.downtime())
  await r.storage.deleteRange(T0 - 6 * HOUR, T0 + HOUR).done
  assert.equal(reader.downtime(), null)
})

test('a hidden browser stretch cannot add minutes to a meeting in the volunteer preview', async t => {
  resetSeq()
  const r = rig()
  t.after(() => r.close())
  const zoom = app('us.zoom.xos', { name: 'Zoom' })
  work(r, 9 * H, [[zoom, 'Call', 40]])
  work(r, 11 * H, [[zoom, 'Call', 40], [chrome, 'Chrome', 12]])
  work(r, 19 * H, [[zoom, 'Recent call', 40]])
  r.clock.t = T0 + 20 * HOUR
  await read(r, record => {
    const day = sessions.sessions({ record } as never, { q: 'sessions', date: DAY, study: true }) as DaySessions
    assert.deepEqual(day.sessions.map(s => s.places.map(p => p.app.name)), [['Zoom'], ['Zoom'], ['Zoom']])
    assert.deepEqual(day.sessions.map(s => studyBlock(s, T0)), [{ day: 1, category: 'Meeting', seconds: 2400 }, null, null])
    assert.ok(dayOf(record).sessions.every(s => !('studyReady' in s)))
  })
})

test('calendar corrections follow a session across months without changing the recorded facts or totals', async () => {
  resetSeq()
  const r = rig()
  work(r, 10 * H, [[notes, 'Review notes', 30]])
  r.clock.t = T0 + 20 * HOUR
  await read(r, reader => {
    const original = dayOf(reader)
    const { start_ms, end_ms } = original.sessions[0]!
    const target = Date.parse('2026-09-21T09:00:00')
    const times = [{ recorded: { start_ms, end_ms }, start_ms: target, end_ms: target + HOUR }]
    const moved = sessionsWeek(reader, '2026-09-21', times).days[0]!
    assert.deepEqual(moved.sessions, [{ ...original.sessions[0]!, ...times[0]! }])
    assert.equal(moved.total_ms, 0)
    const source = sessionsWeek(reader, '2026-10-12', times).days[4]!
    assert.equal(source.sessions.length, 0)
    assert.equal(source.total_ms, 30 * MIN)
    assert.equal(monthView(reader, '2026-09', times).days[20]!.pieces[0]!.recordedStart, start_ms)
    assert.deepEqual(dayOf(reader), original)
    times[0]!.recorded.end_ms++
    assert.equal(sessionsWeek(reader, '2026-09-21', times).days[0]!.sessions.length, 0)
  })
  r.close()
})

function projects(r: Rig, names: string[]): void {
  const ran = (name: string, n: number) => {
    const key = `${name}-${n}`
    return [
      { t: 'session' as const, session: key, origin: 'interactive' as const, parent: null, client: null, dir: `/code/${name}`, branch: null, at: T0 },
      { t: 'turn' as const, key, session: key, dir: `/code/${name}`, branch: null, opener: 'user' as const, start: T0, replayed: false },
    ]
  }
  new AgentStore(r.store.database).apply('codex', names.flatMap((name) => [ran(name, 1), ran(name, 2)].flat()))
}

test('Today, Week and Month count past project turns once until the record changes', async t => {
  const r = rig()
  t.after(() => r.close())
  projects(r, ['orchard'])
  r.store.database.exec(`
    WITH RECURSIVE days(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM days WHERE n < 365)
    INSERT INTO agent_turns(agent, turn_key, session_id, project_dir, opened_by, start_wall_ms, last_activity_wall_ms, recorded_wall_ms)
      SELECT 'codex', 'past-' || n, 'orchard-1', '/code/orchard', 'user', ${T0}-n*86400000, ${T0}-n*86400000, ${T0} FROM days
  `)
  await read(r, reader => {
    const queries = t.mock.method(reader.db, 'prepare')
    const counts = () => queries.mock.calls.filter(c => /GROUP BY project_dir/i.test(c.arguments[0])).length
    dayOf(reader)
    sessionsWeek(reader, DAY)
    monthView(reader, DAY.slice(0, 7))
    assert.deepEqual(reader.agentProjects(), [{ dir: '/code/orchard', n: 367 }])
    assert.equal(counts(), 1)
    projects(r, ['meadow'])
    assert.equal(new Projects(reader).named('Meadow orders'), 'meadow')
    assert.equal(counts(), 2)
  })
})

test('a day’s total is all the time recorded, the same in Today, Week, Month and Apps, however its sessions round', async () => {
  resetSeq()
  const r = rig()
  for (const h of [9, 11, 13]) work(r, h * H, [[notes, 'Order list', 25.4]])
  // Too short to be listed.
  work(r, 15 * H, [[mail, 'Inbox', 1.5]])
  r.clock.t = T0 + 20 * HOUR
  const [day, week, month, apps] = await read(r, (x) => [dayOf(x), sessionsWeek(x, '2026-10-12'), monthView(x, '2026-10'), appsView(x, DAY, 1)] as const)
  assert.deepEqual(day.sessions.map((s) => s.ms! / 1000), [1524, 1524, 1524])
  const inDays = (days: readonly { date: string; total_ms: number }[]) => days.find((d) => d.date === DAY)!.total_ms / 1000
  assert.deepEqual([day.total_ms / 1000, inDays(week.days), inDays(month.days), apps.total_ms / 1000], [4662, 4662, 4662, 4662])
  r.close()
})

// Half an hour's work, Daylens stopped, then started again at noon: what the first helper last said, and what the next one finds.
const STOPPED: { name: string; before: 'sleep' | null; finds: { display: 'display_on' | 'display_off'; lock: 'locked' | 'unlocked'; away: boolean }; back: number }[] = [
  { name: 'it slept, and someone woke it', before: 'sleep', finds: { display: 'display_on', lock: 'unlocked', away: false }, back: 0 },
  { name: 'it slept after Daylens stopped, so nobody heard', before: null, finds: { display: 'display_on', lock: 'unlocked', away: false }, back: 0 },
  { name: 'it was left alone, awake, with the same window in front', before: null, finds: { display: 'display_on', lock: 'unlocked', away: true }, back: 20 },
  { name: 'it slept, and woke by itself with the screen on and nobody there', before: 'sleep', finds: { display: 'display_on', lock: 'unlocked', away: true }, back: 20 },
  { name: 'it slept, and woke by itself with the screen off', before: 'sleep', finds: { display: 'display_off', lock: 'unlocked', away: false }, back: 20 },
  { name: 'it slept, and woke locked', before: 'sleep', finds: { display: 'display_on', lock: 'locked', away: true }, back: 20 },
]
for (const platform of ['macos', 'windows'] as const) {
  for (const { name, before, finds, back } of STOPPED) {
    test(`time while Daylens was stopped is never work, and what follows is: ${name} (${platform})`, async () => {
      resetSeq()
      const r = rig()
      const say = (l: Line, run: string) => r.feed({ ...l, platform, run })
      const window = (from: number, mins: number, run: string) => {
        for (let m = 0; m < mins; m++) say(focus(notes, 'Order list', T0 + (from + m) * MIN, m === 0 ? 'snapshot' : 'reconcile'), run)
      }
      const input = (state: 'active' | 'idle', last: number, t: number, snapshot: boolean) => say(line('input', { state, last_input_wall_ms: T0 + last * MIN, threshold_s: 120, snapshot }, T0 + t * MIN), 'after')
      say(line('power', { state: 'display_on', snapshot: true }, T0 + 9 * HOUR), 'before')
      say(line('session', { state: 'unlocked', snapshot: true }, T0 + 9 * HOUR), 'before')
      window(9 * H, 30, 'before')
      if (before) say(line('power', { state: before }, T0 + (9 * H + 30) * MIN), 'before')
      r.clock.t = T0 + 12 * HOUR
      r.reopenNormalizer()
      say(line('power', { state: finds.display, snapshot: true }, T0 + 12 * HOUR), 'after')
      say(line('session', { state: finds.lock, snapshot: true }, T0 + 12 * HOUR), 'after')
      input(finds.away ? 'idle' : 'active', finds.away ? 9 * H + 29 : 12 * H, 12 * H, true)
      if (back) {
        window(12 * H, back, 'after')
        if (finds.display === 'display_off') say(line('power', { state: 'display_on' }, T0 + (12 * H + back) * MIN), 'after')
        if (finds.lock === 'locked') say(line('session', { state: 'unlocked', snapshot: false }, T0 + (12 * H + back) * MIN), 'after')
        input('active', 12 * H + back, 12 * H + back, false)
      }
      window(12 * H + back, 20, 'after')
      say(line('power', { state: 'sleep' }, T0 + (12 * H + back + 20) * MIN), 'after')
      r.clock.t = T0 + 16 * HOUR
      const day = await read(r, dayOf)
      // Both ends to the minute: the first half hour up to the last sign of someone, and twenty minutes from when they were back.
      const all = day.sessions.map((s) => [at(s.start_ms), Math.round(s.ms! / MIN)])
      assert.deepEqual(all[1], [12 * H + back, 20])
      assert.equal(all.length, 2)
      assert.equal(all[0]![0], 9 * H)
      assert.ok(all[0]![1]! >= 28 && all[0]![1]! <= 31, `${all[0]![1]} minutes before`)
      assert.equal(day.total_ms, day.sessions.reduce((n, s) => n + s.ms!, 0))
      r.close()
    })
  }
}

test('a session runs from its first minute to its last, over the hour, and a long break starts another', async () => {
  resetSeq()
  const r = rig()
  work(r, 8 * H + 30, [[notes, 'Order list', 80]])
  work(r, 10 * H, [[notes, 'Order list', 75]])
  work(r, 13 * H + 20, [[notes, 'Order list', 40]])
  r.clock.t = T0 + 16 * HOUR
  const day = await read(r, dayOf)
  assert.deepEqual(day.sessions.map((s) => [at(s.start_ms), at(s.end_ms), Math.round(s.ms! / MIN)]), [[510, 675, 155], [800, 840, 40]])
  assert.equal(Math.round(day.total_ms / MIN), 195)
  assert.deepEqual(day.sessions.map((s) => s.current), [false, false])
  r.close()
})

test('a few minutes on something else stay inside the session; turning to another project starts a new one', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['bakery-orders', 'flour-prices'])
  work(r, 9 * H, [
    [cursor, 'route.ts — bakery-orders', 40],
    [mail, 'Inbox', 5],
    [cursor, 'route.ts — bakery-orders', 30],
    [cursor, 'table.ts — flour-prices', 45],
  ])
  r.clock.t = T0 + 16 * HOUR
  const day = await read(r, dayOf)
  assert.deepEqual(day.sessions.map((s) => [at(s.start_ms), at(s.end_ms), s.work[0]!.name]), [[540, 615, 'Bakery orders'], [615, 660, 'Flour prices']])
  assert.notEqual(day.sessions[0]!.work[0]!.color, day.sessions[1]!.work[0]!.color)
  const week = await read(r, (reader) => sessionsWeek(reader, '2026-10-12'))
  assert.deepEqual(week.days.map((d) => d.sessions.length), [0, 0, 0, 0, 2, 0, 0])
  assert.deepEqual(week.work.map((w) => [w.name, Math.round(w.ms / MIN)]), [['Bakery orders', 70], ['Flour prices', 45], ['Email and messages', 5]])
  r.close()
})

test('reading between two spells of the same work is part of it', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['bakery-orders'])
  work(r, 9 * H, [[cursor, 'route.ts — bakery-orders', 40], [notes, 'Van sizes', 20], [cursor, 'route.ts — bakery-orders', 30]])
  r.clock.t = T0 + 16 * HOUR
  const day = await read(r, dayOf)
  assert.deepEqual(day.sessions.map((s) => [at(s.start_ms), at(s.end_ms)]), [[540, 630]])
  r.close()
})

test('a session has the words of the hour it filled most, and a person’s own words before any', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H + 30, [[notes, 'Order list', 85]])
  r.clock.t = T0 + 16 * HOUR
  await read(r, () => null)
  const wrote = (h: number, title: string, summary: string) => r.storage.writeHour({ start_wall_ms: T0 + h * HOUR, tz: 'Example/Town', status: 'written', title, summary }, r.storage.hourBasis(T0 + h * HOUR))
  const first = wrote(9, 'Started the orders', 'You opened the order list.')
  wrote(10, 'Saturday’s orders', 'You went through Saturday’s orders.')
  const only = async () => (await read(r, dayOf)).sessions[0]!
  const s = await only()
  assert.deepEqual([s.title, s.summary, at(s.hour_ms!), s.edited], ['Saturday’s orders', 'You opened the order list. You went through Saturday’s orders.', 600, false])
  r.storage.correct(first.id, 'title', 'Planned the delivery route')
  const own = await only()
  assert.deepEqual([own.title, own.summary, at(own.hour_ms!), own.edited], ['Planned the delivery route', 'You opened the order list. You went through Saturday’s orders.', 540, true])
  r.close()
})

test('a session says only what is true of its own start and end, and never how long things took', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H + 50, [[mail, 'Flour delivery', 36]])
  work(r, 10 * H + 45, [[notes, 'Order list', 10]])
  work(r, 13 * H, [[notes, 'Van sizes', 50]])
  work(r, 15 * H, [[notes, 'Cake boxes', 40]])
  r.clock.t = T0 + 17 * HOUR
  await read(r, () => null)
  const wrote = (h: number, title: string, summary: string) => r.storage.writeHour({ start_wall_ms: T0 + h * HOUR, tz: 'Example/Town', status: 'written', title, summary }, r.storage.hourBasis(T0 + h * HOUR))
  // Two sessions share this hour, so its words may be about either.
  wrote(10, 'Flour delivery and Saturday’s orders', 'You asked the mill about the flour at 11:47 AM and heard back at 11:50 AM.')
  wrote(13, 'Sizes for the new van', 'About 24 minutes of the hour went to the big van. You spent about 40 minutes on the van sizes, and about 10 minutes on the shelves. You wrote down the three that fit by 2:45 PM.')
  wrote(15, 'Unrecorded hour, a list in Notes', 'Daylens didn’t record this hour. You went through the cake boxes.')
  // A note of the person's own doesn't bring back a title that isn't theirs.
  r.storage.editHour(T0 + 15 * HOUR, undefined, 'Boxes for the Saturday cakes.')
  const day = await read(r, dayOf)
  assert.deepEqual(day.sessions.map((s) => [s.title, s.summary]), [
    ['Flour delivery', null],
    ['Order list', null],
    ['Sizes for the new van', 'You spent time on the van sizes, and on the shelves. You wrote down the three that fit by 2:45 PM.'],
    ['Cake boxes', 'Boxes for the Saturday cakes.'],
  ])
  // What the person wrote stands, whatever it says.
  r.storage.editHour(day.sessions[0]!.hour_ms!, 'Flour, sorted', 'Took 20 minutes. The mill rang at 3 PM.')
  assert.deepEqual((await read(r, dayOf)).sessions.map((s) => [s.title, s.summary])[0], ['Flour, sorted', 'Took 20 minutes. The mill rang at 3 PM.'])
  r.close()
})

test('no words of a session name a time outside its own start and end', () => {
  let seed = 7
  const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  const h12 = (m: number) => ((Math.floor(m / 60) + 11) % 12) + 1
  const mm = (m: number) => String(m % 60).padStart(2, '0')
  const half = (m: number) => (m < 720 ? 'AM' : 'PM')
  // Each way a time is written, with the minutes it names.
  const ways: ((a: number, b: number) => [string, number[]])[] = [
    (a) => [`You sent the invoice at ${h12(a)}:${mm(a)} ${half(a)}.`, [a]],
    (a) => [`By ${Math.floor(a / 60)}:${mm(a)}`.replace(/ (\d):/, ' 0$1:') + ', the order list was done.', [a]],
    (a) => [`Then you rang the mill around ${h12(a)} ${half(a).toLowerCase()[0]}.m. about the flour.`, [a - (a % 60)]],
    (a, b) => [`You went back to the van sizes at ${h12(a)}:${mm(a)} ${half(a)} and ${h12(b)}:${mm(b)} ${half(b)}.`, [a, b]],
    (a) => [`It was open from ${h12(a)} to ${h12(a + 60)} ${half(a + 60)}.`, [a - (a % 60)]],
    (a) => [`You waited for the mill until ${h12(a)}.`, [a - (a % 60)]],
    (a) => [`The mill rang at half past ${h12(a)}.`, [a - (a % 60) + 30]],
    () => ['You had the menu ready before noon.', [720]],
    () => ['You compared the flour prices.', []],
  ]
  let kept = 0
  for (let i = 0; i < 4000; i++) {
    const from = pick(1300)
    const to = from + 5 + pick(130)
    const near = () => Math.min(1379, Math.max(0, from - 90 + pick(to - from + 180)))
    const said = Array.from({ length: 1 + pick(3) }, () => ways[pick(ways.length)]!(near(), near()))
    const text = said.map(([t]) => t).join(' ')
    const midnight = new Date(T0).setHours(0, 0, 0, 0)
    const got = summaryFor(text, midnight + from * MIN, midnight + to * MIN)
    const says = (t: string) => got !== null && got.includes(t)
    for (const [t, times] of said) {
      const fits = times.every((x) => x >= from && x <= to)
      if (fits) kept += Number(says(t))
      else assert.ok(!says(t), `${from}-${to}: ${text} -> ${got}`)
    }
  }
  assert.ok(kept > 1000)
})

test('a sentence is only shown when it is true, whole, and about the person’s own work', () => {
  const at = (h: number, m = 0) => new Date(2030, 2, 4, h, m).getTime()
  const said = (text: string) => summaryFor(text, at(13), at(13, 50))
  for (const text of [
    'You sent the invoice at 3.', 'You baked from 9 to 11.', 'The mill rang at 3.30pm.', 'You rang the mill at three.',
    'You spent twelve minutes on the menu.', 'You spent 25min on the menu.', 'Most of the time went to the menu.', 'You worked on the van sizes all morning.',
    'You spent 25 minutes on the menu, 10 on prices and 5 on email.', 'You went through the orders for 25 minutes and the invoices for 10.', 'You spent 30 minutes of the hour on the menu and the rest on email.',
    'Codex kept working on the importer while you were away.', 'Daylens was not running for part of this.', 'A gap in the recording covers the first part.', 'Yesterday you rang the mill.',
  ]) assert.equal(said(text), null, text)
  for (const text of ['iOS build 14 went out. npm audit was clean.', 'You wrote the menu, e.g. the desserts.', 'You checked the U.S. order.', 'You answered about 12 emails.', 'You sent the list at 1:20 PM.', 'You rang the mill at half past one.', 'You read yesterday’s notes.']) assert.equal(said(text), text)
  // The clocks went forward an hour that morning.
  const tz = process.env.TZ
  process.env.TZ = 'America/New_York'
  try {
    const day = (h: number, m: number) => new Date(2030, 2, 10, h, m).getTime()
    assert.equal(summaryFor('You sent the invoice at 1:20 PM.', day(13, 0), day(13, 50)), 'You sent the invoice at 1:20 PM.')
  } finally {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  }
  // What leans on a sentence left out goes with it.
  assert.equal(said('You rang the mill at 3 PM. It was closed. You priced the flour.'), 'You priced the flour.')
})

test('an edit to a session keeps everything the person wrote', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H + 30, [[notes, 'Order list', 85]])
  work(r, 14 * H, [[mail, 'Flour delivery', 50]])
  r.clock.t = T0 + 16 * HOUR
  await read(r, () => null)
  const wrote = (h: number, title: string, summary: string) => r.storage.writeHour({ start_wall_ms: T0 + h * HOUR, tz: 'Example/Town', status: 'written', title, summary }, r.storage.hourBasis(T0 + h * HOUR))
  wrote(9, 'Started the orders', 'You opened the order list.')
  wrote(10, 'Saturday’s orders', 'You went through Saturday’s orders.')
  const [orders, flour] = (await read(r, dayOf)).sessions
  assert.equal(orders!.summary, 'You opened the order list. You went through Saturday’s orders.')

  // A new title alone leaves what both hours say.
  const renamed = r.storage.editHour(orders!.hour_ms!, 'Orders, checked', undefined)
  assert.deepEqual((await read(r, dayOf)).sessions.map((s) => [s.title, s.summary])[0], ['Orders, checked', orders!.summary])
  r.storage.undoHourEdit(orders!.hour_ms!, renamed)

  // Cut down to one hour's own sentence, which is no change to that hour.
  r.storage.editHour(orders!.hour_ms!, orders!.title, 'You went through Saturday’s orders.')
  // A note on a session nothing has been written about.
  r.storage.editHour(flour!.hour_ms!, flour!.title, 'Moved it to Friday.')
  const after = (await read(r, dayOf)).sessions
  assert.deepEqual(after.map((s) => [s.title, s.summary, s.edited]), [
    ['Saturday’s orders', 'You went through Saturday’s orders.', true],
    ['Flour delivery', 'Moved it to Friday.', true],
  ])
  assert.throws(() => r.storage.editHour(flour!.hour_ms!, 'Flour delivery', 'Moved it to Friday.'), /bad_correction/)
  r.close()
})

test('what is in front now is listed from its first moment after a break, and a moment that has passed is not', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H, [[notes, 'Order list', 50]])
  r.feed(line('power', { state: 'resume_user' }, T0 + 14 * HOUR))
  r.feed(focus(mail, 'Flour delivery', T0 + 14 * HOUR, 'app_changed'))
  r.feed(focus(mail, 'Flour delivery', T0 + 14 * HOUR + 30_000, 'reconcile'))
  r.clock.t = T0 + 14 * HOUR + 30_000
  assert.deepEqual((await read(r, dayOf)).sessions.map((s) => [s.title, s.current]), [['Order list', false], ['Flour delivery', true]])
  r.feed(line('power', { state: 'sleep' }, T0 + 14 * HOUR + 40_000))
  r.clock.t = T0 + 15 * HOUR
  assert.deepEqual((await read(r, dayOf)).sessions.map((s) => s.title), ['Order list'])
  r.close()
})

test('a link finds its session by its start, or by the hour it filled', () => {
  const day = [{ start_ms: 100, end_ms: 100 + HOUR }, { start_ms: 200 + HOUR, end_ms: 200 + 3 * HOUR }]
  assert.equal(sessionAt(day, 200 + HOUR), day[1])
  // The first page in an open session was removed, so it starts a little later.
  assert.equal(sessionAt(day, 150 + HOUR), day[1])
  assert.equal(sessionAt(day, 9 * HOUR), null)
})

test('pages opened while Daylens wasn’t running have a time and no length, and time nobody recorded is not listed', async () => {
  resetSeq()
  const r = rig()
  const visit = (m: number, title: string) => r.store.insertObservation({ ...page(T0 + m * MIN, `https://flour.example.com/${m}`, title), source: 'browser_history', kind: 'visit' })
  visit(3 * H, 'Alone at night')
  visit(6 * H + 5, 'Flour prices')
  visit(6 * H + 20, 'Market forecast')
  work(r, 9 * H, [[notes, 'Order list', 30]])
  r.clock.t = T0 + 9 * HOUR + 31 * MIN
  const day = await read(r, dayOf)
  assert.deepEqual(day.sessions.map((s) => [at(s.start_ms), at(s.end_ms), s.ms === null, s.title, s.current]), [[365, 380, true, 'Flour prices', false], [540, 570, false, 'Order list', true]])
  assert.equal(Math.round(day.total_ms / MIN), 30)
  r.close()
})

test('pages opened while Daylens wasn’t running are named by what most of them were, and say no more', async () => {
  resetSeq()
  const r = rig()
  const visit = (m: number, url: string, title: string) => r.store.insertObservation({ ...page(T0 + m * MIN, url, title), source: 'browser_history', kind: 'visit' })
  ;['Sourdough basics', 'Rye at home', 'Scoring a loaf'].forEach((t, i) => visit(6 * H + i * 5, `https://www.youtube.com/watch?v=${i}`, `${t} - YouTube`))
  visit(3 * H, 'https://mill.example.com/a', 'Page A')
  visit(3 * H + 10, 'https://mill.example.com/b', 'Page B')
  visit(9 * H, 'https://www.youtube.com/watch?v=9', 'Shaping rolls - YouTube')
  for (let i = 1; i < 6; i++) visit(9 * H + i * 6, `https://mail.google.com/mail/u/0/#inbox/${i}`, `Inbox (${i}) - baker@example.com - Gmail`)
  for (let i = 0; i < 4; i++) visit(12 * H + i * 5, `https://mill.example.com/prices?p=${i}`, 'Flour prices')
  ;['https://web.whatsapp.com/', 'https://mail.google.com/mail/u/0/', 'https://mill.example.com/'].forEach((u, i) => visit(15 * H + i * 5, u, `Page ${i}`))
  r.clock.t = T0 + 20 * HOUR
  await read(r, () => null)
  const wrote = (h: number, title: string, summary: string) => r.storage.writeHour({ start_wall_ms: T0 + h * HOUR, tz: 'Example/Town', status: 'written', title, summary }, r.storage.hourBasis(T0 + h * HOUR))
  wrote(3, 'Two mills compared', 'You looked at both mills for about 10 minutes.')
  wrote(6, 'Away from the computer', 'Daylens didn’t record this hour.')
  const day = await read(r, dayOf)
  assert.deepEqual(day.sessions.map((s) => [s.title, s.summary, s.ms]), [
    ['Two mills compared', 'You looked at both mills.', null],
    ['Sourdough basics and two more videos', null, null],
    ['Gmail', null, null],
    ['Flour prices', null, null],
    ['WhatsApp and Gmail', null, null],
  ])
  r.close()
})

test('pages opened while Daylens wasn’t running on one site say how many, videos by name, and the same again says more', async () => {
  resetSeq()
  const r = rig()
  const visit = (m: number, url: string, title: string) => r.store.insertObservation({ ...page(T0 + m * MIN, url, title), source: 'browser_history', kind: 'visit' })
  ;['Sourdough basics', 'Rye at home', 'Scoring a loaf'].forEach((t, i) => visit(6 * H + i * 5, `https://www.youtube.com/watch?v=${i}`, `${t} - YouTube`))
  ;[8, 16].forEach((i) => visit(6 * H + i, 'https://www.youtube.com/feed/subscriptions', 'Subscriptions - YouTube'))
  ;['Shaping rolls', 'Proofing baskets'].forEach((t, i) => visit(7 * H + i * 5, `https://www.youtube.com/watch?v=${i + 3}`, `${t} - YouTube`))
  ;['What I baked at 3 PM', 'What I baked at 4 PM'].forEach((t, i) => visit(9 * H + i * 10, `https://www.youtube.com/watch?v=${i + 5}`, `${t} - YouTube`))
  ;['Home / X', 'Flour news / X', 'Mill talk / X', 'Bakers on X / X'].forEach((t, i) => visit(12 * H + i * 10, `https://x.com/${i}`, t))
  ;['Rye news / X', 'Oats / X', 'Ovens / X', 'Mills / X'].forEach((t, i) => visit(13 * H + 30 + i * 10, `https://x.com/${i + 4}`, t))
  r.clock.t = T0 + 20 * HOUR
  const day = await read(r, dayOf)
  assert.deepEqual(day.sessions.map((s) => s.title), ['Sourdough basics and two more videos', 'Shaping rolls and another video', 'Two YouTube videos', 'Four pages on X', 'Four more pages on X'])
  r.close()
})

test('an open session lists its windows and pages under the work they were for', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['bakery-orders'])
  work(r, 9 * H, [[cursor, 'route.ts — bakery-orders', 40], [mail, 'Supplier price change', 6], [chrome, 'Flour prices – Google Docs', 8]])
  r.store.insertObservation(page(T0 + 9 * HOUR + 46 * MIN, 'https://docs.google.com/document/d/flour', 'Flour prices – Google Docs'))
  r.clock.t = T0 + 16 * HOUR
  const [s, groups] = await read(r, (reader) => {
    const s = dayOf(reader).sessions[0]!
    return [s, detailOf(reader, s).groups] as const
  })
  assert.deepEqual(groups.map((g) => [g.name, Math.round(g.ms / MIN), g.items.map((x) => [x.label, x.site])]), [
    ['Bakery orders', 48, [['route.ts — bakery-orders', null], ['Flour prices', 'docs.google.com']]],
    ['Email and messages', 6, [['Supplier price change', null]]],
  ])
  assert.deepEqual(groups.map((g) => [g.key, g.color]), s.work.map((w) => [w.key, w.color]))
  r.close()
})

const browsed = (r: Rig, m: number, url: string, title: string) => r.store.insertObservation({ ...page(T0 + m * MIN, url, title), source: 'browser_history', kind: 'visit' })

const items = (r: Rig) => read(r, (reader) => dayOf(reader).sessions.flatMap((s) => detailOf(reader, s).groups.flatMap((g) => g.items)).map((x) => [x.label, Math.round(x.ms / MIN)]))

test('time in a browser goes to the sites it was on, several pages of one together, and the browser never leads', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H, [[chrome, '', 60]])
  for (const [m, url, title] of [[32, 'https://resend.com/domains', 'Domains · Resend'], [38, 'https://resend.com/emails', 'Emails · Resend'], [42, 'https://www.youtube.com/watch?v=1', 'Scoring a loaf - YouTube']] as const) r.store.insertObservation(page(T0 + (9 * H + m) * MIN, url, title))
  r.clock.t = T0 + 16 * HOUR
  const [s, groups] = await read(r, (reader) => {
    const s = dayOf(reader).sessions[0]!
    return [s, detailOf(reader, s).groups] as const
  })
  // The browser's own 32 minutes are the longest.
  assert.deepEqual([s.title, s.places.map((p) => p.site)], ['Scoring a loaf', ['youtube.com', 'resend.com']])
  const rows = groups.flatMap((g) => g.items).map((x) => [x.label, Math.round(x.ms / MIN), x.pages.map((p) => [p.label, Math.round(p.ms / MIN)])])
  assert.deepEqual(rows, [['Resend', 10, [['Domains', 6], ['Emails', 4]]], ['Other pages', 32, []], ['Scoring a loaf', 18, []]])
  r.close()
})

test('pages nothing names come last, count in the total, and are never called by the browser’s name', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H, [[chrome, '', 40]])
  work(r, 12 * H, [[chrome, '', 40]])
  for (let i = 0; i < 14; i++) r.store.insertObservation(page(T0 + (12 * H + 20 + i) * MIN, `https://shop${i}.example/`, `Shop ${i}`))
  r.clock.t = T0 + 16 * HOUR
  const [day, groups, month] = await read(r, (reader) => {
    const day = dayOf(reader)
    return [day, detailOf(reader, day.sessions[1]!).groups, monthApp(reader, DAY.slice(0, 7), 'other pages')] as const
  })
  assert.deepEqual([day.sessions[0]!.title, day.sessions[0]!.places], ['Web', []])
  // The 20 minutes before the first page, and the pages past the twelfth.
  const last = groups[0]!.items.at(-1)!
  assert.deepEqual([last.label, Math.round(last.ms / MIN)], ['Other pages', 22])
  assert.equal(groups[0]!.items.reduce((n, x) => n + x.ms, 0), day.sessions[1]!.ms)
  assert.deepEqual(month.places.map((p) => [p.name, Math.round(p.ms / MIN)]), [['Other pages', 60]])
  r.close()
})

test('a page known only from history is listed with no time, whichever window was in front when it opened', async () => {
  resetSeq()
  const r = rig()
  const front = (from: number, minutes: number, window: string) => {
    for (let m = 0; m < minutes; m++) r.feed(focus(chrome, null, T0 + (from + m) * MIN, m ? 'reconcile' : 'window_changed', window))
  }
  r.feed(line('power', { state: 'resume_user' }, T0 + 9 * H * MIN))
  front(9 * H, 10, 'w1')
  front(9 * H + 10, 20, 'private')
  r.feed(line('power', { state: 'sleep' }, T0 + (9 * H + 30) * MIN))
  browsed(r, 9 * H + 1, 'https://mill.example/prices', 'Flour prices')
  // It reloads itself behind the private window.
  browsed(r, 9 * H + 15, 'https://mill.example/prices', 'Flour prices')
  r.clock.t = T0 + 16 * HOUR
  assert.deepEqual(await items(r), [['Flour prices', 0], ['Other pages', 30]])
  r.close()
})

test('a page known only from history is listed once, with the work the browser was in front for', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['larkspur-web', 'orchard-site'])
  work(r, 9 * H + 20, [[cursor, 'route.ts — larkspur-web', 20], [chrome, '', 10], [cursor, 'route.ts — larkspur-web', 15], [chrome, '', 10], [cursor, 'route.ts — larkspur-web', 15]])
  browsed(r, 9 * H + 45, 'https://mill.example/prices', 'Flour prices')
  r.clock.t = T0 + 16 * HOUR
  await read(r, () => null)
  r.storage.writeHour({ start_wall_ms: T0 + 9 * HOUR, tz: 'Example/Town', status: 'written', title: 'Orchard site menu', summary: 'You worked on the orchard site menu.' }, r.storage.hourBasis(T0 + 9 * HOUR))
  const groups = await read(r, (reader) => detailOf(reader, dayOf(reader).sessions[0]!).groups.map((g) => [g.name, g.items.map((x) => x.label)]))
  assert.deepEqual(groups, [['Larkspur web', ['route.ts — larkspur-web', 'Other pages']], ['Orchard site', ['Flour prices', 'Other pages']]])
  r.close()
})

test('a site removed or left out gives none of its time to another page, and takes none from the pages before it', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H, [[chrome, '', 30]])
  r.store.insertObservation(page(T0 + 9 * HOUR, 'https://mill.example/prices', 'Flour prices'))
  work(r, 12 * H, [[chrome, '', 30]])
  browsed(r, 12 * H, 'https://mill.example/prices', 'Flour prices')
  browsed(r, 12 * H + 5, 'https://ovens.example/', 'Ovens')
  r.storage.addExclusion({ match: 'site', value: 'bank.example', label: 'bank.example' })
  browsed(r, 12 * H + 20, 'https://bank.example/', 'Bank')
  r.clock.t = T0 + 16 * HOUR
  assert.deepEqual(await items(r), [['Flour prices', 30], ['Flour prices', 0], ['Ovens', 0], ['Other pages', 30]])
  await r.storage.deleteSite('ovens.example').done
  assert.deepEqual(await items(r), [['Flour prices', 30], ['Flour prices', 0], ['Other pages', 30]])
  r.close()
})

test('a card never says the work was in a browser', () => {
  const said = (text: string) => summaryFor(text, T0, T0 + HOUR)
  assert.equal(said('You read the flour prices in the browser, then wrote the order.'), 'You read the flour prices, then wrote the order.')
  assert.equal(said('You spent about 9 minutes in the browser. You wrote the order.'), 'You wrote the order.')
  for (const kept of ['You tested the checkout in Safari and Chrome.', 'You fixed a crash in Chrome.', 'You compared the page in the browser extension.']) assert.equal(said(kept), kept)
})

test('a page every site has gives a session its site’s name', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H, [[chrome, '', 20]])
  work(r, 12 * H, [[chrome, '', 20]])
  r.store.insertObservation(page(T0 + 9 * HOUR, 'https://x.com/home', 'Home / X'))
  r.store.insertObservation(page(T0 + 12 * HOUR, 'https://mail.google.com/mail/u/0/#inbox', 'Inbox (3) - baker@example.com - Gmail'))
  r.clock.t = T0 + 16 * HOUR
  assert.deepEqual((await read(r, dayOf)).sessions.map((s) => s.title), ['X', 'Gmail'])
  r.close()
})

test('a folder of worktrees is the project it holds, not a second one', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['larkspur-web', 'larkspur-worktrees/prices'])
  new AgentStore(r.store.database).apply('codex', [{ t: 'user', key: 'asked', session: 'larkspur-worktrees/prices-1', turn: null, act: 'prompt', basis: 'marked', at: T0 }])
  work(r, 9 * H, [[cursor, 'route.ts — larkspur-web', 40]])
  r.clock.t = T0 + 16 * HOUR
  const names = await read(r, (reader) => {
    const p = new Projects(reader, T0, T0 + 24 * HOUR)
    return [p.named('Larkspur prices'), p.named('Larkspur web'), p.prompted(T0, T0, HOUR)]
  })
  assert.deepEqual(names, [null, 'larkspur', 'larkspur'])
  r.close()
})

test('a worktrees folder’s name is a project’s only when it is no other’s, and what stands beside a removed worktree says whose it was', async () => {
  resetSeq()
  const r = rig()
  const named = (...dirs: string[]) => {
    projects(r, dirs)
    return read(r, (reader) => new Projects(reader, T0, T0 + HOUR))
  }
  const two = await named('larkspur-web', 'larkspur-api', 'larkspur-worktrees/prices')
  assert.deepEqual([two.named('larkspur web'), two.named('larkspur api')], ['larkspur-web', 'larkspur-api'])
  assert.deepEqual([two.folders('larkspur-web'), two.folders('larkspur-api')], [['larkspur-web'], ['larkspur-api']], 'a removed worktree that could be either’s is neither’s')
  r.close()
})

/** Folders with repositories, and how many turns of an agent each had. */
function repositories(t: TestContext, r: Rig): (turns: [dir: string, url: string | null, n: number][]) => Promise<Projects> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'daylens-one-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return (turns) => {
    const events = turns.flatMap(([name, url, n]) => {
      const dir = url ? path.join(root, name) : `/home/baker/code/${name}`
      if (url) {
        mkdirSync(path.join(dir, '.git'), { recursive: true })
        writeFileSync(path.join(dir, '.git', 'config'), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`)
      }
      return Array.from({ length: n }, (_, k) => [
        { t: 'session' as const, session: `${dir}${k}`, origin: 'interactive' as const, parent: null, client: null, dir, branch: null, at: T0 },
        { t: 'turn' as const, key: `${dir}${k}`, session: `${dir}${k}`, dir, branch: null, opener: 'user' as const, start: T0, replayed: false },
      ]).flat()
    })
    const agents = new AgentStore(r.store.database)
    r.store.database.exec('DELETE FROM agent_turns; DELETE FROM agent_sessions')
    agents.apply('codex', events)
    return read(r, (reader) => new Projects(reader, T0, T0 + HOUR))
  }
}

test('two folders of one repository are one project, by the address it is shared at', async (t) => {
  resetSeq()
  const r = rig()
  const seen = repositories(t, r)
  const p = await seen([['orders-site', 'https://git.example/bakery/orders.git', 4], ['orders-site-2', 'ssh://git@GIT.EXAMPLE:22/bakery/orders', 3], ['flour-prices', 'https://git.example/bakery/flour', 2], ['flour-notes', 'git@git.example:1234/app.git', 2], ['oven-times', 'git@git.example:5678/app.git', 2]])
  assert.deepEqual(['orders-site', 'orders-site-2', 'flour-prices', 'flour-notes', 'oven-times'].map((x) => p.named(x)), ['orders-site', 'orders-site', 'flour-prices', 'flour-notes', 'oven-times'])
  const a = 'https://git.example/one/site', b = 'https://git.example/two/site'
  for (const [x, y] of [[a, b], [b, a]] as const) {
    const q = await seen([[`${x === a ? 'here' : 'there'}/front-site`, x, 5], ['cake-shop', x, 1], [`${x === a ? 'there' : 'here'}/front-site`, y, 1], ['bread-blog', y, 9]])
    assert.deepEqual(['front-site', 'bread-blog'].map((n) => q.named(n)), ['front-site', 'bread-blog'], 'a name kept at two addresses joins neither')
  }
  r.close()
})

test('an origin can change, and different ports and local paths stay apart', async (t) => {
  const r = rig()
  t.after(() => r.close())
  const seen = repositories(t, r)
  const url = 'ssh://git@git.example:2222/bakery/orders'
  const pair = (a: string, b: string) => seen([['orders-site', a, 4], ['orders-copy', b, 3]])
  assert.equal((await pair(url, url)).named('orders copy'), 'orders-site')
  assert.equal((await pair(url, url.replace('2222', '3333'))).named('orders copy'), 'orders-copy')
  assert.equal((await pair('file:///repos/Orders.git', 'file:///repos/orders.git')).named('orders copy'), 'orders-copy')
})

test('two projects seen only in editor windows can be merged from either menu', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H, [[cursor, 'route.ts — larkspur-web', 40], [cursor, 'menu.ts — orchard-site', 40]])
  r.clock.t = T0 + 16 * HOUR
  const menus = await read(r, (reader) => dayOf(reader).sessions.flatMap((s) => detailOf(reader, s).groups.map((g) => g.project!.others.map((o) => o.name))))
  r.close()
  assert.deepEqual(menus, [['Orchard site'], ['Larkspur web']])
})

test('a failed deletion keeps project merges and splits', (t) => {
  const r = rig()
  t.after(() => r.close())
  r.storage.mergeProject(['orders-copy'], ['orders-site'])
  r.storage.splitProject('bread-blog', true)
  const flush = t.mock.method(r.store, 'flush', () => false)
  assert.throws(() => r.storage.deleteEverything(), /nothing was changed/)
  flush.mock.restore()
  assert.deepEqual(r.storage.getSetting('project_merges'), [{ from: ['orders-copy'], into: ['orders-site'] }])
  assert.deepEqual(r.storage.getSetting('project_splits'), ['bread-blog'])
})

test('two projects started from one kit can be separated, and stay so', async (t) => {
  resetSeq()
  const r = rig()
  const seen = repositories(t, r)
  const kit = 'https://git.example/kits/starter'
  const sites: [string, string, number][] = [['cake-shop', kit, 4], ['bread-blog', kit, 2], ['orchard-site', 'https://git.example/bakery/orchard', 1]]
  const names = (p: Projects) => ['cake-shop', 'bread-blog', 'orchard-site'].map((x) => p.named(x) ?? p.folders(x)[0])
  assert.deepEqual(names(await seen(sites)), ['cake-shop', 'cake-shop', 'orchard-site'])
  const send = (m: Record<string, unknown>) => handleControl(r.storage, { id: '1', ...m }, (reply) => assert.ok(reply.op === 'reply' && reply.ok))
  send({ op: 'split_project', folder: 'bread-blog', apart: true })
  assert.deepEqual(names(await seen(sites)), ['cake-shop', 'bread-blog', 'orchard-site'])
  assert.deepEqual(names(await seen([sites[0]!, ['bread-blog', kit, 9], sites[2]!])), ['cake-shop', 'bread-blog', 'orchard-site'], 'whichever is used more')
  send({ op: 'merge_project', from: ['bread-blog'], into: ['orchard-site'] })
  assert.deepEqual(names(await seen(sites)), ['cake-shop', 'orchard-site', 'orchard-site'])
  send({ op: 'merge_project', from: ['bread-blog'], into: null })
  assert.deepEqual(names(await seen(sites)), ['cake-shop', 'bread-blog', 'orchard-site'], 'merged and separated again, it is still its own')
  send({ op: 'split_project', folder: 'bread-blog', apart: false })
  assert.deepEqual(names(await seen(sites)), ['cake-shop', 'cake-shop', 'orchard-site'])
  r.close()
})

test('separating one of three folders leaves the other two together, whichever it is', async (t) => {
  resetSeq()
  const r = rig()
  const seen = repositories(t, r)
  const kit = 'https://git.example/kits/starter'
  const groups = async (turns: [string, string | null, number][], apart: string | null) => {
    r.storage.setSetting('project_splits', apart ? [apart] : [])
    const p = await seen(turns)
    const all = turns.map(([dir]) => (dir.includes('-worktrees') ? 'larkspur' : dir))
    const together = all.map((x) => p.folders(x)).filter((f) => f.length > 1)
    const alone = all.filter((x) => !together.flat().includes(x))
    return { groups: [...together.map((f) => f.join('+')), ...alone].sort(), offered: p.joined(all[0]!) }
  }
  const sites: [string, string | null, number][] = [['cake-shop', kit, 5], ['bread-blog', kit, 3], ['pie-stall', kit, 2]]
  assert.deepEqual(await groups(sites, null), { groups: ['cake-shop+bread-blog+pie-stall'], offered: ['cake-shop', 'bread-blog', 'pie-stall'] })
  assert.deepEqual((await groups(sites, 'cake-shop')).groups, ['bread-blog+pie-stall', 'cake-shop'])
  assert.deepEqual((await groups(sites, 'bread-blog')).groups, ['bread-blog', 'cake-shop+pie-stall'])
  const worktree: [string, string | null, number][] = [['front-site', kit, 5], ['larkspur-web', kit, 3], ['larkspur-worktrees/prices', null, 2]]
  assert.deepEqual((await groups(worktree, 'larkspur-web')).groups, ['front-site+larkspur', 'larkspur-web'])
  r.close()
})

test('a project only an editor names can be merged, separated, and merged into', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['larkspur-web'])
  work(r, 9 * H, [[cursor, 'old.ts — orchard-site-old', 40]])
  r.clock.t = T0 + 16 * HOUR
  const seen = () => read(r, (reader) => detailOf(reader, dayOf(reader).sessions[0]!).groups[0]!)
  const { folders, others } = (await seen()).project!
  assert.deepEqual([folders, others.map((o) => o.folders)], [['orchard-site-old'], [['larkspur-web']]])
  r.storage.mergeProject(folders, ['larkspur-web'])
  const merged = await seen()
  assert.deepEqual([merged.name, merged.project!.merged], ['Larkspur web', [{ name: 'Orchard site old', folders: ['orchard-site-old'] }]])
  r.storage.mergeProject(folders, null)
  r.storage.mergeProject(['larkspur-web'], ['orchard-site-old'])
  assert.deepEqual((await seen()).project!.folders, ['orchard-site-old'])
  r.close()
})

test('a project merged twice can still be separated after the middle folder leaves the record', async () => {
  resetSeq()
  const r = rig()
  work(r, 9 * H, [[cursor, 'old.ts — orchard-site-old', 40]])
  r.clock.t = T0 + 16 * HOUR
  r.storage.mergeProject(['orchard-site-old'], ['orchard-site'])
  r.storage.mergeProject(['orchard-site'], ['larkspur-web'])
  const group = await read(r, (reader) => detailOf(reader, dayOf(reader).sessions[0]!).groups[0]!)
  r.close()
  assert.deepEqual(group.project!.merged.map((p) => p.folders), [['orchard-site']])
})

test('an open session offers to separate each folder Daylens joined to the project', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['larkspur-web', 'larkspur-worktrees/prices'])
  work(r, 9 * H, [[cursor, 'route.ts — larkspur-web', 40]])
  r.clock.t = T0 + 16 * HOUR
  const seen = () => read(r, (reader) => detailOf(reader, dayOf(reader).sessions[0]!).groups.map((g) => [g.name, g.project!.joined]))
  assert.deepEqual(await seen(), [['Larkspur', [{ name: 'Larkspur web', folders: ['larkspur-web'] }]]])
  r.storage.splitProject('larkspur-web', true)
  assert.deepEqual(await seen(), [['Larkspur web', []]])
  r.close()
})

test('a repository named like its folder of worktrees keeps to itself', async (t) => {
  resetSeq()
  const r = rig()
  const p = await repositories(t, r)([['larkspur-worktrees/larkspur', 'https://git.example/bakery/larkspur', 2], ['larkspur-docs', 'https://git.example/bakery/docs', 3]])
  assert.deepEqual(['larkspur', 'larkspur docs'].map((x) => p.named(x)), ['larkspur', 'larkspur-docs'])
  r.close()
})

test('a merge holds when old days go and take the project’s other folder with them', async (t) => {
  resetSeq()
  const r = rig()
  const seen = repositories(t, r)
  const whole: [string, null, number][] = [['larkspur-web', null, 3], ['larkspur-worktrees/prices', null, 2], ['orchard-site', null, 4]]
  const larkspur = (await seen(whole)).folders('larkspur')
  assert.deepEqual(larkspur, ['larkspur-web', 'larkspur'])
  r.storage.mergeProject(larkspur, ['orchard-site'])
  assert.equal((await seen(whole)).named('larkspur web'), 'orchard-site')
  const later = await seen(whole.filter(([dir]) => !dir.includes('worktrees')))
  assert.deepEqual([later.named('larkspur web'), later.merged('orchard-site')], ['orchard-site', ['larkspur-web']])
  r.storage.mergeProject(['orchard-site'], ['larkspur-web'])
  assert.equal((await seen(whole.slice(0, 1).concat(whole.slice(2)))).named('orchard site'), 'larkspur-web', 'the last merge wins')
  r.storage.deleteEverything()
  await r.storage.deletionsSettled()
  assert.deepEqual([r.storage.getSetting('project_merges'), r.storage.getSetting('project_splits')], [[], []])
  r.close()
})

test('a merge holds when old days go and take the folder it went into with them', async (t) => {
  resetSeq()
  const r = rig()
  const seen = repositories(t, r)
  const orders = 'https://git.example/bakery/orders'
  for (const [gone, other] of [[['orders-site', orders, 5], ['orders-site-2', orders, 3]], [['larkspur-worktrees/prices', null, 5], ['larkspur-web', null, 3]]] as [string, string | null, number][][]) {
    const flour: [string, null, number] = ['flour-prices', null, 2]
    const whole = await seen([gone!, other!, flour])
    r.storage.mergeProject(['flour-prices'], whole.folders(whole.named(other![0])!))
    assert.equal((await seen([gone!, other!, flour])).named('flour prices'), whole.named(other![0]))
    const later = await seen([other!, flour])
    assert.deepEqual([later.named('flour prices'), later.merged(other![0])], [other![0], ['flour-prices']])
  }
  r.close()
})

test('what a person separates or merges the other way stays so when a folder that was gone is used again', async (t) => {
  resetSeq()
  const r = rig()
  const seen = repositories(t, r)
  const whole: [string, null, number][] = [['larkspur-web', null, 3], ['larkspur-worktrees/prices', null, 2], ['orchard-site', null, 4]]
  const fewer = whole.filter(([dir]) => !dir.includes('worktrees'))
  r.storage.mergeProject((await seen(whole)).folders('larkspur'), ['orchard-site'])
  let later = await seen(fewer)
  r.storage.mergeProject(later.folders(later.merged('orchard-site')[0]!), null)
  assert.equal((await seen(whole)).named('larkspur web'), 'larkspur')
  r.storage.mergeProject((await seen(whole)).folders('larkspur'), ['orchard-site'])
  later = await seen(fewer)
  r.storage.mergeProject(later.folders('orchard-site'), later.folders('larkspur-web'))
  const back = await seen(whole)
  assert.deepEqual(['orchard site', 'larkspur web'].map((x) => back.named(x)), ['larkspur', 'larkspur'])
  r.close()
})

test('projects a person merges stay one, under one name and colour, until they separate them', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['larkspur-web', 'larkspur-web', 'orchard-site', 'orchard-site-old'])
  work(r, 9 * H, [[cursor, 'route.ts — larkspur-web', 40], [cursor, 'menu.ts — orchard-site', 40], [cursor, 'old.ts — orchard-site-old', 40]])
  r.clock.t = T0 + 16 * HOUR
  const seen = () => read(r, (reader) => {
    const day = dayOf(reader)
    const groups = day.sessions.flatMap((s) => detailOf(reader, s).groups)
    return { sessions: day.sessions.map((s) => s.work.map((w) => w.name)), colors: new Set(groups.map((g) => g.color)).size, project: groups.at(-1)!.project! }
  })
  const before = await seen()
  assert.deepEqual([before.sessions.flat(), before.colors], [['Larkspur web', 'Orchard site', 'Orchard site old'], 3])
  assert.ok(before.project.others.some((o) => o.name === 'Orchard site'))
  const replies: ControlReply[] = []
  handleControl(r.storage, { op: 'merge_project', id: '1', from: ['orchard-site-old'], into: ['orchard-site'] }, (m) => replies.push(m))
  const merged = await seen()
  assert.deepEqual([merged.sessions, merged.colors], [[['Larkspur web'], ['Orchard site']], 2])
  assert.deepEqual(merged.project.merged, [{ name: 'Orchard site old', folders: ['orchard-site-old'] }])
  handleControl(r.storage, { op: 'merge_project', id: '2', from: ['orchard-site'], into: ['larkspur-web'] }, (m) => replies.push(m))
  const together = await seen()
  assert.deepEqual(together.sessions, [['Larkspur web']])
  assert.deepEqual(together.project.merged.map((p) => p.name), ['Orchard site'], 'separate the whole project, keeping its earlier merge intact')
  r.storage.mergeProject(together.project.merged[0]!.folders, null)
  assert.deepEqual(await seen(), merged)
  r.storage.mergeProject(together.project.merged[0]!.folders, together.project.folders)
  assert.deepEqual(await seen(), together)
  handleControl(r.storage, { op: 'merge_project', id: '3', from: ['orchard-site'], into: null }, (m) => replies.push(m))
  handleControl(r.storage, { op: 'merge_project', id: '4', from: ['orchard-site-old'], into: null }, (m) => replies.push(m))
  assert.deepEqual(await seen(), before)
  assert.ok(replies.every((m) => m.op === 'reply' && m.ok))
  r.close()
})

test('a moment’s project is that of the prompt sent nearest to it, within reach', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['larkspur-web', 'kiln-notes'])
  const sent = (name: string, m: number) => ({ t: 'user' as const, key: `at-${m}`, session: `${name}-1`, turn: null, act: 'prompt' as const, basis: 'marked' as const, at: T0 + m * MIN })
  new AgentStore(r.store.database).apply('codex', [sent('larkspur-web', 60), sent('kiln-notes', 80), sent('larkspur-web', 200)])
  const near = await read(r, (reader) => {
    const p = new Projects(reader, T0, T0 + 24 * HOUR)
    return [[40, 49], [40, 55], [62, 65], [72, 75], [66, 74], [55, 85], [85, 90], [91, 189], [205, 206]].map(([from, to]) => p.prompted(T0 + from! * MIN, T0 + to! * MIN, 10 * MIN))
  })
  // Of two as near, or two inside it, the later one.
  assert.deepEqual(near, [null, 'larkspur-web', 'larkspur-web', 'kiln-notes', 'kiln-notes', 'kiln-notes', 'kiln-notes', null, 'larkspur-web'])
  r.close()
})

test('a site goes by its name in words about it, and an address stays one', () => {
  assert.equal(withSiteNames('WhatsApp and mail.google.com'), 'WhatsApp and Gmail')
  assert.equal(withSiteNames('You read www.youtube.com, then mill.example.com.'), 'You read YouTube, then mill.example.com.')
  for (const kept of ['Wrote to baker@mail.google.com', 'https://mail.google.com/mail', 'youtube.com/watch']) assert.equal(withSiteNames(kept), kept)
})

test('a page or window is named without its site’s or app’s own name', () => {
  const named = (title: string, site: string | null, app_name = 'Chrome') => label({ title, site, app_name })
  assert.equal(named('Q2 budget – Google Sheets', 'docs.google.com'), 'Q2 budget')
  assert.equal(named('(3) Flour prices | Mill Lane', 'milllane.example'), 'Flour prices')
  assert.equal(named('Order list - Notes', null, 'Notes'), 'Order list')
  assert.equal(named('Bread – a short history', 'baking.example'), 'Bread – a short history')
  assert.equal(named('Home / X', 'x.com'), 'Home')
  assert.equal(named('', 'baking.example'), 'Baking')
  assert.equal(named('baking.example', 'baking.example'), 'Baking', 'a page with no title comes with its address')
})

test('a site nobody has a name for shows its own name in words, and a known one its known name', () => {
  assert.deepEqual(
    ['example-movies.com', 'www.mill_lane.example', 'shop.bakery.co.uk', 'kra.go.ke', 'mill-lane.github.io', 'oven.vercel.app', 'mail.google.com', 'localhost', '127.0.0.1', 'intranet', 'xn--bcher-kva.example'].map((h) => siteName(h)),
    ['Example Movies', 'Mill Lane', 'Bakery', 'Kra', 'Mill Lane', 'Oven', 'Gmail', 'localhost', '127.0.0.1', 'intranet', 'xn--bcher-kva.example'],
  )
  assert.deepEqual(['movieboxwatch.com', 'moviebox.example', 'moviebox-fans.example'].map((h) => siteName(h)), ['MovieBox', 'MovieBox', 'Moviebox Fans'])
  assert.deepEqual(['learn.chatgpt.com', 'gist.github.com', 'github.github.io'].map((h) => siteName(h)), ['ChatGPT', 'GitHub', 'Github'])
})

test('the Apps screen names a page the way a session does', async () => {
  resetSeq()
  const r = rig()
  r.feed(focus(chrome, 'Flour prices – Google Docs', T0 + 9 * HOUR, 'app_changed'))
  r.store.insertObservation(page(T0 + 9 * HOUR, 'https://docs.google.com/document/d/flour', 'Flour prices – Google Docs'))
  for (let m = 1; m < 10; m++) r.feed(focus(chrome, 'Flour prices – Google Docs', T0 + 9 * HOUR + m * MIN))
  r.feed(line('power', { state: 'sleep' }, T0 + 9 * HOUR + 10 * MIN))
  r.clock.t = T0 + 16 * HOUR
  const detail = await read(r, (reader) => appDetail(reader, 'com.google.Chrome', DAY, 1))
  assert.deepEqual(detail!.sources.map((s) => [s.label, s.title]), [['Flour prices', 'Flour prices – Google Docs']])
  r.close()
})

test('apps and sites are told apart by the kind of work they are for', () => {
  const kind = (app_name: string, site: string | null = null) => kindOfWork({ app_id: `com.example.${app_name}`, app_name, site })
  assert.deepEqual([kind('Cursor'), kind('\u200eWhatsApp'), kind('Code.exe'), kind('Chrome', 'docs.google.com'), kind('Chrome', 'claude.ai'), kind('Chrome', 'baking.example'), kind('Oven Timer')], ['code', 'messages', 'code', 'documents', 'ai', 'web', 'other'])
  assert.deepEqual([projectTitle('larkspur-web'), projectTitle('HarborStudio')], ['Larkspur web', 'HarborStudio'])
})

test('the ribbon and the week draw 8 to 6, and further when there was work outside them', () => {
  const day = new Date(2026, 9, 16).getTime()
  const s = (from: number, to: number) => ({ start_ms: day + from * HOUR, end_ms: day + to * HOUR })
  assert.deepEqual(hoursShown([]), { from: 8, to: 18 })
  assert.deepEqual(hoursShown([s(9, 17)]), { from: 8, to: 18 })
  assert.deepEqual(hoursShown([s(6.5, 9), s(17, 18.2)]), { from: 6, to: 19 })
  assert.deepEqual(hoursShown([s(22.5, 24)]), { from: 8, to: 24 })
  assert.deepEqual([hourOf(day + 9.5 * HOUR, day), hourOf(day + 24 * HOUR, day)], [9.5, 24])
  assert.deepEqual([hourName(8), hourName(12), hourName(18)], ['8 AM', 'Noon', '6 PM'])
})

const monthOf = (reader: Reader) => monthView(reader, DAY.slice(0, 7))

test('the same work has the same colour in Today, Week, Month and an open session, whatever else is on the screen', async () => {
  resetSeq()
  const r = rig()
  const names = ['larkspur-web', 'kiln-notes', 'orchard-site', 'bread-blog', 'oven-times', 'flour-prices', 'cake-shop']
  projects(r, names)
  // Documents leads its own day; the week and the month have more of everything else.
  work(r, 9 * H, [[notes, 'Order list', 60], [mail, 'Inbox', 10]])
  for (const [i, name] of names.entries()) work(r, (24 * (i < 2 ? i + 1 : i - 9) + 9) * H, [[cursor, `plans.ts — ${name}`, 90], [chrome, 'Oven parts', 20], [notes, 'Order list', 40]])
  r.clock.t = T0 + 70 * HOUR
  const shown = await read(r, (reader) => {
    const week = sessionsWeek(reader, '2026-10-12')
    const month = monthOf(reader)
    const days = month.days.filter((d) => d.total_ms > 0).map((d) => sessions.sessions({ record: reader } as never, { q: 'sessions', date: d.date }) as DaySessions)
    return [week.work, week.days.flatMap((d) => d.sessions.flatMap((s) => s.work)), month.work, days.flatMap((d) => d.sessions.flatMap((s) => [...s.work, ...detailOf(reader, s).groups]))]
  })
  const colors = Map.groupBy(shown.flat(), (w) => w.name)
  for (const name of ['Documents', ...names.map(projectTitle)]) assert.ok(shown[2]!.some((w) => w.name === name), name)
  for (const [name, of] of colors) assert.equal(new Set(of.map((w) => w.color)).size, 1, `${name} is ${[...new Set(of.map((w) => w.color))]}`)
  assert.equal(colors.get('Documents')![0]!.color, 3)
  r.close()
})

test('a month’s folders, bars and key have the colours Today and Week give the same work', async () => {
  resetSeq()
  const r = rig()
  projects(r, ['larkspur-web', 'kiln-notes'])
  work(r, 9 * H, [[cursor, 'plans.ts — larkspur-web', 90], [mail, 'Inbox', 30]])
  work(r, 33 * H, [[cursor, 'glaze.md — kiln-notes', 60]])
  r.clock.t = T0 + 40 * HOUR
  const [day, week, month] = await read(r, (reader) => [dayOf(reader), sessionsWeek(reader, '2026-10-12'), monthOf(reader)] as const)
  const [first, second] = month.days.filter((d) => d.total_ms > 0)
  const color = (name: string) => week.work.find((w) => w.name === name)!.color
  assert.notEqual(color('Larkspur web'), color('Kiln notes'))
  assert.deepEqual([first!.color, second!.color], [color('Larkspur web'), color('Kiln notes')])
  assert.equal(first!.color, day.sessions[0]!.work[0]!.color)
  assert.deepEqual(first!.pieces.map((p) => [p.title, p.start_ms, p.color]), day.sessions.map((s) => [s.title, s.start_ms, s.work[0]!.color]))
  assert.deepEqual(first!.work.map((w) => [w.color, Math.round(w.ms / MIN)]), [[color('Larkspur web'), 90], [0, 30]])
  assert.deepEqual(month.work, week.work)
  r.close()
})

test('in a month a browser is the sites it was on, by name, and one name is one place', async () => {
  resetSeq()
  const r = rig()
  const claude = app('com.anthropic.claudefordesktop', { name: 'Claude' })
  const visit = (from: number, url: string, title: string, mins: number) => {
    r.feed(focus(chrome, `${title} - Google Chrome`, T0 + from * MIN, 'app_changed'))
    r.store.insertObservation(page(T0 + from * MIN, url, title))
    for (let m = 1; m <= mins; m++) r.feed(focus(chrome, `${title} - Google Chrome`, T0 + (from + m) * MIN - (m === mins ? 1000 : 0), 'reconcile'))
  }
  visit(9 * H, 'https://www.youtube.com/watch?v=1', 'Scoring a loaf - YouTube', 30)
  visit(9 * H + 30, 'https://www.youtube.com/watch?v=2', 'Shaping a loaf - YouTube', 10)
  visit(9 * H + 40, 'https://claude.ai/chat/1', 'Bread plan - Claude', 15)
  work(r, 9 * H + 55, [[claude, 'Bread plan', 20]])
  work(r, 12 * H, [[chrome, '', 5]])
  r.clock.t = T0 + 16 * HOUR
  const [month, youtube] = await read(r, (reader) => [monthOf(reader), monthApp(reader, DAY.slice(0, 7), 'youtube')] as const)
  assert.deepEqual(month.apps.map((a) => [a.name, a.app_id, a.site, Math.round(a.ms / MIN)]), [
    ['YouTube', null, 'youtube.com', 40],
    ['Claude', claude.app_id, null, 35],
    ['Other pages', null, null, 5],
  ])
  assert.equal(month.apps.reduce((n, a) => n + a.ms, 0), month.total_ms)
  assert.deepEqual(youtube.places.map((p) => [p.name, Math.round(p.ms / MIN)]), [['Scoring a loaf', 30], ['Shaping a loaf', 10]])
  r.close()
})
