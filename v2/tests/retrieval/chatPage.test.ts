import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import type { PageBlock } from '../../app/shared/page.ts'
import { DB_FILE } from '../../capture/store.ts'
import { AssistantStore } from '../../retrieval/assistantStore.ts'
import { runReadTool, screens, ToolInputError, type ToolContext } from '../../retrieval/assistantTools.ts'
import { CHAT_READS } from '../../retrieval/chat.ts'
import { month } from '../../app/reader/month.ts'
import { pageOf } from '../../retrieval/chatPage.ts'
import { wordsOf } from '../../retrieval/ownPage.ts'
import { Reader } from '../../retrieval/reader.ts'
import { app, focus, line } from '../support/lines.ts'
import { HOUR, MIN, rig, T0 } from '../storage/support.ts'
import { day, page as seen } from './support.ts'

process.env.TZ = 'Etc/GMT+5'
const DATE = '2026-10-16'
const DAY = 24 * HOUR
const chrome = app('com.google.Chrome', { name: 'Chrome' })
const editor = app('com.example.editor', { name: 'Editor' })

// The day of support.ts (Editor 20 min, Chrome on docs.example.com 10, Notes 1), then 15 minutes on YouTube an hour later.
function setup() {
  const r = rig()
  day(r)
  const at = T0 + 2 * HOUR
  r.feed(line('session', { state: 'unlocked', snapshot: false }, at))
  r.feed(focus(chrome, 'Bread, slowly - YouTube', at, 'app_changed'))
  r.store.insertObservation(seen(at, 'https://www.youtube.com/watch?v=1', 'Bread, slowly - YouTube'))
  for (let m = 1; m <= 15; m++) r.feed(focus(chrome, 'Bread, slowly - YouTube', at + m * MIN))
  r.feed(line('session', { state: 'locked', snapshot: false }, at + 15 * MIN))
  r.store.flush()
  r.clock.t = T0 + 5 * HOUR
  const file = path.join(r.dir, DB_FILE)
  const reader = Reader.open(file)
  const log = AssistantStore.open(file, () => r.clock.t)
  const ctx: ToolContext = { reader, log, assistant: 'Chat with Claude Code', limits: { perGroup: 5, maxDays: 7 }, now: () => r.clock.t, factsOnly: true }
  const make = (blocks: object[], more: object = {}) => pageOf({ title: 'Where my time goes', blocks, ...more }, screens(ctx), r.clock.t)
  const one = <K extends PageBlock['show']>(show: K, block: object, more: object = {}) => {
    const b = make([block], more).page.blocks[0]!
    assert.equal(b.show, show)
    return b as Extract<PageBlock, { show: K }>
  }
  return { r, ctx, make, one, close: () => (reader.close(), log.close(), r.close()) }
}
const mins = (rows: { name: string; ms: number }[]) => rows.map((r) => [r.name, Math.round(r.ms / MIN)])

test('every amount on a page is Daylens’s own count, the one Apps shows', () => {
  const s = setup()
  const apps = runReadTool('get_apps', {}, s.ctx) as { total_minutes: number; apps: { name: string; minutes: number }[]; sites: { site: string; minutes: number }[] }
  assert.equal(Math.round(s.one('total', { show: 'total' }).ms / MIN), apps.total_minutes)
  assert.deepEqual(apps.apps.map((a) => [a.name, a.minutes]), [['Chrome', 25], ['Editor', 20], ['Notes', 1]])
  // A browser's time is under the sites it went to.
  assert.deepEqual(mins(s.one('rows', { show: 'apps' }).rows), [['Editor', 20], ['YouTube', 15], ['docs.example.com', 10], ['Notes', 1]])
  assert.deepEqual(mins(s.one('rows', { show: 'apps', app: 'Chrome' }).rows), [['YouTube', 15], ['docs.example.com', 10]])
  assert.equal(Math.round(s.one('total', { show: 'total' }).ms / MIN), 46)
  assert.deepEqual(mins(s.one('rows', { show: 'sites' }).rows), [['YouTube', 15], ['docs.example.com', 10]])
  assert.deepEqual(apps.sites, [{ site: 'youtube.com', minutes: 15 }, { site: 'docs.example.com', minutes: 10 }])
  const lists = (...blocks: object[]) => s.make(blocks).page.blocks.map((b) => b.show === 'rows' && [b.title, b.rows.map((r) => r.name)])
  assert.deepEqual(lists({ show: 'apps' }, { show: 'sites' }), [['Apps', ['Editor', 'Notes']], ['Sites', ['YouTube', 'docs.example.com']]], 'no site is on a page twice')
  assert.deepEqual(lists({ show: 'apps', app: 'Chrome' }, { show: 'sites', app: 'Chrome' })[0], ['Apps and sites in Chrome', ['YouTube', 'docs.example.com']], 'a browser has nothing but its sites')
  assert.deepEqual(lists({ show: 'apps' }, { show: 'sites', app: 'Chrome' })[0], ['Apps and sites', ['Editor', 'YouTube', 'docs.example.com', 'Notes']])
  const top = s.one('rows', { show: 'apps', top: 1 })
  assert.deepEqual([mins(top.rows), top.rest!.count, Math.round(top.rest!.ms / MIN)], [[['Editor', 20]], 3, 26])
  assert.deepEqual(mins(s.one('rows', { show: 'things', site: 'YouTube' }).rows), [['Bread, slowly', 15]])
  s.close()
})

test('groups count every moment once, a site before the app it was open in, and show what is left', () => {
  const s = setup()
  const groups = [{ name: 'Browsing', apps: ['Chrome'] }, { name: 'Writing', apps: ['editor', 'Quill'], sites: ['https://docs.example.com/'] }]
  const { page, missing } = s.make([{ show: 'groups', groups }])
  const b = page.blocks[0] as Extract<PageBlock, { show: 'groups' }>
  assert.deepEqual(mins(b.groups), [['Writing', 30], ['Browsing', 15], ['Other', 1]])
  assert.deepEqual(b.groups.map((g) => g.color), [1, 2, 0])
  assert.deepEqual(mins(b.groups[0]!.rows), [['Editor', 20], ['docs.example.com', 10]])
  assert.deepEqual(missing, ['quill'])
  const parts = s.make([{ show: 'groups', groups: [{ name: 'Browsing', sites: ['example.com'] }, { name: 'Writing', sites: ['docs.example.com'] }] }]).page.blocks[0] as Extract<PageBlock, { show: 'groups' }>
  assert.deepEqual(mins(parts.groups), [['Writing', 10], ['Other', 36]], 'a site’s own address before what it is part of')
  s.close()
})

test('time is laid out by day, then by week and by month as the span grows, and none is lost', () => {
  const s = setup()
  const total = s.one('total', { show: 'total' }).ms
  const sum = (b: Extract<PageBlock, { show: 'over_time' }>, of: 'ms' | 'part') => b.columns.reduce((n, c) => n + c[of]!, 0)
  const days = s.one('over_time', { show: 'over_time', app: 'chrome' })
  assert.deepEqual([days.unit, days.columns.length, sum(days, 'ms'), Math.round(sum(days, 'part') / MIN)], ['day', 1, total, 25])
  // Across midnight, and long after.
  for (const [at, minutes] of [[T0 + 23 * HOUR - 10 * MIN, 20], [T0 + 100 * DAY, 5], [T0 + 500 * DAY, 5]] as const) {
    s.r.feed(line('session', { state: 'unlocked', snapshot: false }, at))
    for (let m = 0; m <= minutes; m++) s.r.feed(focus(editor, 'Notes on bread - Editor', at + m * MIN))
    s.r.feed(line('session', { state: 'locked', snapshot: false }, at + minutes * MIN))
    s.r.store.flush()
    s.r.clock.t = at + HOUR
    const all = s.one('over_time', { show: 'over_time' })
    assert.equal(sum(all, 'ms'), s.one('total', { show: 'total' }).ms)
    if (at === T0 + 23 * HOUR - 10 * MIN) assert.equal(s.one('total', { show: 'total' }).days, 2)
    if (at === T0 + 23 * HOUR - 10 * MIN) assert.deepEqual(all.columns.map((c) => [c.from, Math.round(c.ms / MIN)]), [[DATE, 56], ['2026-10-17', 10]])
  }
  assert.equal(s.one('over_time', { show: 'over_time' }).unit, 'month')
  assert.equal(s.one('over_time', { show: 'over_time' }, { to: '2027-02-01' }).unit, 'week')
  const week = s.one('hours', { show: 'hours_of_day' }, { to: DATE }).week
  assert.deepEqual([Math.round(week[4]![1]! / MIN), Math.round(week[4]![3]! / MIN)], [31, 15], 'a Friday, at 1 and 3 AM')
  s.close()
})

test('an app is found by its id when that is a path, as on Linux and Windows', () => {
  const s = setup()
  const at = T0 + 3 * HOUR
  s.r.feed(line('session', { state: 'unlocked', snapshot: false }, at))
  for (let m = 0; m <= 5; m++) s.r.feed(focus(app('/usr/bin/Letters', { name: 'Letters' }), 'To the bakery', at + m * MIN))
  s.r.feed(line('session', { state: 'locked', snapshot: false }, at + 5 * MIN))
  s.r.store.flush()
  assert.deepEqual(mins(s.one('rows', { show: 'apps', app: '/usr/bin/Letters' }).rows), [['Letters', 5]])
  s.close()
})

test('an amount the AI wrote, a name that matches nothing and a time with no record are refused with what to do', () => {
  const s = setup()
  const refused = (blocks: object[], why: RegExp, more: object = {}) => assert.throws(() => s.make(blocks, more), (e) => e instanceof ToolInputError && why.test(e.message))
  for (const text of ['You spent 66 hours in Chrome.', 'About 40% of it.', 'Some 15 min a day']) refused([{ show: 'text', text }], /leave it out, since Daylens fills in every number/)
  assert.doesNotThrow(() => s.make([{ show: 'text', text: 'The top 10 since 2026, main work first.' }]))
  refused([{ show: 'apps', app: 'Quill' }], /nothing was recorded for Quill/)
  s.r.clock.t = T0 + 2 * DAY
  refused([{ show: 'total' }], /nothing was recorded in that time/, { from: '2026-10-17', to: '2026-10-17' })
  refused([{ show: 'pie' }], /show must be one of/)
  refused([], /blocks must be/)
  s.close()
})

test('one lookup of app totals covers the whole record, however long', () => {
  const s = setup()
  const late = T0 + 40 * DAY
  s.r.feed(line('session', { state: 'unlocked', snapshot: false }, late))
  for (let m = 0; m <= 9; m++) s.r.feed(focus(editor, 'Notes on bread - Editor', late + m * MIN))
  s.r.feed(line('session', { state: 'locked', snapshot: false }, late + 9 * MIN))
  s.r.store.flush()
  s.r.clock.t = late + HOUR
  const all = runReadTool('get_apps', {}, s.ctx) as { total_minutes: number; per_day: { date: string; minutes: number }[] }
  assert.equal(all.total_minutes, 46 + 9)
  assert.equal(all.per_day.length, 41)
  assert.equal(all.per_day.reduce((n, d) => n + d.minutes, 0), 55)
  const early = runReadTool('get_apps', { from: '2015-01-01' }, s.ctx) as { per_day: { date: string }[] }
  assert.equal(early.per_day[0]!.date, DATE, 'not from before anything was recorded')
  assert.throws(() => runReadTool('list_days', { from: DATE, to: '2026-11-25' }, s.ctx), /at most 7 days/)
  s.close()
})

test('a spreadsheet’s time is Google Sheets’, on a page and in Month alike', () => {
  const s = setup()
  const at = T0 + 3 * HOUR
  s.r.feed(line('session', { state: 'unlocked', snapshot: false }, at))
  for (const [n, title, url] of [[0, 'Flour prices - Google Docs', 'https://docs.google.com/document/d/1/edit'], [1, 'Flour orders - Google Sheets', 'https://docs.google.com/spreadsheets/d/2/edit'], [2, 'Not found', 'https://docs.google.com/constructor']] as const) {
    const from = at + [0, 9, 15][n]! * MIN
    s.r.feed(focus(chrome, title, from, 'app_changed'))
    s.r.store.insertObservation(seen(from, url, title))
    for (let m = 1; m <= [9, 6, 1][n]!; m++) s.r.feed(focus(chrome, title, from + m * MIN))
  }
  s.r.feed(line('session', { state: 'locked', snapshot: false }, at + 16 * MIN))
  s.r.store.flush()
  const google = (rows: { name: string; ms: number }[]) => mins(rows.filter((r) => r.name.startsWith('Google')))
  // An address none of its editors has is Docs’.
  const both = [['Google Docs', 10], ['Google Sheets', 6]]
  assert.deepEqual(google(s.one('rows', { show: 'sites' }).rows), both)
  assert.deepEqual(google(month(screens(s.ctx), DATE.slice(0, 7)).apps), both)
  assert.deepEqual(google(s.one('rows', { show: 'sites' }, { without: { sites: ['Google Sheets'] } }).rows), both.slice(0, 1))
  // What the AI is told for each is what its card shows.
  const told = runReadTool('get_apps', {}, s.ctx) as { sites: { site: string; minutes: number }[] }
  for (const [site, name, minutes] of [['docs.google.com', 'Google Docs', 10], ['Google Sheets', 'Google Sheets', 6]] as const) {
    assert.equal(told.sites.find((x) => x.site === site)?.minutes, minutes)
    assert.equal(Math.round(s.one('total', { show: 'total', site }).ms / MIN), minutes)
    assert.equal(s.one('over_time', { show: 'over_time', site }).title, `${name}, by day`)
  }
  s.close()
})

test('a total over more than 31 days is the one Month shows, to the minute', () => {
  const s = setup()
  // One stretch crosses the end of a month, one is in the month after.
  for (const [at, minutes] of [[new Date(2026, 9, 31, 23, 40).getTime(), 47], [new Date(2026, 11, 4, 9).getTime(), 33]] as const) {
    s.r.feed(line('session', { state: 'unlocked', snapshot: false }, at))
    for (let m = 0; m <= minutes; m++) s.r.feed(focus(editor, 'Notes on bread - Editor', at + m * MIN))
    s.r.feed(line('session', { state: 'locked', snapshot: false }, at + minutes * MIN))
    s.r.store.flush()
    s.r.clock.t = at + HOUR
  }
  const months = ['2026-10', '2026-11', '2026-12'].map((m) => month(screens(s.ctx), m).total_ms)
  assert.deepEqual(months.map((ms) => Math.round(ms / MIN)), [66, 27, 33])
  const all = months.reduce((n, ms) => n + ms, 0)
  assert.equal(s.one('total', { show: 'total' }).ms, all)
  assert.equal((runReadTool('get_apps', {}, s.ctx) as { total_minutes: number }).total_minutes, Math.round(all / MIN))
  assert.equal(s.one('total', { show: 'total' }, { from: '2026-11-01', to: '2026-11-30' }).ms, months[1], 'and one month alone')
  s.close()
})

test('the same page can be asked for as a pie, over time, or without something', () => {
  const s = setup()
  const next = T0 + DAY
  s.r.feed(line('session', { state: 'unlocked', snapshot: false }, next))
  for (let m = 0; m <= 12; m++) s.r.feed(focus(editor, 'Notes on bread - Editor', next + m * MIN))
  s.r.feed(line('session', { state: 'locked', snapshot: false }, next + 12 * MIN))
  s.r.store.flush()
  s.r.clock.t = next + HOUR
  const groups = [{ name: 'Browsing', sites: ['YouTube'] }, { name: 'Writing', apps: ['Editor'], sites: ['docs.example.com'] }]
  const bar = s.one('groups', { show: 'groups', groups })
  assert.deepEqual([bar.as, bar.over], ['bar', null])
  assert.deepEqual(s.one('groups', { show: 'groups', as: 'pie', groups }), { ...bar, as: 'pie' })
  const over = s.one('groups', { show: 'groups', as: 'columns', groups })
  assert.deepEqual(over.groups, bar.groups)
  assert.deepEqual(over.over!.columns.map((c) => [c.from, ...c.ms.map((ms) => Math.round(ms / MIN))]), [[DATE, 30, 15, 1], ['2026-10-17', 12, 0, 0]])
  assert.equal(s.one('groups', { show: 'groups', as: 'columns', groups }, { to: DATE }).as, 'bar', 'one day has nothing to compare')
  assert.equal(s.one('rows', { show: 'apps', as: 'pie', top: 30 }).as, 'pie')
  assert.equal(s.one('over_time', { show: 'over_time', as: 'line' }).as, 'columns', 'two points make no line')

  const { page, missing } = s.make([{ show: 'total' }, { show: 'groups', groups }, { show: 'apps' }], { without: { sites: ['YouTube', 'example.org'] } })
  assert.deepEqual([page.without, missing], [['YouTube'], ['example.org']])
  const [total, left, rows] = page.blocks as [Extract<PageBlock, { show: 'total' }>, Extract<PageBlock, { show: 'groups' }>, Extract<PageBlock, { show: 'rows' }>]
  assert.equal(Math.round(total.ms / MIN), 43)
  assert.deepEqual(mins(left.groups), [['Writing', 42], ['Other', 1]])
  assert.deepEqual(rows.rows.map((r) => r.name), ['Editor', 'docs.example.com', 'Notes'])
  assert.throws(() => s.make([{ show: 'total' }], { without: { apps: ['Chrome', 'Editor', 'Notes'] } }), /nothing is left/)
  s.close()
})

test('a pie adds up to all of its time, however many slices it folds, and leaving a site out takes all its addresses', () => {
  const s = setup()
  let at = T0 + 3 * HOUR
  s.r.feed(line('session', { state: 'unlocked', snapshot: false }, at))
  const visit = (url: string, seconds: number) => {
    s.r.feed(focus(chrome, url, at, 'app_changed'))
    s.r.store.insertObservation(seen(at, url, url))
    for (const end = at + seconds * 1000; at < end; ) s.r.feed(focus(chrome, url, (at = Math.min(at + MIN, end))))
  }
  for (const site of ['zoom.us', 'app.zoom.us', 'a.example.org', 'b.example.org', 'c.example.org', 'google.com', 'mail.google.com']) visit(`https://${site}/`, 120)
  for (const site of ['d.example.org', 'e.example.org', 'f.example.org']) visit(`https://${site}/`, 25)
  s.r.feed(line('session', { state: 'locked', snapshot: false }, at))
  s.r.store.flush()
  const { page } = s.make([{ show: 'total' }, { show: 'apps', as: 'pie', top: 30 }, { show: 'apps' }], { without: { sites: ['zoom.us', 'google.com'] } })
  const [total, pie, bars] = page.blocks as [Extract<PageBlock, { show: 'total' }>, Extract<PageBlock, { show: 'rows' }>, Extract<PageBlock, { show: 'rows' }>]
  assert.equal(pie.rows.length, 6)
  for (const b of [pie, bars]) assert.equal(b.rows.reduce((n, r) => n + r.ms, b.rest!.ms), total.ms)
  assert.deepEqual(page.without, ['Zoom', 'Google'])
  const names = bars.rows.map((r) => r.name)
  assert.ok(names.includes('Gmail') && !names.includes('Zoom') && !names.includes('Google'), names.join())
  s.close()
})

test('a month asked for whole has its days to come, and is still dated by what was counted', () => {
  const s = setup()
  const { page } = s.make([{ show: 'own', html: '<i data-each="day"><b data-show="number"></b> <b data-show="time"></b></i>' }], { from: DATE, to: '2026-10-31' })
  const own = page.blocks[0] as Extract<PageBlock, { show: 'own' }>
  assert.equal(own.nodes.length, 16)
  assert.match(wordsOf(own.nodes, (ms) => `${Math.round(ms / MIN)}m`), /^16\s+46m\s+17\s+18\s+19\s/)
  assert.equal(page.to, DATE)
  s.close()
})

test('time goes to Daylens’s own kinds of work unless the AI names others, the same on the page and in get_apps', () => {
  const s = setup()
  const { groups } = s.one('groups', { show: 'groups' })
  assert.deepEqual(groups.map((g) => [g.name, Math.round(g.ms / MIN), g.color]), [['Music and video', 15, 7], ['Web', 10, 6], ['Documents', 1, 3], ['Other', 20, 8]])
  assert.deepEqual(groups[0]!.rows.map((r) => r.name), ['YouTube'])
  const { kinds } = runReadTool('get_apps', {}, s.ctx) as { kinds: { kind: string; minutes: number }[] }
  assert.deepEqual(kinds.map((k) => [k.kind, k.minutes]), groups.map((g) => [g.name, Math.round(g.ms / MIN)]))
  s.close()
})

test('one site has one number, whichever part of a page it is in', () => {
  const s = setup()
  let at = T0 + 4 * HOUR
  s.r.feed(line('session', { state: 'unlocked', snapshot: false }, at))
  for (const [host, n] of [['app.slack.com', 20], ['acme.slack.com', 10]] as const) {
    s.r.feed(focus(chrome, host, at, 'app_changed'))
    s.r.store.insertObservation(seen(at, `https://${host}/`, host))
    for (const end = at + n * MIN; at < end; ) s.r.feed(focus(chrome, host, (at += MIN)))
  }
  s.r.feed(line('session', { state: 'locked', snapshot: false }, at))
  s.r.store.flush()
  const { blocks } = s.make([{ show: 'sites' }, { show: 'total', site: 'app.slack.com' }, { show: 'own', html: '<b data-site="app.slack.com" data-show="time"></b>' }]).page
  const [sites, total, own] = blocks as [Extract<PageBlock, { show: 'rows' }>, Extract<PageBlock, { show: 'total' }>, Extract<PageBlock, { show: 'own' }>]
  assert.deepEqual(mins(sites.rows)[0], ['Slack', 30])
  assert.equal(Math.round(total.ms / MIN), 30)
  assert.equal(wordsOf(own.nodes, (ms) => `${Math.round(ms / MIN)}`).trim(), '30')
  s.close()
})

test('making a page is logged with what it showed, and tells the AI the same numbers', () => {
  const s = setup()
  const out = runReadTool('make_page', { title: 'Where my time goes', blocks: [{ show: 'total' }, { show: 'sites' }] }, s.ctx, CHAT_READS) as { made: boolean; shows: unknown[] }
  assert.equal(out.made, true)
  assert.deepEqual(out.shows, [{ show: 'total', time: '46m', days: 1 }, { title: 'Sites', rows: [['YouTube', '15m'], ['docs.example.com', '10m']] }])
  const read = s.r.q<{ id: number; tool: string }>('SELECT id, tool FROM assistant_reads ORDER BY id').at(-1)!
  assert.equal(read.tool, 'make_page')
  assert.deepEqual(s.r.q<{ site: string }>('SELECT site FROM assistant_read_items WHERE read_id = ? AND site IS NOT NULL ORDER BY site', read.id).map((x) => x.site), ['docs.example.com', 'youtube.com'])
  runReadTool('make_page', { title: 'x', blocks: [{ show: 'over_time', site: 'YouTube' }] }, s.ctx, CHAT_READS)
  assert.deepEqual(s.r.q('SELECT app_id, site FROM assistant_read_items WHERE read_id = (SELECT max(id) FROM assistant_reads) ORDER BY site'), [{ app_id: 'com.google.chrome', site: null }, { app_id: null, site: 'youtube.com' }], 'counted but not named on the page, so deleting it still finds the answer')
  assert.throws(() => runReadTool('make_page', { title: 'x', blocks: [{ show: 'total' }] }, s.ctx), /there is no tool make_page/, 'only Chat has it')
  s.close()
})
