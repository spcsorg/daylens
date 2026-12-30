// The interface's reader: what a screen shows follows the same privacy rules as the engine's own readers.
process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import path from 'node:path'
import * as apps from '../../app/reader/apps.ts'
import { month, monthApp } from '../../app/reader/month.ts'
import { Reader } from '../../app/reader/queries.ts'
import * as today from '../../app/reader/today.ts'
import { openReadOnly, Reader as RetrievalReader } from '../../retrieval/reader.ts'
import { search } from '../../retrieval/search.ts'
import { handleControl, type ControlReply } from '../../capture/control.ts'
import { DB_FILE } from '../../capture/store.ts'
import { AgentStore } from '../../capture/agents/store.ts'
import type { AgentRecord } from '../../capture/agents/types.ts'
import { app, focus, line, resetSeq } from '../support/lines.ts'
import { HOUR, MIN, T0, rig } from '../storage/support.ts'
import { page } from '../retrieval/support.ts'
import { dayRows } from '../../app/renderer/src/screens/today/rows.ts'

const notes = app('com.example.notes', { name: 'Notes' })
const sheets = app('com.example.sheets', { name: 'Sheets' })
const DAY = '2026-10-16'

function work(r: ReturnType<typeof rig>, from: number, items: [ReturnType<typeof app>, string, number][]): number {
  let t = from
  for (const [a, title, mins] of items) {
    r.feed(focus(a, title, t))
    r.feed(focus(a, title, t + mins * MIN - 1000, 'reconcile'))
    t += mins * MIN
  }
  return t
}

function readOnly(r: ReturnType<typeof rig>): { reader: Reader; db: Database.Database } {
  r.store.flush()
  const db = new Database(path.join(r.dir, DB_FILE), { readonly: true })
  return { reader: new Reader(db, () => r.clock.t), db }
}

test('a day shows each hour as recorded facts: its apps, longest first, and its window titles', async () => {
  resetSeq()
  const r = rig()
  const end = work(r, T0 + 9 * HOUR, [
    [notes, 'Order list', 40],
    [sheets, 'Flour costs', 20],
    [sheets, 'Flour costs', 30],
  ])
  r.clock.t = end + 5 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const day = reader.day(DAY)
  assert.deepEqual(
    day.hours.map((h) => h.start_ms),
    [T0 + 9 * HOUR, T0 + 10 * HOUR],
  )
  assert.deepEqual(
    day.hours[0]!.facts.apps.map((a) => a.name),
    ['Notes', 'Sheets'],
  )
  assert.deepEqual(day.hours[0]!.facts.titles, ['Order list', 'Flour costs'])
  assert.equal(day.hours[1]!.current, true)
  db.close()
  r.close()
})

test('a month gives each day its apps and sites, and each its pages or windows, longest first', async () => {
  resetSeq()
  const r = rig()
  const chrome = app('com.google.Chrome', { name: 'Chrome' })
  const locked = app('com.apple.loginwindow', { name: 'loginwindow' })
  const start = T0 + 9 * HOUR
  const browsing = work(r, start, [
    [sheets, 'Flour costs', 20],
    [sheets, 'Order list', 25],
    [sheets, 'Flour costs', 10],
  ])
  r.feed(focus(chrome, 'Flour prices - Mill', browsing, 'app_changed'))
  r.store.insertObservation(page(browsing, 'https://mill.example/prices', 'Flour prices'))
  for (let m = 1; m < 15; m++) r.feed(focus(chrome, 'Flour prices - Mill', browsing + m * MIN, 'reconcile'))
  work(r, browsing + 15 * MIN, [[locked, '', 5]])
  const next = start + 24 * HOUR
  const end = work(r, next, [[notes, 'Order list', 30], [sheets, 'Flour costs', 5], [locked, '', 5]])
  r.clock.t = end + HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const view = month(reader, '2026-10')
  const mins = (xs: { name: string; ms: number }[]) => xs.map((x) => [x.name, Math.round(x.ms / MIN)])
  assert.deepEqual(view.days.filter((d) => d.apps.length > 0).map((d) => [d.date, d.apps.map((a) => [a.id, Math.round(a.ms / MIN)])]), [
    [DAY, [['sheets', 55], ['mill.example', 15]]],
    ['2026-10-17', [['notes', 30], ['sheets', 5]]],
  ])
  const sheet = monthApp(reader, '2026-10', 'sheets')
  assert.deepEqual(mins(sheet.places), [['Flour costs', 35], ['Order list', 25]])
  assert.deepEqual(mins(monthApp(reader, '2026-10', 'mill.example').places), [['Flour prices', 15]])
  assert.deepEqual(monthApp(reader, '2026-09', 'sheets').places, [])
  db.close()
  r.close()
})

test('no system process counts as an app in a month, on macOS or Windows', async () => {
  resetSeq()
  const r = rig()
  const system = ['com.apple.loginwindow', 'com.apple.AccessibilityUIServer', 'com.apple.AuthKitUI.AKAuthorizationRemoteViewService', 'com.apple.CoreServices.KeyboardAccessAgent', 'com.apple.quicklook.QuickLookUIService', 'com.apple.UserNotificationCenter', 'com.apple.WindowManager', 'com.apple.ScreenSaver.Engine', 'C:\\Windows\\SystemApps\\Microsoft.LockApp_cw5n1h2txyewy\\LockApp.exe', 'C:\\Windows\\SystemApps\\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\\SearchHost.exe', 'C:\\Windows\\SystemApps\\ShellExperienceHost_cw5n1h2txyewy\\ShellExperienceHost.exe', 'C:\\Windows\\SystemApps\\Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy\\StartMenuExperienceHost.exe', 'C:\\Windows\\SystemApps\\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\\TextInputHost.exe', 'C:\\Windows\\SystemApps\\Microsoft.Windows.Search_cw5n1h2txyewy\\SearchApp.exe']
  const end = work(r, T0 + 9 * HOUR, [[notes, 'Order list', 10], ...system.map((id): [ReturnType<typeof app>, string, number] => [app(id, { name: id }), 'Window', 5])])
  r.clock.t = end + HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const view = month(reader, '2026-10')
  assert.deepEqual(view.apps.map((a) => a.name), ['Notes'])
  assert.deepEqual(view.days.flatMap((d) => d.apps.map((a) => a.id)), ['notes'])
  assert.equal(Math.round(view.total_ms / MIN), 10)
  db.close()
  r.close()
})

test('the system’s own windows, a password prompt or the lock screen, are in no list, total or packet', async () => {
  resetSeq()
  const r = rig()
  const prompt = app('com.apple.SecurityAgent', { name: 'SecurityAgent' })
  const end = work(r, T0 + 9 * HOUR, [
    [notes, 'Order list', 30],
    [prompt, 'Unlock the flour keychain', 10],
    [sheets, 'Flour costs', 20],
    [app('com.apple.loginwindow', { name: 'loginwindow' }), '', 10],
  ])
  // The next day holds nothing but a prompt.
  const next = T0 + 33 * HOUR
  work(r, next, [[prompt, '', 10]])
  r.clock.t = Math.max(end, next) + HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  assert.deepEqual(reader.recordedDays(DAY.slice(0, 7)), [DAY])
  assert.deepEqual(search(new RetrievalReader(db), 'flour', { perGroup: 5 }).windows.map((w) => w.title), ['Flour costs'])
  const view = apps.appsView(reader, DAY, 1)
  assert.deepEqual(view.apps.map((a) => [a.name, Math.round(a.ms / MIN)]), [['Notes', 30], ['Sheets', 20]])
  assert.equal(Math.round(view.total_ms / MIN), 50)
  assert.deepEqual(reader.day(DAY).hours[0]!.facts.apps.map((a) => a.name), ['Notes', 'Sheets'])
  const asked = new RetrievalReader(db).hours(T0 + 9 * HOUR, T0 + 11 * HOUR)
  assert.deepEqual(asked.map((h) => h.apps.map((a) => a.app_name)), [['Notes', 'Sheets']])
  assert.deepEqual([...new Set(r.storage.hourFacts(T0 + 9 * HOUR, T0 + 11 * HOUR).intervals.map((i) => i.app_name))], ['Notes', 'Sheets'])
  db.close()
  r.close()
})

test('an hour with nothing recorded says why: the computer was asleep', async () => {
  resetSeq()
  const r = rig()
  work(r, T0 + 9 * HOUR, [[notes, 'Order list', 50]])
  r.feed(line('power', { state: 'sleep' }, T0 + 10 * HOUR))
  r.feed(line('power', { state: 'resume_user' }, T0 + 11 * HOUR))
  const end = work(r, T0 + 11 * HOUR + MIN, [[notes, 'Order list', 30]])
  r.clock.t = end + 60 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const gap = reader.day(DAY).hours.find((h) => h.start_ms === T0 + 10 * HOUR)!
  assert.equal(gap.gap, 'asleep')
  assert.equal(gap.facts.apps.length, 0)
  db.close()
  r.close()
})

test('saved empty hours batch into gaps without hiding recorded work or corrections', async () => {
  resetSeq()
  const r = rig()
  work(r, T0 + 8 * HOUR, [[notes, 'Order list', 50]])
  r.feed(line('power', { state: 'sleep' }, T0 + 9 * HOUR))
  r.feed(line('power', { state: 'resume_user' }, T0 + 12 * HOUR))
  work(r, T0 + 12 * HOUR, [[notes, 'Order list', 30]])
  r.clock.t = T0 + 13 * HOUR + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  for (const h of [0, 1, 2, 8, 9, 10, 11]) {
    const start = T0 + h * HOUR
    const saved = r.storage.writeHour({ start_wall_ms: start, tz: 'Example/Town', status: 'written', title: 'Hour not recorded', summary: 'Nothing was recorded.' }, r.storage.hourBasis(start))
    if (h === 11) r.storage.correct(saved.id, 'title', 'Planned the bakery deliveries on paper')
  }
  new AgentStore(r.store.database).apply('codex', [{ t: 'session', session: 'bakery-plan', origin: 'interactive', parent: null, client: null, dir: '/code/bakery', branch: null, at: T0 + 4 * HOUR }, { t: 'user', key: 'bakery-plan-1', session: 'bakery-plan', turn: null, act: 'prompt', basis: 'marked', at: T0 + 4 * HOUR + 5 * MIN }])
  r.storage.writeHour({ start_wall_ms: T0 + 4 * HOUR, tz: 'Example/Town', status: 'written', title: 'Delivery route with Codex', sources: [{ agent: 'codex', session: 'bakery-plan' }] }, r.storage.hourBasis(T0 + 4 * HOUR))
  const { reader, db } = readOnly(r)
  const rows = dayRows(reader.day(DAY).hours)
  assert.deepEqual(rows.map((row) => row.kind === 'gap'
    ? [row.kind, row.reason, (row.start_ms - T0) / HOUR, (row.end_ms - T0) / HOUR]
    : [row.kind, (row.h.start_ms - T0) / HOUR]), [
    ['gap', 'nothing', 0, 4],
    ['hour', 4],
    ['gap', 'nothing', 5, 8],
    ['hour', 8],
    ['gap', 'asleep', 9, 11],
    ['hour', 11],
    ['hour', 12],
    ['hour', 13],
  ])
  assert.equal(reader.day(DAY).hours.find((h) => h.start_ms === T0 + 11 * HOUR)!.title, 'Planned the bakery deliveries on paper')
  db.close()
  r.close()
})

test('hours an agent worked alone fold on the day, week and month; one the person sent it a prompt in stays', async () => {
  resetSeq()
  const r = rig()
  // At 5 windows came to the front with nobody there; at 7 someone used a window whose app couldn't be identified.
  const t = T0 + 5 * HOUR
  const unknown = app('com.example.unknown', { identity_state: 'access_denied' })
  r.feed(line('input', { state: 'idle', last_input_wall_ms: t, threshold_s: 120, snapshot: false }, t + 2 * MIN))
  work(r, t + 10 * MIN, [[notes, 'Order list', 10], [unknown, '', 10]])
  r.feed(line('input', { state: 'active', last_input_wall_ms: t + 2 * HOUR, threshold_s: 120, snapshot: false }, t + 2 * HOUR))
  work(r, T0 + 7 * HOUR, [[unknown, '', 20]])
  work(r, T0 + 8 * HOUR, [[notes, 'Order list', 50]])
  r.clock.t = T0 + 9 * HOUR + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const ran = (session: string, origin: 'interactive' | 'automated', h: number): AgentRecord[] => [
    { t: 'session', session, origin, parent: null, client: null, dir: '/code/bakery', branch: null, at: T0 + h * HOUR },
    { t: 'user', key: `${session}-1`, session, turn: null, act: 'prompt', basis: 'marked', at: T0 + h * HOUR + 5 * MIN },
  ]
  new AgentStore(r.store.database).apply('codex', [...ran('overnight', 'interactive', 1), ...ran('scheduled', 'automated', 3)])
  r.store.insertObservation({ ...page(T0 + 6 * HOUR, 'https://flour.example.com/prices', 'Flour prices'), source: 'browser_history', kind: 'visit' })
  for (const h of [1, 2, 3, 4, 5, 6, 7]) {
    r.storage.writeHour({ start_wall_ms: T0 + h * HOUR, tz: 'Example/Town', status: 'written', title: `Saved ${h}`, detail: 'Saved detail', sources: [{ agent: 'codex', session: 'overnight' }] }, r.storage.hourBasis(T0 + h * HOUR))
  }
  const { reader, db } = readOnly(r)
  const rows = dayRows(reader.day(DAY).hours).map((x) => (x.kind === 'gap' ? [(x.start_ms - T0) / HOUR, (x.end_ms - T0) / HOUR] : [(x.h.start_ms - T0) / HOUR, x.h.title]))
  assert.deepEqual(rows, [[1, 'Saved 1'], [2, 5], [5, 6], [6, 'Saved 6'], [7, 'Saved 7'], [8, null], [9, null]])
  const shown = ['Saved 1', 'Saved 6', 'Saved 7', 'Notes']
  assert.deepEqual(today.week(reader, DAY).days[0]!.blocks.map((b) => b.title), shown)
  assert.deepEqual(month(reader, DAY.slice(0, 7)).days.find((d) => d.date === DAY)!.pieces.map((p) => p.title), ['Order list'])
  assert.equal(today.hour(reader, T0 + 1 * HOUR).detail, 'Saved detail')
  assert.equal(today.hour(reader, T0 + 2 * HOUR).detail, null)
  assert.equal(r.storage.hourAt(T0 + 2 * HOUR)!.title, 'Saved 2', 'a folded hour keeps what was saved')
  // Search, Ask and assistants leave out the same hours.
  const finder = new RetrievalReader(db)
  assert.deepEqual(search(finder, 'saved', { perGroup: 9 }).hours.map((h) => h.title).sort(), ['Saved 1', 'Saved 6', 'Saved 7'])
  assert.deepEqual(finder.hours(T0, T0 + 8 * HOUR).flatMap((h) => h.hour?.title ?? []), ['Saved 1', 'Saved 6', 'Saved 7'])
  db.close()
  r.close()
})

test('a correction to an hour AI has not written shows on Today, marked Edited, and in the week, until it is undone', async () => {
  resetSeq()
  const r = rig()
  const end = work(r, T0 + 9 * HOUR, [
    [notes, 'Order list', 50],
    [sheets, 'Flour costs', 60],
  ])
  r.clock.t = end + 5 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const fixed = r.storage.writeHour({ start_wall_ms: T0 + 9 * HOUR, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(T0 + 9 * HOUR))
  r.storage.writeHour({ start_wall_ms: T0 + 10 * HOUR, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(T0 + 10 * HOUR))
  const correction = r.storage.correct(fixed.id, 'title', 'Costed the bakery order')
  const { reader, db } = readOnly(r)
  const [corrected, untouched] = reader.day(DAY).hours
  assert.deepEqual([corrected!.title, corrected!.edited], ['Costed the bakery order', true])
  assert.deepEqual([untouched!.title, untouched!.edited], [null, false], 'an hour nobody corrected still shows only its facts')
  const blocks = today.week(reader, DAY).days[0]!.blocks
  assert.deepEqual(blocks.map((b) => b.title), ['Costed the bakery order', 'Sheets'])
  r.storage.undoCorrection(correction)
  const undone = reader.day(DAY).hours[0]!
  assert.deepEqual([undone.title, undone.edited], [null, false])
  assert.equal(today.week(reader, DAY).days[0]!.blocks[0]!.title, 'Notes · Sheets')
  db.close()
  r.close()
})

test('in the week, an hour AI has not written counts as written only once the person gives it a title', async () => {
  resetSeq()
  const r = rig()
  const end = work(r, T0 + 9 * HOUR, [[notes, 'Order list', 50]])
  r.clock.t = end + 5 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const fixed = r.storage.writeHour({ start_wall_ms: T0 + 9 * HOUR, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(T0 + 9 * HOUR))
  r.storage.correct(fixed.id, 'summary', 'Went through the order list')
  const { reader, db } = readOnly(r)
  const block = () => today.week(reader, DAY).days[0]!.blocks[0]!
  assert.deepEqual([block().title, block().written], ['Notes', false])
  r.storage.correct(fixed.id, 'title', 'Costed the bakery order')
  assert.deepEqual([block().title, block().written], ['Costed the bakery order', true])
  db.close()
  r.close()
})

test('in the week, an hour spent mostly in a calling app, or titled as a call, is drawn as a call', async () => {
  resetSeq()
  const r = rig()
  const zoom = app('com.example.zoom', { name: 'Zoom' })
  const end = work(r, T0 + 9 * HOUR, [[zoom, 'Zoom Meeting', 40], [notes, 'Order list', 10], [notes, 'Order list', 50]])
  r.clock.t = end + 5 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const calls = () => today.week(reader, DAY).days[0]!.blocks.map((b) => [b.title, b.call])
  assert.deepEqual(calls(), [['Zoom · Notes', true], ['Notes', false]])
  const fixed = r.storage.writeHour({ start_wall_ms: T0 + 10 * HOUR, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(T0 + 10 * HOUR))
  r.storage.correct(fixed.id, 'title', 'Pricing call with the bakery')
  assert.deepEqual(calls()[1], ['Pricing call with the bakery', true])
  db.close()
  r.close()
})

test('in the month, a day carries its longest pieces of work, each opening at its first session', async () => {
  resetSeq()
  const r = rig()
  work(r, T0 + 9 * HOUR, [
    [sheets, 'Flour costs', 60],
    [sheets, 'Flour costs', 50],
    [notes, 'Delivery list', 20],
    [notes, 'Order list', 40],
  ])
  r.clock.t = T0 + 12 * HOUR + 10 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  for (const [h, title] of [[9, 'Costed the bakery order'], [10, 'Costed the bakery order']] as const) {
    r.storage.writeHour({ start_wall_ms: T0 + h * HOUR, tz: 'Example/Town', status: 'written', title }, r.storage.hourBasis(T0 + h * HOUR))
  }
  const { reader, db } = readOnly(r)
  const day = month(reader, DAY.slice(0, 7)).days.find((d) => d.date === DAY)!
  assert.deepEqual(day.pieces.map((p) => [p.title, Math.round(p.ms / MIN), (p.start_ms - T0) / HOUR]), [
    ['Costed the bakery order', 110, 9],
    ['Order list', 60, 10 + 50 / 60],
  ])
  assert.deepEqual(month(reader, DAY.slice(0, 7)).days.find((d) => d.date === '2026-10-15')!.pieces, [])
  db.close()
  r.close()
})

test('a corrected hour whose recorded part was deleted keeps its title and Edited mark on Today, inside the day or at its end', async () => {
  resetSeq()
  const r = rig()
  work(r, T0 + 9 * HOUR, [[notes, 'Order list', 50]])
  work(r, T0 + 10 * HOUR, [[sheets, 'Flour costs', 50]])
  work(r, T0 + 11 * HOUR, [[notes, 'Order list', 30]])
  r.clock.t = T0 + 30 * HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  const ids = [10, 11].map((h) => r.storage.writeHour({ start_wall_ms: T0 + h * HOUR, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(T0 + h * HOUR)).id)
  r.storage.deleteRange(T0 + 10 * HOUR, T0 + 10 * HOUR + 55 * MIN)
  r.storage.deleteRange(T0 + 11 * HOUR, T0 + 11 * HOUR + 40 * MIN)
  await r.storage.deletionsSettled()
  r.storage.correct(ids[0]!, 'title', 'Costed the bakery order')
  r.storage.correct(ids[1]!, 'title', 'Called the mill')
  const { reader, db } = readOnly(r)
  const rows = dayRows(reader.day(DAY).hours).map((x) => (x.kind === 'hour' ? [x.h.start_ms, x.h.title, x.h.edited] : [x.start_ms, x.kind]))
  assert.deepEqual(rows, [
    [T0 + 9 * HOUR, null, false],
    [T0 + 10 * HOUR, 'Costed the bakery order', true],
    [T0 + 11 * HOUR, 'Called the mill', true],
  ])
  db.close()
  r.close()
})

test('a corrected hour AI has not written leaves Today and the week once it passes the retention period, before the purge reaches it', async () => {
  resetSeq()
  const r = rig()
  const end = work(r, T0 + 9 * HOUR, [[notes, 'Order list', 50]])
  r.clock.t = end + 5 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const fixed = r.storage.writeHour({ start_wall_ms: T0 + 9 * HOUR, tz: 'Example/Town', status: 'facts' }, r.storage.hourBasis(T0 + 9 * HOUR))
  r.storage.correct(fixed.id, 'title', 'Costed the bakery order')
  handleControl(r.storage, { op: 'retention', id: '1', days: 2 }, () => {})
  const { reader, db } = readOnly(r)
  assert.equal(today.week(reader, DAY).days[0]!.blocks[0]!.title, 'Costed the bakery order')
  r.clock.t = T0 + 4 * 24 * HOUR
  assert.deepEqual(today.week(reader, DAY).days[0]!.blocks, [])
  assert.deepEqual(reader.day(DAY).hours, [])
  db.close()
  r.close()
})

test('a window that comes to the front while nobody is at the computer adds no time to the day or its apps', async () => {
  resetSeq()
  const r = rig()
  const nine = T0 + 9 * HOUR
  work(r, nine, [[notes, 'Order list', 10]])
  r.feed(line('input', { state: 'idle', last_input_wall_ms: nine + 10 * MIN - 1000, threshold_s: 120, snapshot: false }, nine + 12 * MIN))
  work(r, nine + 20 * MIN, [[sheets, 'Flour costs', 20]])
  r.feed(line('input', { state: 'active', last_input_wall_ms: nine + 45 * MIN, threshold_s: 120, snapshot: false }, nine + 45 * MIN))
  const end = work(r, nine + 45 * MIN, [[notes, 'Order list', 15]])
  r.clock.t = end + 5 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const day = reader.day(DAY)
  assert.deepEqual(day.hours[0]!.facts.apps.map((a) => a.name), ['Notes'])
  assert.ok(Math.abs(day.total_ms - 25 * MIN) < 5000, `day total ${day.total_ms / MIN} min`)
  assert.deepEqual(reader.appTotals(reader.spans(nine, end)).map((a) => a.name), ['Notes'])
  db.close()
  r.close()
})

test('idle noticed after an hour ends still takes the windows after the last input out of that hour', async () => {
  resetSeq()
  const r = rig()
  const nine = T0 + 9 * HOUR, ten = T0 + 10 * HOUR
  work(r, nine, [[notes, 'Order list', 59]])
  r.feed(focus(sheets, 'Flour costs', ten - 50_000))
  r.feed(focus(app('com.example.mail', { name: 'Mail' }), 'Inbox', ten - 30_000))
  r.feed(line('input', { state: 'idle', last_input_wall_ms: ten - 60_000, threshold_s: 120, snapshot: false }, ten + 60_000))
  r.clock.t = ten + 30 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  assert.deepEqual(reader.appTotals(reader.spans(nine, ten)).map((a) => a.name), ['Notes'])
  assert.deepEqual(reader.day(DAY).hours[0]!.facts.apps.map((a) => a.name), ['Notes'])
  db.close()
  r.close()
})

test('a deletion hides what it covers from every screen while it is still being carried out', async () => {
  resetSeq()
  const r = rig(undefined, { holdDeletions: true })
  const end = work(r, T0 + 9 * HOUR, [
    [notes, 'Order list', 30],
    [sheets, 'Flour costs', 30],
  ])
  r.clock.t = end + 5 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  assert.ok(reader.day(DAY).hours[0]!.facts.titles.includes('Flour costs'))
  // The fence commits; the removal itself is held back, so the rows are still in the database.
  r.storage.deleteSource('com.example.sheets', { from_wall_ms: T0, to_wall_ms: T0 + 23 * HOUR })
  assert.ok((db.prepare(`SELECT count(*) AS n FROM intervals WHERE app_id = 'com.example.sheets'`).get() as { n: number }).n > 0)
  // No change announcement has reached this reader yet: the fence alone hides the material.
  const after = reader.day(DAY)
  assert.deepEqual(
    after.hours[0]!.facts.apps.map((a) => a.id),
    ['com.example.notes'],
  )
  assert.ok(!after.hours[0]!.facts.titles.includes('Flour costs'))
  assert.equal(apps.app(reader, 'com.example.sheets', DAY, 1), null)
  assert.ok(!today.hour(reader, T0 + 9 * HOUR).sources.some((s) => s.title === 'Flour costs'))
  assert.ok(!today.leftOff(reader).some((s) => s.title === 'Flour costs'))
  db.close()
  r.close()
})

test('a range deletion cuts its span out of an interval and leaves the rest', async () => {
  resetSeq()
  const r = rig(undefined, { holdDeletions: true })
  const end = work(r, T0 + 9 * HOUR, [[notes, 'Order list', 60]])
  r.clock.t = end + 5 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  r.storage.deleteRange(T0 + 9 * HOUR + 20 * MIN, T0 + 9 * HOUR + 40 * MIN)
  const ms = reader.day(DAY).hours[0]!.facts.apps[0]!.ms
  assert.ok(ms > 38 * MIN && ms <= 40 * MIN, `kept ${ms / MIN} minutes`)
  db.close()
  r.close()
})

test('nothing older than the retention period is shown, before the purge reaches it', async () => {
  resetSeq()
  const r = rig()
  work(r, T0 + 9 * HOUR, [[notes, 'Order list', 30]])
  r.clock.t = T0 + 5 * 24 * HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  assert.equal(reader.firstDay(), DAY)
  handleControl(r.storage, { op: 'retention', id: '1', days: 2 }, () => {})
  reader.invalidate()
  assert.equal(reader.day(DAY).hours.length, 0)
  assert.equal(reader.firstDay(), null)
  db.close()
  r.close()
})

test('as time passes, a day that leaves the retention period disappears without any other change', async () => {
  resetSeq()
  const r = rig()
  work(r, T0 + 9 * HOUR, [[notes, 'Order list', 30]])
  r.clock.t = T0 + 24 * HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  handleControl(r.storage, { op: 'retention', id: '1', days: 2 }, () => {})
  const { reader, db } = readOnly(r)
  assert.equal(reader.firstDay(), DAY)
  r.clock.t = T0 + 4 * 24 * HOUR
  assert.equal(reader.firstDay(), null)
  db.close()
  r.close()
})

test('removing an app from today ends the deletion now, so the rest of the day still records', async () => {
  resetSeq()
  const r = rig()
  const end = work(r, T0 + 9 * HOUR, [[notes, 'Order list', 30]])
  r.clock.t = end + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  handleControl(r.storage, { op: 'delete', id: 'd', what: { kind: 'app', app_id: 'com.example.notes', from_wall_ms: T0, to_wall_ms: T0 + 23 * HOUR } }, () => {}, () => r.clock.t)
  assert.equal(r.storage.accepts(T0 + 9 * HOUR + MIN, 'com.example.notes', null), false)
  assert.equal(r.storage.accepts(r.clock.t + MIN, 'com.example.notes', null), true)
  r.close()
})

test('control ops reply once each, and a bad op is refused with a reason', async () => {
  resetSeq()
  const r = rig()
  r.storage.start()
  const replies: ControlReply[] = []
  const send = (m: ControlReply) => replies.push(m)
  assert.equal(handleControl(r.storage, { op: 'pause', id: 'p', until: 'hour' }, send), true)
  assert.equal(r.storage.paused()?.until_wall_ms, r.clock.t + HOUR)
  handleControl(r.storage, { op: 'resume', id: 'r' }, send)
  assert.equal(r.storage.paused(), null)
  handleControl(r.storage, { op: 'exclude', id: 'e', rule: { match: 'site', value: 'example.org', label: 'example.org' } }, send)
  assert.ok(r.store.exclusions().some((e) => e.value === 'example.org'))
  handleControl(r.storage, { op: 'pause', id: 'bad', until: 'forever' }, send)
  handleControl(r.storage, { op: 'delete', id: 'bad2', what: { kind: 'range', from_wall_ms: 10, to_wall_ms: 5 } }, send)
  handleControl(r.storage, { op: 'setting', id: 'bad3', key: 'retention_days', value: 1 }, send)
  assert.equal(handleControl(r.storage, { op: 'pair', link: 'x' }, send), false)
  assert.deepEqual(
    replies.map((m) => [m.id, m.op === 'reply' && m.ok]),
    [
      ['p', true],
      ['r', true],
      ['e', true],
      ['bad', false],
      ['bad2', false],
      ['bad3', false],
    ],
  )
  r.close()
})

test('a deletion is in force when its reply is sent, and reports done once removed', async () => {
  resetSeq()
  const r = rig()
  const end = work(r, T0 + 9 * HOUR, [[notes, 'Order list', 30]])
  r.clock.t = end + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const replies: ControlReply[] = []
  const done = new Promise<void>((resolve) =>
    handleControl(r.storage, { op: 'delete', id: 'd', what: { kind: 'app', app_id: 'com.example.notes' } }, (m) => {
      replies.push(m)
      if (m.op === 'deletion' && m.state === 'done') resolve()
    }),
  )
  assert.equal(replies[0]?.op === 'reply' && replies[0].ok, true)
  assert.equal(r.storage.accepts(T0 + 9 * HOUR + MIN, 'com.example.notes', null), false)
  await done
  assert.equal(r.q<{ n: number }>(`SELECT count(*) AS n FROM intervals WHERE app_id = 'com.example.notes'`)[0]!.n, 0)
  r.close()
})

test('search and the day share one connection: what a deletion covers leaves both at once', async () => {
  resetSeq()
  const r = rig(undefined, { holdDeletions: true })
  const end = work(r, T0 + 9 * HOUR, [
    [notes, 'Order list', 30],
    [sheets, 'Flour costs', 30],
  ])
  r.clock.t = end + 5 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  r.store.flush()
  const db = openReadOnly(path.join(r.dir, DB_FILE))
  const reader = new Reader(db, () => r.clock.t)
  const finder = new RetrievalReader(db)
  const found = () => reader.read(() => search(finder, 'flour', { perGroup: 5 }).windows.map((w) => w.title))
  assert.deepEqual(found(), ['Flour costs'])
  r.storage.deleteSource('com.example.sheets', { from_wall_ms: T0, to_wall_ms: r.clock.t })
  assert.deepEqual(found(), [])
  assert.ok(!reader.read(() => reader.day(DAY)).hours.some((h) => h.facts.titles.includes('Flour costs')))
  db.close()
  r.close()
})

test('search hides what is past the retention period, before pruning reaches it', async () => {
  resetSeq()
  const r = rig()
  work(r, T0 + 9 * HOUR, [[sheets, 'Flour costs', 30]])
  r.clock.t = T0 + 24 * HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  handleControl(r.storage, { op: 'retention', id: '1', days: 2 }, () => {})
  r.store.flush()
  const db = openReadOnly(path.join(r.dir, DB_FILE))
  const reader = new Reader(db, () => r.clock.t)
  const finder = new RetrievalReader(db)
  const found = () => search(finder, 'flour', { perGroup: 5, fromWallMs: reader.cutoff() ?? undefined }).windows.length
  assert.equal(found(), 1)
  r.clock.t = T0 + 4 * 24 * HOUR
  assert.equal(found(), 0)
  db.close()
  r.close()
})

test('a window opens to the newest file it showed under that title, found by app and title', async () => {
  resetSeq()
  const r = rig()
  const withFile = (l: ReturnType<typeof focus>, file: string) => ((l.obs as { window: { document?: string } }).window.document = file, l)
  const t = T0 + 9 * HOUR
  r.feed(withFile(focus(notes, 'Plan.txt', t), '/Users/example/Old/Plan.txt'))
  r.feed(focus(notes, 'Untitled', t + 10 * MIN))
  r.feed(withFile(focus(notes, 'Plan.txt', t + 20 * MIN), '/Users/example/Plan.txt'))
  r.feed(focus(sheets, 'Plan.txt', t + 30 * MIN))
  r.clock.t = t + 40 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  assert.deepEqual(reader.document(notes.app_id!, 'Plan.txt'), { path: '/Users/example/Plan.txt', app_path: notes.path })
  assert.equal(reader.document(notes.app_id!, 'Untitled'), null)
  assert.equal(reader.document(sheets.app_id!, 'Plan.txt'), null, 'another app with the same title has no file')
  db.close()
  r.close()
})

test('an open hour lists each page once by its title and site, however many addresses showed it', () => {
  const r = rig()
  const visit = (m: number, url: string, title: string | null) => r.store.insertObservation({ ...page(T0 + 9 * HOUR + m * MIN, url, title!), source: 'browser_history', kind: 'visit' })
  visit(1, 'https://photos.example.com/home', 'Home / Photos')
  visit(3, 'https://photos.example.com/loaves/photo/1', 'Home / Photos')
  visit(4, 'https://photos.example.com/loaves', 'Loaves / Photos')
  visit(5, 'https://photos.example.org/', 'Home / Photos')
  visit(6, 'https://photos.example.com/loaves/photo/2', 'Home / Photos')
  visit(7, 'https://photos.example.com/a', null)
  visit(8, 'https://photos.example.com/b', null)
  r.clock.t = T0 + 11 * HOUR
  const { reader, db } = readOnly(r)
  assert.deepEqual(today.hour(reader, T0 + 9 * HOUR).sources.map((s) => [s.title, s.url, (s.first_ms - T0 - 9 * HOUR) / MIN, (s.last_ms - T0 - 9 * HOUR) / MIN]), [
    ['Home / Photos', 'https://photos.example.com/home', 1, 6],
    ['Loaves / Photos', 'https://photos.example.com/loaves', 4, 4],
    ['Home / Photos', 'https://photos.example.org/', 5, 5],
    ['photos.example.com', 'https://photos.example.com/a', 7, 8],
  ])
  db.close()
  r.close()
})

test('a Windows browser whose pages could not be timed shows in Apps the pages its history holds', async () => {
  resetSeq()
  const r = rig()
  const id = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  const edge = app(id, { name: 'Microsoft Edge', path: id })
  const visit = (appId: string, title: string) => r.store.insertObservation({ ...page(T0 + 9 * HOUR + MIN, `https://menus.example.com/${title}`, title), source: 'browser_history', kind: 'visit', app_id: appId })
  visit(id, 'Winter menu')
  visit('C:\\Program Files\\Mozilla Firefox\\firefox.exe', 'Summer menu')
  r.clock.t = work(r, T0 + 9 * HOUR, [[edge, '', 20]]) + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const detail = apps.app(reader, id, DAY, 1)!
  assert.deepEqual(detail.sources.map((s) => [s.kind, s.title]), [['visit', 'Winter menu']])
  assert.deepEqual(apps.place(reader, 'other pages', DAY, 1)!.sources, detail.sources)
  db.close()
  r.close()
})

test('every browser Daylens knows, whatever it is called, shows in Apps the pages its history holds', async () => {
  for (const [id, name] of [
    ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'msedge'],
    ['com.apple.SafariTechnologyPreview', 'Safari Technology Preview'],
    ['com.operasoftware.OperaGX', 'Opera GX'],
    ['com.duckduckgo.macos.browser', 'DuckDuckGo'],
    ['com.openai.atlas', 'ChatGPT Atlas'],
    ['/usr/lib/firefox-esr/firefox-bin', 'firefox-bin'],
    ['app.zen_browser.zen', 'Zen Browser'],
  ] as const) {
    resetSeq()
    const r = rig()
    r.store.insertObservation({ ...page(T0 + 9 * HOUR + MIN, 'https://menus.example.com/winter', 'Winter menu'), source: 'browser_history', kind: 'visit', app_id: id, app_name: name })
    r.clock.t = work(r, T0 + 9 * HOUR, [[app(id, { name, path: id }), '', 20]]) + MIN
    r.storage.start()
    await r.storage.derivationSettled()
    const { reader, db } = readOnly(r)
    assert.deepEqual(apps.place(reader, 'other pages', DAY, 1)?.sources.map((s) => s.title), ['Winter menu'], name)
    db.close()
    r.close()
  }
})

test('Apps counts a browser’s time under the sites it went to, with the totals Month has, and none lost or twice', async () => {
  resetSeq()
  const r = rig()
  const browser = app('com.google.Chrome', { name: 'Google Chrome' })
  const claude = app('com.anthropic.claudefordesktop', { name: 'Claude' })
  let t = T0 + 9 * HOUR
  const on = (a: ReturnType<typeof app>, title: string, mins: number, url?: string) => {
    r.feed(focus(a, title, t, 'app_changed'))
    if (url) r.store.insertObservation({ ...page(t, url, title), app_id: a.app_id, app_name: a.name })
    for (let m = 1; m <= mins; m++) r.feed(focus(a, title, t + m * MIN))
    t += mins * MIN
  }
  // Before any page is known.
  on(browser, 'Private', 7)
  on(browser, 'Bread, slowly - YouTube', 20, 'https://www.youtube.com/watch?v=1')
  on(browser, 'Tides - YouTube', 5, 'https://m.youtube.com/watch?v=2')
  on(browser, 'Flour orders - Google Sheets', 12, 'https://docs.google.com/spreadsheets/d/1/edit')
  on(browser, 'Flour prices - Google Docs', 8, 'https://docs.google.com/document/d/2/edit')
  on(browser, 'mill - Google Search', 3, 'https://www.google.com/search?q=mill')
  on(claude, 'Order plan', 10)
  on(browser, 'Order plan', 6, 'https://claude.ai/chat/1')
  on(notes, 'Order list', 15)
  r.clock.t = t + HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const mins = (xs: { name: string; ms: number }[]) => xs.map((x) => [x.name, Math.round(x.ms / MIN)])
  const view = apps.placesView(reader, DAY, 1)
  assert.deepEqual(mins(view.places), [['YouTube', 25], ['Claude', 16], ['Notes', 15], ['Google Sheets', 12], ['Google Docs', 8], ['Other pages', 7], ['Google', 3]])
  assert.deepEqual(view.places.map(({ id, name, ms }) => ({ id, name, ms })), month(reader, DAY.slice(0, 7)).apps.map(({ id, name, ms }) => ({ id, name, ms })))
  assert.equal(view.places.reduce((n, p) => n + p.ms, 0), view.total_ms)
  assert.equal(view.total_ms, apps.appsView(reader, DAY, 1).apps.reduce((n, a) => n + a.ms, 0))

  const detail = (id: string) => apps.place(reader, id, DAY, 1)!
  const known = view.places.filter((p) => p.id !== 'other pages')
  assert.deepEqual(known.map((p) => detail(p.id).sources.reduce((n, s) => n + s.ms, 0)), known.map((p) => p.ms))
  assert.deepEqual(detail('youtube').sources.map((s) => s.label), ['Bread, slowly', 'Tides'])
  // A browser on a page nothing names may be private, so there is only its time.
  assert.deepEqual(detail('other pages').sources, [])
  // Removing goes by address, so it says what else goes with it.
  const removes = (id: string) => [detail(id).removes.map((w) => (w.kind === 'app' ? w.app_id : w.site)), detail(id).also]
  assert.deepEqual(removes('youtube'), [['youtube.com'], []])
  assert.deepEqual(removes('claude'), [['com.anthropic.claudefordesktop', 'claude.ai'], []])
  assert.deepEqual(removes('google sheets'), [['docs.google.com'], ['Google Docs']])
  assert.deepEqual(removes('google'), [['google.com'], ['Google Sheets', 'Google Docs']])
  assert.deepEqual(removes('other pages'), [[], []])
  assert.equal(apps.place(reader, 'google chrome', DAY, 1), null)
  db.close()
  r.close()
})

test('a page whose title only changed its unread count is one page in Apps', async () => {
  resetSeq()
  const r = rig()
  const chrome = app('com.google.Chrome', { name: 'Chrome' })
  const visit = (m: number, url: string, title: string) => r.store.insertObservation({ ...page(T0 + 9 * HOUR + m * MIN, url, title), source: 'browser_history', kind: 'visit' })
  visit(1, 'https://mail.example.com/inbox', '(1) Inbox - Mail')
  visit(5, 'https://mail.example.com/inbox', '(2) Inbox - Mail')
  visit(8, 'https://mail.example.com/sent', 'Sent - Mail')
  r.clock.t = work(r, T0 + 9 * HOUR, [[chrome, '', 20]]) + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const detail = apps.app(reader, 'com.google.Chrome', DAY, 1)!
  assert.deepEqual(detail.sources.map((s) => s.label).sort(), ['Inbox - Mail', 'Sent - Mail'])
  db.close()
  r.close()
})

/** A morning from 9: each window for some minutes, on a page when it has an address, and pages only the browser's history has. */
async function morning(steps: [who: ReturnType<typeof app>, title: string, mins: number, url?: string][]) {
  resetSeq()
  const r = rig()
  let t = T0 + 9 * HOUR
  for (const [who, title, mins, url] of steps) {
    if (mins === 0) {
      r.store.insertObservation({ ...page(t, url!, title), source: 'browser_history', kind: 'visit', app_id: who.app_id, app_name: who.name })
      continue
    }
    r.feed(focus(who, title, t, 'app_changed'))
    if (url) r.store.insertObservation({ ...page(t, url, title), app_id: who.app_id, app_name: who.name })
    for (let m = 1; m <= mins; m++) r.feed(focus(who, title, t + m * MIN))
    t += mins * MIN
  }
  r.clock.t = t + HOUR
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  return { reader, close: () => (db.close(), r.close()) }
}
const chrome = app('com.google.Chrome', { name: 'Google Chrome' })
const shownMins = (xs: { name: string; ms: number }[]) => xs.map((x) => [x.name, Math.round(x.ms / MIN)])

test('Apps keeps both links when two documents have the same title', async () => {
  const first = 'https://docs.google.com/document/d/1/edit'
  const second = 'https://docs.google.com/document/d/2/edit'
  const m = await morning([[chrome, 'Untitled document', 8, first], [chrome, 'Untitled document', 4, second]])
  const docs = apps.place(m.reader, 'google docs', DAY, 1)!
  m.close()
  assert.deepEqual(docs.sources.map((s) => s.url), [first, second])
})

test('two sites are one only when they are known as one, not when their names look the same', async () => {
  const m = await morning([
    [chrome, 'Rates', 9, 'https://bk.rw/rates'], [chrome, 'Menu', 8, 'https://bk.com/menu'],
    [chrome, 'Home', 7, 'https://x.com/home'], [chrome, 'Models', 6, 'https://x.ai/models'],
    [chrome, 'Plan', 5, 'https://claude.ai/chat/1'], [chrome, 'Prices', 4, 'https://claude.com/prices'], [app('com.anthropic.claudefordesktop', { name: 'Claude' }), 'Plan', 3],
    // An app is one with a site known by its name, and with no other.
    [app('com.example.loaf', { name: 'Loaf' }), 'Recipes', 2], [chrome, 'Bread', 1, 'https://loaf.example/bread'],
  ])
  const view = apps.placesView(m.reader, DAY, 1)
  // Two with one name are told apart by address.
  assert.deepEqual(shownMins(view.places), [['Claude', 12], ['bk.rw', 9], ['bk.com', 8], ['X', 7], ['x.ai', 6], ['Loaf', 2], ['loaf.example', 1]])
  assert.equal(new Set(view.places.map((p) => p.id)).size, view.places.length)
  const whole = month(m.reader, DAY.slice(0, 7))
  assert.deepEqual(whole.apps.map((a) => [a.id, a.name, a.ms]), view.places.map((p) => [p.id, p.name, p.ms]))
  assert.deepEqual(whole.days.find((d) => d.date === DAY)!.apps.map((a) => a.id), whole.apps.map((a) => a.id))
  for (const p of view.places) assert.deepEqual([apps.place(m.reader, p.id, DAY, 1)!.place, monthApp(m.reader, DAY.slice(0, 7), p.id).places.reduce((n, x) => n + x.ms, 0)], [p, p.ms])
  m.close()
})

test('removing a site names what else goes with it, also pages only the browser’s history has', async () => {
  const safari = app('com.apple.Safari', { name: 'Safari' })
  const m = await morning([[chrome, 'mill - Google Search', 5, 'https://www.google.com/search?q=mill'], [safari, 'Inbox - Gmail', 0, 'https://mail.google.com/mail/u/0/'], [safari, '', 4]])
  assert.deepEqual(apps.place(m.reader, 'google', DAY, 1)!.also, ['Gmail'])
  assert.deepEqual(apps.place(m.reader, 'other pages', DAY, 1)!.sources.map((s) => s.title), ['Inbox - Gmail'])
  m.close()
})

test('Other pages lists a browser’s history only when none of its pages could be timed', async () => {
  const tube = 'https://www.youtube.com/watch?v=1'
  const m = await morning([[chrome, '', 7], [chrome, 'Bread, slowly - YouTube', 0, tube], [chrome, 'Bread, slowly - YouTube', 20, tube]])
  assert.deepEqual(shownMins(apps.placesView(m.reader, DAY, 1).places), [['YouTube', 20], ['Other pages', 7]])
  assert.deepEqual(apps.place(m.reader, 'other pages', DAY, 1)!.sources, [])
  m.close()
})

test('an app’s hours say how long it was used in each', async () => {
  resetSeq()
  const r = rig()
  r.clock.t = work(r, T0 + 9 * HOUR + 50 * MIN, [[notes, 'Order list', 20], [sheets, 'Flour costs', 5], [notes, 'Order list', 35], [sheets, 'Flour costs', 5]]) + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  assert.deepEqual(apps.app(reader, 'com.example.notes', DAY, 1)!.hours, [
    { start_ms: T0 + 9 * HOUR, ms: 10 * MIN },
    { start_ms: T0 + 10 * HOUR, ms: 45 * MIN },
  ])
  db.close()
  r.close()
})

test('where you left off is what was open before your last break, not what is in front now', async () => {
  resetSeq()
  const r = rig()
  work(r, T0 + 9 * HOUR, [
    [notes, 'Order list', 20],
    [sheets, 'Flour costs', 20],
    [notes, 'Supplier email', 18],
    // Windows that say nothing but their app's name.
    [sheets, 'Sheets', 1],
    [app('com.example.mail', { name: 'Mail' }), '', 1],
  ])
  // Back after the break, on the first window again.
  const end = work(r, T0 + 11 * HOUR, [[notes, 'Order list', 30]])
  r.clock.t = end + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  const left = today.leftOff(reader)
  assert.deepEqual(left.map((s) => s.title), ['Supplier email', 'Flour costs'])
  // Each row's time is when it was last in front before the break, not the whole day.
  assert.ok(Math.abs(left[0]!.last_ms - (T0 + 9 * HOUR + 58 * MIN)) < 2 * MIN)
  // The open hour lists its rows with their range inside that hour, not to the same window after the break.
  const nine = today.hour(reader, T0 + 9 * HOUR).sources.find((s) => s.title === 'Order list')!
  assert.ok(nine.first_ms >= T0 + 9 * HOUR && nine.last_ms <= T0 + 10 * HOUR)
  db.close()
  r.close()
})

test('a file being deleted is never reopened, and a decomposed file name is found by the title Search shows', async () => {
  resetSeq()
  const r = rig(undefined, { holdDeletions: true })
  const withFile = (l: ReturnType<typeof focus>, file: string) => ((l.obs as { window: { document?: string } }).window.document = file, l)
  const t = T0 + 9 * HOUR
  const decomposed = 'Café menu.txt'
  r.feed(withFile(focus(notes, 'Plan.txt', t), '/Users/example/Old/Plan.txt'))
  r.feed(withFile(focus(notes, decomposed, t + 10 * MIN), '/Users/example/Café menu.txt'))
  r.feed(withFile(focus(notes, decomposed, t + 19 * MIN, 'reconcile'), '/Users/example/Café menu.txt'))
  r.feed(withFile(focus(notes, 'Plan.txt', t + 20 * MIN), '/Users/example/Plan.txt'))
  r.feed(focus(sheets, 'Order list', t + 30 * MIN))
  r.clock.t = t + 40 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  r.storage.deleteRange(t + 20 * MIN, t + 30 * MIN)
  r.storage.deleteRange(t + 12 * MIN, t + 15 * MIN)
  const { reader, db } = readOnly(r)
  assert.deepEqual(reader.document(notes.app_id!, 'Plan.txt'), { path: '/Users/example/Old/Plan.txt', app_path: notes.path })
  assert.equal(reader.document(notes.app_id!, decomposed.normalize('NFC'))?.path, '/Users/example/Café menu.txt', 'a deletion inside a row leaves the rest of it to open')
  db.close()
  r.close()
})

test('with no break yet in the record, where you left off shows nothing', async () => {
  resetSeq()
  const r = rig()
  const end = work(r, T0 + 9 * HOUR, [[notes, 'Order list', 40]])
  r.clock.t = end + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  assert.deepEqual(today.leftOff(reader), [])
  db.close()
  r.close()
})

test('a page back in front after the break is left out though its title changed', async () => {
  resetSeq()
  const r = rig()
  const chrome = app('com.google.Chrome', { name: 'Chrome' })
  const url = 'https://docs.example.com/d/budget'
  r.feed(focus(chrome, 'Budget - Docs', T0 + 9 * HOUR, 'app_changed'))
  r.store.insertObservation({ ...page(T0 + 9 * HOUR, url, 'Budget'), seq: 1 })
  for (let m = 1; m < 30; m++) r.feed(focus(chrome, 'Budget - Docs', T0 + 9 * HOUR + m * MIN, 'reconcile'))
  work(r, T0 + 9 * HOUR + 30 * MIN, [[notes, 'Order list', 30]])
  r.feed(focus(chrome, 'Budget, edited - Docs', T0 + 11 * HOUR, 'app_changed'))
  r.store.insertObservation({ ...page(T0 + 11 * HOUR, url, 'Budget, edited'), seq: 2 })
  for (let m = 1; m < 20; m++) r.feed(focus(chrome, 'Budget, edited - Docs', T0 + 11 * HOUR + m * MIN, 'reconcile'))
  r.clock.t = T0 + 11 * HOUR + 20 * MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  assert.deepEqual(today.leftOff(reader).map((s) => s.title), ['Order list'])
  db.close()
  r.close()
})

test('a page retitled before the break takes one place in left off, not two', async () => {
  resetSeq()
  const r = rig()
  const chrome = app('com.google.Chrome', { name: 'Chrome' })
  const url = 'https://docs.example.com/d/budget'
  work(r, T0 + 8 * HOUR + 40 * MIN, [[notes, 'Supplier email', 20], [sheets, 'Order list', 20]])
  for (const [m, title] of [[20, 'Budget'], [40, 'Budget, edited']] as const) {
    r.feed(focus(chrome, `${title} - Docs`, T0 + 9 * HOUR + m * MIN, 'app_changed'))
    r.store.insertObservation({ ...page(T0 + 9 * HOUR + m * MIN, url, title), seq: m })
    for (let n = 1; n < 20; n++) r.feed(focus(chrome, `${title} - Docs`, T0 + 9 * HOUR + (m + n) * MIN, 'reconcile'))
  }
  const end = work(r, T0 + 11 * HOUR, [[sheets, 'Price sheet', 20]])
  r.clock.t = end + MIN
  r.storage.start()
  await r.storage.derivationSettled()
  const { reader, db } = readOnly(r)
  assert.deepEqual(today.leftOff(reader).map((s) => s.title), ['Budget, edited', 'Order list', 'Supplier email'])
  db.close()
  r.close()
})

test('a browser is named once its history keeps 60 pages its extension never sent, and time alone never names it', () => {
  const r = rig()
  const add = r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,url) VALUES (?,?,?,-300,?,?,?)")
  let id = 0
  const use = (from: number, mins: number, name: string, url: string | null) => add.run(++id, from, from + mins * MIN, `com.example.${name}`, name, url)
  const visits = (from: number, count: number, name: string) => {
    for (let n = 0; n < count; n++) r.store.insertObservation({ ...page(from + n * 1000, `https://mill.example/prices/${from + n}`, 'Prices'), source: 'browser_history', kind: 'visit', app_id: `com.example.${name}`, app_name: name })
    r.store.flush()
  }
  const { reader, db } = readOnly(r)
  r.clock.t = T0 + 40 * HOUR
  use(T0 + 9 * HOUR, 30, 'Kestrel', 'https://mill.example/prices')
  use(T0 + 10 * HOUR, 300, 'Kestrel', null)
  assert.deepEqual(reader.quietBrowsers(), [], 'hours with no page and no visit may be a private window')
  use(T0 + 16 * HOUR, 60, 'Heron', null)
  visits(T0 + 16 * HOUR, 80, 'Heron')
  visits(T0 + 16 * HOUR, 80, 'Kestrel')
  visits(T0 + 10 * HOUR, 59, 'Kestrel')
  assert.deepEqual(reader.quietBrowsers(), [], 'no extension, visits made while another app was in front, or too few')
  visits(T0 + 11 * HOUR, 1, 'Kestrel')
  assert.deepEqual(reader.quietBrowsers(), ['Kestrel'])
  use(T0 + 34 * HOUR, 5, 'Kestrel', 'https://mill.example/orders')
  assert.deepEqual(reader.quietBrowsers(), [])
  db.close()
  r.close()
})

test('a browser being deleted, or whose pages are, is not named while the deletion is still being carried out', () => {
  const r = rig(undefined, { holdDeletions: true })
  const add = r.storage.db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,url,site) VALUES (?,?,?,-300,?,?,?,?)")
  for (const [n, name] of ['Kestrel', 'Heron', 'Osprey'].entries()) {
    const from = T0 + (9 + n) * HOUR
    const id = `com.example.${name}`
    add.run(n * 2 + 1, from, from + 10 * MIN, id, name, 'https://mill.example/prices', 'mill.example')
    add.run(n * 2 + 2, from + 10 * MIN, from + 40 * MIN, id, name, null, null)
    for (let v = 0; v < 60; v++) r.store.insertObservation({ ...page(from + 11 * MIN + v * 1000, `https://${v === 0 ? 'orders' : 'menus'}.example/${v}`, 'Menu'), source: 'browser_history', kind: 'visit', app_id: id, app_name: name })
  }
  const { reader, db } = readOnly(r)
  r.clock.t = T0 + 20 * HOUR
  assert.deepEqual(reader.quietBrowsers().sort(), ['Heron', 'Kestrel', 'Osprey'])
  r.storage.deleteRange(T0 + 11 * HOUR + 10.5 * MIN, T0 + 11 * HOUR + 11 * MIN)
  assert.deepEqual(reader.quietBrowsers().sort(), ['Heron', 'Kestrel', 'Osprey'], 'a page opened as the deleted time ends stays')
  r.storage.deleteSource('com.example.Kestrel')
  assert.deepEqual(reader.quietBrowsers().sort(), ['Heron', 'Osprey'], 'the browser itself')
  r.storage.deleteRange(T0 + 10 * HOUR, T0 + 11 * HOUR)
  assert.deepEqual(reader.quietBrowsers(), ['Osprey'], 'the time it was used')
  r.storage.deleteSite('orders.example')
  assert.deepEqual(reader.quietBrowsers(), [], 'a page its history kept')
  assert.equal((db.prepare('SELECT count(*) AS n FROM intervals').get() as { n: number }).n, 6)
  db.close()
  r.close()
})

test('title coverage counts readable titles today, including a window open across midnight', () => {
  const r = rig()
  r.storage.db.exec(`INSERT INTO capture_runs(run,platform,helper,version,pid,os,boot,started_wall_ms,permissions,config)
    VALUES ('run-test','macos','test','test',1,'test','boot-test',0,'{}','{}')`)
  r.feed(focus(notes, 'Plan', T0 - HOUR - MIN))
  r.feed(focus(notes, 'Plan', T0, 'reconcile'))
  r.feed(focus(sheets, 'Budget', T0 + MIN))
  r.feed(focus(sheets, null, T0 + 2 * MIN))
  const { reader, db } = readOnly(r)
  try {
    assert.deepEqual(reader.titleApps(), ['Notes', 'Sheets'])
  } finally {
    db.close()
    r.close()
  }
})
