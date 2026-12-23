// A day read as sessions: cut where work stopped or turned to something else, never at the clock's hours.
process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import path from 'node:path'
import { sessionAt } from '../../app/renderer/src/screens/today/sessionAt.ts'
import { hourName, hourOf, hoursShown } from '../../app/renderer/src/screens/today/hoursShown.ts'
import { Reader } from '../../app/reader/queries.ts'
import { app as appDetail, appsView } from '../../app/reader/apps.ts'
import { label, sessions, sessionsWeek } from '../../app/reader/sessions.ts'
import { today } from '../../app/reader/today.ts'
import { kindOfWork, projectTitle } from '../../app/reader/work.ts'
import type { DaySessions, SessionDetail, SessionView } from '../../app/shared/sessions.ts'
import type { MonthView } from '../../app/shared/today.ts'
import { AgentStore } from '../../capture/agents/store.ts'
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

test('a day’s total is all the time recorded, the same in Today, Week, Month and Apps, however its sessions round', async () => {
  resetSeq()
  const r = rig()
  for (const h of [9, 11, 13]) work(r, h * H, [[notes, 'Order list', 25.4]])
  // Too short to be listed.
  work(r, 15 * H, [[mail, 'Inbox', 1.5]])
  r.clock.t = T0 + 20 * HOUR
  const [day, week, month, apps] = await read(r, (x) => [dayOf(x), sessionsWeek(x, '2026-10-12'), today.month({ record: x } as never, { q: 'month', month: '2026-10' }) as MonthView, appsView(x, DAY, 1)] as const)
  assert.deepEqual(day.sessions.map((s) => s.ms! / 1000), [1524, 1524, 1524])
  const inDays = (days: readonly { date: string; total_ms: number }[]) => days.find((d) => d.date === DAY)!.total_ms / 1000
  assert.deepEqual([day.total_ms / 1000, inDays(week.days), inDays(month.days), apps.total_ms / 1000], [4662, 4662, 4662, 4662])
  r.close()
})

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

test('a page or window is named without its site’s or app’s own name', () => {
  const named = (title: string, site: string | null, app_name = 'Chrome') => label({ title, site, app_name })
  assert.equal(named('Q2 budget – Google Sheets', 'docs.google.com'), 'Q2 budget')
  assert.equal(named('(3) Flour prices | Mill Lane', 'milllane.example'), 'Flour prices')
  assert.equal(named('Order list - Notes', null, 'Notes'), 'Order list')
  assert.equal(named('Bread – a short history', 'baking.example'), 'Bread – a short history')
  assert.equal(named('', 'baking.example'), 'baking.example')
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
  const kind = (app_name: string, site: string | null = null) => kindOfWork({ app_name, site })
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
