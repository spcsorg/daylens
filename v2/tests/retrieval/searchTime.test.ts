import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { Reader as ScreenReader } from '../../app/reader/queries.ts'
import { DB_FILE } from '../../capture/store.ts'
import { Reader } from '../../retrieval/reader.ts'
import { searchTime } from '../../retrieval/searchTime.ts'
import { app, focus, line } from '../support/lines.ts'
import { HOUR, MIN, rig, T0 } from '../storage/support.ts'
import { page } from './support.ts'

process.env.TZ = 'Etc/GMT+5'
const DAY = 24 * HOUR
const browser = app('com.example.browser', { name: 'Kestrel' })
const editor = app('com.example.editor', { name: 'Visual Editor' })
const claude = app('com.example.claude', { name: 'Claude' })

// Forty days ago: 10 minutes on a bakery's Odoo. Two days ago: YouTube 20, Gmail 5. Today: YouTube 10, X 5, Editor 15, Claude 4 in its app and 6 on its site.
function setup() {
  const r = rig(undefined, { holdDeletions: true })
  let at = 0
  const start = (t: number) => r.feed(line('session', { state: 'unlocked', snapshot: false }, (at = t)))
  const stop = () => r.feed(line('session', { state: 'locked', snapshot: false }, at))
  const use = (a: typeof browser, title: string, mins: number, url?: string) => {
    r.feed(focus(a, title, at, 'app_changed'))
    if (url) r.store.insertObservation({ ...page(at, url, title), app_id: a.app_id, app_name: a.name })
    for (let m = 1; m <= mins; m++) r.feed(focus(a, title, at + m * MIN))
    at += mins * MIN
  }
  start(T0 - 40 * DAY)
  use(browser, 'Flour orders', 10, 'https://bakery.odoo.com/orders')
  stop()
  start(T0 - 2 * DAY)
  use(browser, 'Bread, slowly - YouTube', 20, 'https://www.youtube.com/watch?v=1')
  use(browser, 'Inbox', 5, 'https://mail.google.com/mail/u/0/')
  stop()
  start(T0)
  use(browser, 'Tides - YouTube', 10, 'https://www.youtube.com/watch?v=2')
  use(browser, 'Dana Reyes on X', 5, 'https://x.com/dana/status/1')
  use(editor, 'pricing.md - Visual Editor', 15)
  use(claude, 'Pricing tiers', 4)
  use(browser, 'Pricing tiers', 6, 'https://claude.ai/chat/1')
  stop()
  r.store.flush()
  const now = T0 + 3 * HOUR
  const reader = Reader.open(path.join(r.dir, DB_FILE))
  const sr = new ScreenReader(reader.db, () => now)
  const find = (text: string, days?: 7 | 30 | null) => sr.read(() => searchTime(reader, sr, text, days))
  return { r, find, close: () => (reader.close(), r.close()) }
}
type Found = ReturnType<typeof searchTime>
const total = (f: Found) => Math.round((f!.blocks.find((b) => b.show === 'total')?.ms ?? 0) / MIN)

test('looking up an old app skips unrelated windows but counts their time in the chart', t => {
  const r = rig()
  t.after(() => r.close())
  const db = r.storage.db
  db.exec(`
    WITH RECURSIVE days(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM days WHERE n < 364)
    INSERT INTO intervals(obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state)
      SELECT n, ${T0}+n*86400000, ${T0 + MIN}+n*86400000, -300,
        CASE WHEN n=0 THEN 'archive' ELSE 'notes' END, CASE WHEN n=0 THEN 'Archive' ELSE 'Notes' END,
        'Orders ' || n, 'ok' FROM days;
  `)
  const sr = new ScreenReader(db, () => T0 + 364 * DAY + HOUR)
  const reads = t.mock.method(sr, 'spans')
  const find = (text: string) => sr.read(() => searchTime(new Reader(db), sr, text))
  assert.deepEqual(find('Archive today')?.blocks, [])
  const found = find('Archive')!
  assert.equal(total(found), 1)
  const chart = found.blocks.find(b => b.show === 'over_time')!
  assert.equal(chart.columns.reduce((n, c) => n + c.ms, 0), 365 * MIN)
  assert.equal(chart.columns.reduce((n, c) => n + c.part!, 0), MIN)
  assert.ok(reads.mock.calls.every(c => c.result!.length <= 1), 'window details belong to the named app only')
})

test('a year chart reads totals, cutting a crossing window at the week and time away', t => {
  const r = rig()
  t.after(() => r.close())
  const db = r.storage.db
  const monday = T0 + 3 * DAY - HOUR
  r.feed(line('session', { state: 'locked', snapshot: false }, monday + MIN))
  r.feed(line('session', { state: 'unlocked', snapshot: false }, monday + 2 * MIN))
  r.store.flush()
  db.exec(`
    INSERT INTO intervals(obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name) VALUES
      (10, ${T0}, ${T0 + MIN}, -300, 'archive', 'Archive'),
      (11, ${monday - MIN}, ${monday + 3 * MIN}, -300, 'notes', 'Notes'),
      (12, ${monday + 4 * MIN}, ${monday + 5 * MIN}, -300, 'com.apple.loginwindow', 'System');
    WITH RECURSIVE days(n) AS (VALUES(4) UNION ALL SELECT n+1 FROM days WHERE n < 364)
    INSERT INTO intervals(obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name)
      SELECT 100+n, ${T0}+n*86400000, ${T0 + MIN}+n*86400000, -300, 'notes', 'Notes' FROM days;
  `)
  const sr = new ScreenReader(db, () => T0 + 364 * DAY + HOUR)
  const prepare = t.mock.method(db, 'prepare')
  const chart = sr.read(() => searchTime(new Reader(db), sr, 'Archive', null))!.blocks.find(b => b.show === 'over_time')!
  assert.deepEqual(chart.columns.slice(0, 2).map(c => c.ms), [2 * MIN, 8 * MIN])
  assert.equal(chart.columns.reduce((n, c) => n + c.ms, 0), 365 * MIN)
  assert.equal(prepare.mock.calls.filter(c => /SELECT (?:DISTINCT )?app_id\b/i.test(c.arguments[0])).length, 1, 'reuse the app list for system windows')
  assert.ok(prepare.mock.calls.some(c => /sum\(.*end_wall_ms/i.test(c.arguments[0])), 'SQLite totals the chart without returning every interval')
})

test('Google’s editors are each their own, though they share an address', () => {
  const s = setup()
  const use = (title: string, url: string, from: number, mins: number) => {
    s.r.feed(focus(browser, title, from, 'app_changed'))
    s.r.store.insertObservation({ ...page(from, url, title), app_id: browser.app_id, app_name: browser.name })
    for (let m = 1; m <= mins; m++) s.r.feed(focus(browser, title, from + m * MIN))
  }
  s.r.feed(line('session', { state: 'unlocked', snapshot: false }, T0 + HOUR))
  use('Flour orders - Google Sheets', 'https://docs.google.com/spreadsheets/u/0/d/2/edit', T0 + HOUR, 6)
  s.r.store.flush()
  assert.equal(s.find('docs.google.com')?.name, 'Google Sheets', 'the address finds the one that was used')
  use('Flour prices - Google Docs', 'https://docs.google.com/document/d/1/edit', T0 + HOUR + 6 * MIN, 9)
  s.r.feed(line('session', { state: 'locked', snapshot: false }, T0 + HOUR + 15 * MIN))
  s.r.store.flush()
  for (const [text, name, mins] of [['google docs', 'Google Docs', 9], ['google sheets', 'Google Sheets', 6], ['docs.google.com', 'Google Docs', 9]] as const) {
    const f = s.find(text)
    assert.deepEqual([f?.name, f && total(f), f?.site], [name, mins, 'docs.google.com'], text)
  }
  assert.equal(s.find('google slides'), null)
  s.close()
})

test('time in a site, typed any way, is its total, its days and its pages', () => {
  const s = setup()
  for (const text of ['time in YouTube', 'youtube', 'youtube.com', 'https://www.youtube.com/', 'how long did I spend on youtube?', 'how much time have I spent on YouTube', 'time in you', 'yuotube', 'yutube', 'time in youtubee']) {
    const f = s.find(text)
    assert.deepEqual([f?.name, f && total(f), f?.site], ['YouTube', 30, 'youtube.com'], text)
  }
  assert.equal(s.find('youtubee'), null, 'a letter too many is another word until time is asked for')
  const f = s.find('time in you')!
  assert.deepEqual(f.blocks.map((b) => b.show), ['total', 'over_time'])
  assert.deepEqual(f.rows.map((r) => [r.name, r.ms / MIN, r.url]), [['Bread, slowly', 20, 'https://www.youtube.com/watch?v=1'], ['Tides', 10, 'https://www.youtube.com/watch?v=2']])
  assert.equal(f.full, 'time in YouTube')
  assert.equal(s.find('youtub')!.full, 'YouTube')
  assert.equal(s.find('yuotube')!.full, null, 'a slip is understood, not finished')
  s.close()
})

test('a browser’s time is the sites in it, never one lump', () => {
  const s = setup()
  const f = s.find('time in kestrel')!
  assert.deepEqual([f.name, total(f), f.site], ['Kestrel', 46, null])
  assert.deepEqual(f.rows.map((r) => [r.name, r.ms / MIN, r.url]), [['YouTube', 30, null], ['Claude', 6, null], ['Gmail', 5, null], ['X', 5, null]], 'longest first')
  s.close()
})

test('part of a name is enough, and what was last used long ago is still found', () => {
  const s = setup()
  const f = s.find('odoo')!
  assert.deepEqual((f.blocks[1] as { of: unknown }).of, { name: 'odoo.com', app_id: null, site: 'bakery.odoo.com' }, 'its bars know whose they are')
  assert.deepEqual([f.name, f.site, total(f), f.days], ['odoo.com', 'bakery.odoo.com', 10, null])
  assert.equal(s.find('odoo.com')!.name, 'odoo.com')
  assert.equal(s.find('editor')!.name, 'Visual Editor')
  assert.equal(s.find('google'), null, 'Gmail is not Google')
  assert.equal(s.find('od'), null, 'two letters could be the start of anything')
  const c = s.find('claude')!
  assert.deepEqual([total(c), c.app_id, c.site], [10, 'com.example.claude', 'claude.ai'], 'its app and its site are one thing, opened where most of the time was')
  assert.equal(s.find('x')!.name, 'X')
  for (const text of ['', 'e', 'pricing tiers draft', 'time in Nowhere', 'com', 'time in']) assert.equal(s.find(text), null, text)
  s.close()
})

test('the days typed or chosen narrow it', () => {
  const s = setup()
  const today = s.find('youtube today')!
  assert.deepEqual([total(today), today.from, today.to, today.asked], [10, '2026-10-16', '2026-10-16', true])
  assert.deepEqual(today.blocks.map((b) => b.show), ['total'])
  assert.equal(total(s.find('time in youtube this week')!), 30)
  assert.equal(total(s.find('time in youtube last month')!), 0)
  assert.deepEqual([s.find('odoo', 7)!.name, s.find('odoo', 7)!.blocks], ['odoo.com', []], 'nothing in those days keeps what was asked for')
  assert.equal(total(s.find('odoo', null)!), 10)
  assert.equal(s.find('youtube')!.asked, false)
  s.close()
})

test('the closest name wins, and choosing days never changes whose time it is', () => {
  const s = setup()
  const at = T0 - 20 * DAY
  s.r.feed(line('session', { state: 'unlocked', snapshot: false }, at))
  let t = at
  const use = (id: string, name: string, title: string, mins: number, url?: string) => {
    const a = app(id, { name })
    s.r.feed(focus(a, title, t, 'app_changed'))
    if (url) s.r.store.insertObservation({ ...page(t, url, title), app_id: a.app_id, app_name: a.name })
    for (let m = 1; m <= mins; m++) s.r.feed(focus(a, title, t + m * MIN))
    t += mins * MIN
  }
  use('com.example.mail', 'Mail', 'Inbox', 3)
  use('com.example.youth', 'Youth Notes', 'Plan', 50)
  use('com.example.zed', 'Zed Preview', 'main.ts', 30)
  use('com.example.zed', 'Zed', 'notes.ts', 5)
  use('com.example.browser', 'Kestrel', 'Calendar', 7, 'https://app.hey.com/calendar')
  use('com.example.browser', 'Kestrel', 'general', 9, 'https://app.slack.com/client/1')
  s.r.feed(line('session', { state: 'locked', snapshot: false }, t))
  s.r.store.flush()
  const names = (texts: string[]) => texts.map((x) => [x, s.find(x)?.name])
  assert.deepEqual(names(['mail', 'gmail', 'you', 'zed', 'hey', 'slack', 'slack.com', 'app.slack.com']), [['mail', 'Mail'], ['gmail', 'Gmail'], ['you', 'Youth Notes'], ['zed', 'Zed'], ['hey', 'hey.com'], ['slack', 'Slack'], ['slack.com', 'Slack'], ['app.slack.com', 'Slack']])
  assert.deepEqual([s.find('you', 7)!.name, s.find('you', 7)!.blocks, total(s.find('you', null)!)], ['Youth Notes', [], 50])
  assert.equal(total(s.find('zed')!), 35, 'an app keeps its time when its name changes')
  assert.deepEqual([s.find('app'), s.find('stack')], [null, null], 'words that only look like a name are left to the search')
  assert.equal(s.find('time in stack')!.name, 'Slack')
  s.close()
})

test('what is being deleted is not named', () => {
  const s = setup()
  s.r.clock.t = T0 + 3 * HOUR
  s.r.storage.deleteSite('youtube.com')
  assert.equal(s.find('time in YouTube'), null)
  assert.deepEqual(s.find('kestrel')!.rows.map((r) => r.name), ['Claude', 'Gmail', 'X'])
  const chart = s.find('odoo')!.blocks.find(b => b.show === 'over_time')!
  assert.equal(chart.columns.reduce((n, c) => n + c.ms, 0), 45 * MIN, 'the year’s totals also hide the deleted site')
  s.close()
})

test('an advancing retention clock cannot make the selected app exceed the chart total', t => {
  const r = rig()
  t.after(() => r.close())
  const db = r.storage.db
  db.exec(`
    INSERT OR REPLACE INTO settings(key,value,updated_wall_ms) VALUES ('retention_days','30',0);
    INSERT INTO intervals(obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name) VALUES
      (1, ${T0}, ${T0+MIN}, -300, 'notes','Notes'),
      (2, ${T0+2*MIN}, ${T0+3*MIN}, -300, 'notes','Notes');
  `)
  let now = T0 + 30 * DAY
  const sr = new ScreenReader(db, () => ++now)
  const chart = sr.read(() => searchTime(new Reader(db), sr, 'Notes', null))!.blocks.find(b => b.show === 'over_time')!
  assert.equal(chart.columns.reduce((n,c) => n + c.ms, 0), chart.columns.reduce((n,c) => n + c.part!, 0))
})
