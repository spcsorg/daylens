// What an update draws and reads: the real screens in React on a stand-in page, which has no layout of its own.
import assert from 'node:assert/strict'
import path from 'node:path'
import { after, test } from 'node:test'
import type { SessionView } from '../../app/shared/sessions.ts'

type Handler = (e: unknown) => void

class Target {
  heard = new Map<string, Set<Handler>>()
  added = 0
  addEventListener(kind: string, fn: Handler) {
    this.added++
    this.heard.set(kind, (this.heard.get(kind) ?? new Set()).add(fn))
  }
  removeEventListener(kind: string, fn: Handler) {
    this.heard.get(kind)?.delete(fn)
  }
  fire(kind: string, e: object = {}) {
    for (const fn of [...(this.heard.get(kind) ?? [])]) fn(e)
  }
}

let reads = 0
class El extends Target {
  nodeType = 1
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  childNodes: El[] = []
  parentNode: El | null = null
  attributes = new Map<string, string>()
  style: Record<string, unknown> = { setProperty() {} }
  scrollTop = 0
  scrollLeft = 0
  scrollHeight = 0
  clientHeight = 0
  scrollWidth = 0
  clientWidth = 0
  nodeValue = ''
  nodeName: string
  tagName: string
  constructor(name: string) {
    super()
    this.nodeName = this.tagName = name.toUpperCase()
  }
  get ownerDocument() { return page }
  get parentElement() { return this.parentNode }
  get firstChild(): El | null { return this.childNodes[0] ?? null }
  get dataset() { return Object.fromEntries([...this.attributes].filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5), v])) }
  get textContent(): string { return this.nodeValue + this.childNodes.map((c) => c.textContent).join('') }
  set textContent(text: string) { this.childNodes = text ? [Object.assign(new El('#text'), { nodeType: 3, nodeValue: text })] : [] }
  setAttribute(k: string, v: unknown) { this.attributes.set(k, String(v)) }
  removeAttribute(k: string) { this.attributes.delete(k) }
  insertBefore(el: El, before: El | null) {
    el.parentNode?.removeChild(el)
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, el)
    el.parentNode = this
    return el
  }
  appendChild(el: El) { return this.insertBefore(el, null) }
  removeChild(el: El) {
    this.childNodes.splice(this.childNodes.indexOf(el), 1)
    el.parentNode = null
    return el
  }
  contains(el: El | null): boolean { return el === this || this.childNodes.some((c) => c.contains(el)) }
  has(name: string) { return (this.attributes.get('class') ?? '').split(' ').includes(name) }
  all(name: string): El[] { return this.childNodes.flatMap((c) => [...(c.has(name) ? [c] : []), ...c.all(name)]) }
  closest(selector: string): El | null { return this.has(selector.slice(1)) ? this : (this.parentNode?.closest(selector) ?? null) }
  querySelector(): El | null { return null }
  querySelectorAll(): El[] { return [] }
  matches() { return false }
  setPointerCapture() {}
  hasPointerCapture() { return false }
  focus() {}
  animate() { return { finished: Promise.resolve(), cancel() {} } }
  // A week's columns stand 100 apart; everything else covers them all.
  getBoundingClientRect() {
    if (this.has('week-day')) reads++
    const i = this.has('week-day') ? this.parentNode!.all('week-day').indexOf(this) : -1
    return i < 0 ? new Rect(0, 0, 700, 2000) : new Rect(i * 100, 0, 100, 2000)
  }
  /** What React gave this element, such as the handler for a pointer going down on it. */
  get props(): Record<string, (e: unknown) => void> {
    return (this as unknown as Record<string, never>)[Object.keys(this).find((k) => k.startsWith('__reactProps'))!]!
  }
}
class Rect {
  x: number
  y: number
  width: number
  height: number
  constructor(x: number, y: number, width: number, height: number) {
    ;[this.x, this.y, this.width, this.height] = [x, y, width, height]
  }
  get left() { return this.x }
  get top() { return this.y }
  get right() { return this.x + this.width }
  get bottom() { return this.y + this.height }
}

const body = new El('body')
const page = Object.assign(new Target(), {
  nodeType: 9, nodeName: '#document', fonts: { status: 'loaded', ready: Promise.resolve() }, hidden: false, body, documentElement: new El('html'), activeElement: body,
  createElement: (name: string) => new El(name),
  createElementNS: (_: string, name: string) => new El(name),
  createTextNode: (text: string) => Object.assign(new El('#text'), { nodeType: 3, nodeValue: text }),
  querySelector: () => null,
  querySelectorAll: (selector: string) => body.all(selector.slice(1)),
  elementFromPoint: () => null,
})

// Frames wait until the test draws one.
let frames = new Map<number, () => void>()
let id = 0
const asked: { q: string }[] = []
let answer: (q: { q: string }) => unknown = () => null
let hear: Handler[] = []
const win = Object.assign(new Target(), {
  document: page, innerWidth: 700, HTMLIFrameElement: class {}, setTimeout, clearTimeout,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  daylens: {
    platform: 'darwin',
    shell: () => new Promise(() => {}),
    onShell: () => () => {},
    query: async (q: { q: string }) => (asked.push(q), structuredClone(answer(q))),
    onReader: (fn: Handler) => (hear.push(fn), () => (hear = hear.filter((f) => f !== fn))),
  },
})
Object.assign(globalThis, {
  window: win, document: page, HTMLElement: El, Element: El, DOMRect: Rect, matchMedia: win.matchMedia, IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: { getItem: () => null, setItem() {} },
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  requestAnimationFrame: (fn: () => void) => (frames.set(++id, fn), id),
  cancelAnimationFrame: (n: number) => frames.delete(n),
})

const { createServer } = await import('vite')
const vite = await createServer({ configFile: path.resolve(import.meta.dirname, '../../app/vite.config.ts'), logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
after(() => vite.close())
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const load = (file: string) => vite.ssrLoadModule(`/src/${file}`)
const { keep, useQuery } = await load('lib/api.ts')
const { CalendarContext } = await load('screens/today/SessionGesture.tsx')
const { DayFolder } = await load('screens/today/DayFolder.tsx')
const { SessionCard } = await load('screens/today/SessionCard.tsx')
const { SessionDay } = await load('screens/today/SessionDay.tsx')
const { SessionWeek } = await load('screens/today/SessionWeek.tsx')
const { changing } = await load('screens/today/Today.tsx')
const { ToastHost } = await load('ui/overlays.tsx')

const draw = async () => {
  const now = frames
  frames = new Map()
  await act(async () => now.forEach((fn) => fn()))
}
const calendar = { selected: null, select() {}, save() {} }
/** Draws a screen, and again for each `show`. */
async function screen(of: () => unknown, context: object = calendar) {
  const root = createRoot(body.appendChild(new El('div')) as never)
  const show = () => act(async () => root.render(createElement(ToastHost, null, createElement(CalendarContext.Provider, { value: context }, of() as never))))
  await show()
  return { show, close: async () => { await act(async () => root.unmount()); body.childNodes = []; frames.clear() } }
}

const at = (hour: number, day = 3) => new Date(2031, 2, day, hour).getTime()
const session = (hour: number, name: string, day = 3): SessionView => ({ start_ms: at(hour, day), end_ms: at(hour + 1, day), ms: 3_600_000, current: false, title: `${name} at ${hour}`, summary: null, hour_ms: null, edited: false, work: [{ key: `p:${name}`, name, color: 1, ms: 3_600_000 }], places: [] })
const week = () => ({ start: '2031-03-03', today: '2031-03-09', work: [], days: Array.from({ length: 7 }, (_, i) => ({ date: `2031-03-0${3 + i}`, total_ms: 3_600_000, sessions: [session(9, 'memo', 3 + i), session(11, 'site', 3 + i)] })) })
const nothing = () => {}

test('an answer that says the same is the same object, and one that differs keeps what didn’t change', () => {
  const was = week()
  assert.equal(keep(was, structuredClone(was)), was)
  const next = structuredClone(was)
  next.days[6]!.sessions[1]!.title = 'Renamed'
  const kept = keep(was, next)
  assert.deepEqual(kept, next)
  assert.equal(kept.days[0], was.days[0])
  assert.equal(kept.days[6]!.sessions[0], was.days[6]!.sessions[0])
  assert.notEqual(kept.days[6]!.sessions[1], was.days[6]!.sessions[1])
})

test('a kept answer is never stale: fields and rows that come or go, null, and bytes', () => {
  const pairs: [unknown, unknown][] = [
    [{ a: 1 }, { a: 1, b: undefined }], [{ a: 1, b: undefined }, { a: 1 }], [{ a: 1 }, { b: 1 }], [[1, 2], [1]], [[1], [1, 2]], [[], {}], [{}, []],
    [null, {}], [{ a: null }, { a: {} }], [{ a: {} }, { a: null }], [new Uint8Array([1]), new Uint8Array([2])], ['1', 1],
  ]
  for (const [was, next] of pairs) assert.deepEqual(keep(was, next), next)
})

test('activity that changes nothing draws nothing, and a change draws once', async () => {
  let rec = { pause: null as null | object, agents: [{ agent: 'codex', state: 'off' }], first_day: '2031-02-01' }
  answer = () => rec
  let drawn = 0
  const Inside = ({ rec }: { rec: unknown }) => (drawn++, createElement('p', null, JSON.stringify(rec)))
  const Shell = () => createElement(Inside, { rec: useQuery({ q: 'recording' }, { live: true }).data })
  const s = await screen(() => createElement(Shell))
  const before = drawn
  asked.length = 0
  for (let i = 0; i < 5; i++) await act(async () => hear.forEach((fn) => fn({ e: 'activity' })))
  assert.equal(asked.length, 5)
  assert.equal(drawn, before)
  rec = { ...rec, pause: { since_ms: 1, until_ms: null } }
  await act(async () => hear.forEach((fn) => fn({ e: 'activity' })))
  assert.equal(drawn, before + 1)
  assert.match(body.textContent, /since_ms/)
  await s.close()
})

test('asking again gives a new answer even when it says the same, so a timer waiting on it is set again', async () => {
  answer = () => [{ id: 1 }]
  const seen = new Set<unknown>()
  let again = nothing
  const Requests = () => {
    const { data, refetch } = useQuery({ q: 'assistant_requests' })
    again = refetch
    if (data) seen.add(data)
    return null
  }
  const s = await screen(() => createElement(Requests))
  assert.equal(seen.size, 1)
  await act(async () => again())
  assert.equal(seen.size, 2)
  await s.close()
})

test('activity is followed for the day, week and month it can change, and for a little after they end', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2031, 2, 5, 12) })
  const live = (day: string) => (['day', 'week', 'month'] as const).map((scope) => changing(scope, day))
  assert.deepEqual(live('2031-03-05'), [true, true, true])
  assert.deepEqual(live('2031-03-04'), [false, true, true])
  assert.deepEqual(live('2031-03-02'), [false, false, true])
  assert.deepEqual(live('2031-02-28'), [false, false, false])
  // Just past midnight the day before still says "Now".
  t.mock.timers.setTime(new Date(2031, 2, 6, 0, 5).getTime())
  assert.deepEqual([changing('day', '2031-03-05'), changing('day', '2031-03-06')], [true, true])
  t.mock.timers.setTime(new Date(2031, 2, 6, 0, 11).getTime())
  assert.equal(changing('day', '2031-03-05'), false)
})

for (const scope of ['day', 'week'] as const)
  test(`a session that grows is the only one of its ${scope} drawn again`, async () => {
    let data = week()
    const el = () => (scope === 'day'
      ? createElement(SessionDay, { day: { ...data.days[0]!, today: data.today }, nav, setNav: nothing, onAsk: nothing, onMark: nothing, notice: null })
      : createElement(SessionWeek, { week: data, setNav: nothing, onAsk: nothing, onMark: nothing, notice: null }))
    const nav = { date: '2031-03-03', scope: 'day', openHour: null }
    const s = await screen(el)
    const rows = body.all(scope === 'day' ? 'session' : 'week-session')
    assert.equal(rows.length, scope === 'day' ? 2 : 14)
    // React gives an element new props each time its component draws.
    const props = rows.map((r) => r.props)
    const next = structuredClone(data)
    next.days[0]!.sessions[1]!.end_ms += 60_000
    data = keep(data, next)
    await s.show()
    assert.deepEqual(rows.flatMap((r, i) => (r.props === props[i] ? [] : [i])), [1])
    await s.close()
  })

test('today’s folder grows without starting its cards over, and other days’ folders aren’t drawn', async () => {
  const piece = (title: string, ms = 3_600_000) => ({ title, ms, start_ms: at(9), color: 1 })
  let days = [{ date: '2031-03-03', pieces: [piece('Memo'), piece('Site')] }, { date: '2031-03-04', pieces: [piece('Call'), piece('Notes')] }]
  const s = await screen(() => days.map((d) => createElement(DayFolder, { key: d.date, date: d.date, isToday: d.date === '2031-03-04', total: d.pieces[0]!.ms, color: 1, pieces: d.pieces, setNav: nothing })))
  const [past, today] = body.all('day-folder') as [El, El]
  await act(async () => today.props.onFocus!({ target: { matches: () => true } }))
  const settle = frames.size
  assert.equal(settle, 1, 'the cards are fanning out')
  const drawn = past.props
  // A move paints as it starts.
  const painted: string[] = []
  for (const card of today.all('df-card')) card.style = new Proxy(card.style, { set: (o, k, v) => (k === 'transform' && painted.push(v as string), Reflect.set(o, k, v)) })
  const next = structuredClone(days)
  next[1]!.pieces[0]!.ms += 60_000
  days = keep(days, next)
  await s.show()
  assert.match(today.textContent, /1h 1m/)
  assert.deepEqual(painted, [])
  assert.equal(past.props, drawn)
  await s.close()
})

test('an open session listens for keys once, however often it updates', async () => {
  answer = () => ({ start_ms: at(9), groups: [], edit_id: null })
  let s = session(9, 'memo')
  const shown = await screen(() => createElement(SessionCard, { s, onClose: nothing }))
  const added = win.added
  for (let i = 1; i <= 5; i++) {
    s = { ...s, title: `Memo ${i}` }
    await shown.show()
  }
  assert.equal(win.added, added)
  await shown.close()
})

test('a drag measures the week’s columns once until it scrolls, draws once a frame, and saves where it was let go', async (t) => {
  // A session can't be moved past now.
  t.mock.timers.enable({ apis: ['Date'], now: at(20, 9) })
  const saved: { start_ms: number }[] = []
  const s = await screen(() => createElement('div', { className: 'calendar-view' }, createElement(SessionWeek, { week: week(), setNav: nothing, onAsk: nothing, onMark: nothing, notice: null })), { ...calendar, save: (_: unknown, next: { start_ms: number }) => saved.push(next) })
  const block = body.all('week-session')[0]!
  const scroller = body.all('scroll')[0]!
  const move = (x: number, y: number) => ({ pointerId: 1, clientX: x, clientY: y })
  await act(async () => block.props.onPointerDown!({ ...move(50, 500), pointerType: 'mouse', button: 0, currentTarget: block, target: block, nativeEvent: move(50, 500) }))
  reads = 0
  for (let y = 505; y < 560; y += 5) await act(async () => block.fire('pointermove', move(50, y)))
  assert.equal(frames.size, 1)
  await draw()
  const ghost = body.all('session-drag')[0]!
  assert.equal(reads, 7)
  const drawn = ghost.props
  // A pixel on is the same five minutes.
  await act(async () => block.fire('pointermove', move(50, 556)))
  await draw()
  assert.equal(ghost.props, drawn)
  assert.equal(reads, 7)
  await act(async () => scroller.fire('scroll'))
  await draw()
  assert.equal(reads, 14)
  // Let go before the last move's frame: a day and an hour on.
  await act(async () => {
    block.fire('pointermove', move(150, 562))
    block.fire('pointerup', move(150, 562))
  })
  assert.deepEqual(saved.map((x) => x.start_ms), [at(10, 4)])
  assert.equal(frames.size, 0)
  await s.close()
})

test('Escape pressed before a drag has drawn a frame still cancels it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at(20, 9) })
  const saved: unknown[] = []
  const s = await screen(() => createElement('div', { className: 'calendar-view' }, createElement(SessionWeek, { week: week(), setNav: nothing, onAsk: nothing, onMark: nothing, notice: null })), { ...calendar, save: (...x: unknown[]) => saved.push(x) })
  const block = body.all('week-session')[0]!
  const move = (y: number) => ({ pointerId: 1, clientX: 50, clientY: y })
  await act(async () => block.props.onPointerDown!({ ...move(500), pointerType: 'mouse', button: 0, currentTarget: block, target: block, nativeEvent: move(500) }))
  await act(async () => block.fire('pointermove', move(562)))
  await act(async () => win.fire('keydown', { key: 'Escape', preventDefault: nothing, stopPropagation: nothing }))
  await act(async () => block.fire('pointerup', move(562)))
  await draw()
  assert.deepEqual(saved, [])
  assert.equal(body.all('session-drag').length, 0)
  await s.close()
})

test('Approvals draws the visible part of a 100-person queue and opens the last sheet', async () => {
  const { Approvals } = await load('screens/firm/Approvals.tsx')
  const people = Array.from({ length: 100 }, (_, i) => ({
    memberId: String(i), name: `Member ${i}`, status: i === 99 ? 'approved' : 'submitted', sheet: { id: String(i), version: i === 99 ? 2 : 1 },
    hours: 8, billableHours: 8, trackedSeconds: 28800, unattributedSeconds: 0,
  }))
  Object.assign(win.daylens, { action: async ({ page, query }: { page: string; query: { id: string } }) => ({
    ok: true, result: { data: page === 'approvals' ? { people, waitingElsewhere: [] } : { id: query.id, version: 1, status: 'submitted', rows: [] } },
  }) })
  let nav: { week: null; open: string | null } = { week: null, open: null }
  const shown = await screen(() => createElement(Approvals, { nav, setNav: (n: typeof nav) => { nav = n }, admin: false, timeZone: 'UTC' }))
  const list = body.all('apps-list')[0]!
  list.clientHeight = 620
  await act(async () => list.fire('scroll'))
  assert.ok(list.all('firm-row').length >= 10 && list.all('firm-row').length < 25)
  assert.equal(list.all('app-row-name')[0]!.textContent, 'Member 0')
  list.scrollTop = 5578
  await act(async () => list.fire('scroll'))
  assert.equal(list.all('app-row-name').at(-1)!.textContent, 'Member 99')
  list.all('firm-row').at(-1)!.props.onClick!({})
  await shown.show()
  assert.equal(body.all('app-name')[0]!.textContent, 'Member 99')
  assert.doesNotMatch(body.all('app-detail')[0]!.textContent, /Send back/)
  assert.match(body.all('app-detail')[0]!.textContent, /Try again/)
  await shown.close()
})
