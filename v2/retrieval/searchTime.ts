// The time on the app or site typed in Search, answered from the record as the person types. No AI.
import type { SearchTime } from '../app/shared/search.ts'
import { siteTitle } from '../app/shared/siteTitle.ts'
import { dateOf, startOf, type Reader as ScreenReader, type Span } from '../app/reader/queries.ts'
import { things } from './assistantTools.ts'
import { byWhere, overTime, plainSite, sum, time, totalOf, within } from './chatPage.ts'
import type { Reader } from './reader.ts'

const MINUTE = 60_000
const ROWS = 5
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

const ASKED = /^(?:how (?:long|much time)(?: (?:did|do|have|had|was|am|were) i)?(?: (?:spend|spent|been|be))?|(?:my |total )?time(?: spent)?)(?: (?:in|on|at|with|using))? +/i
const WHEN = new RegExp(` +(?:(today|yesterday)|(this|last) (week|month|year)|in (${MONTHS.join('|')})(?: (\\d{4}))?)$`, 'i')

/** What was typed, apart: the name in it, the days it says, and whether it plainly asks for time. */
function parse(text: string, now: number): { name: string; from: number | null; to: number; asked: boolean } {
  const plain = text.trimStart().replace(/\s*\?\s*$/, '')
  const when = WHEN.exec(plain)
  const name = (when ? plain.slice(0, when.index) : plain).replace(ASKED, '')
  const asked = when !== null || ASKED.test(plain)
  if (!when) return { name, from: null, to: now, asked }
  const [, day, which, unit, month, year] = when.map((w) => w?.toLowerCase())
  const d = new Date(now)
  const back = which === 'last' ? 1 : 0
  const span = (from: number, to: number) => ({ name, from, to: Math.min(to, now), asked })
  if (day) return day === 'today' ? span(startOf(dateOf(now)), now) : span(startOf(dateOf(now), -1), startOf(dateOf(now)))
  if (unit === 'week') {
    const monday = -((d.getDay() + 6) % 7) - 7 * back
    return span(startOf(dateOf(now), monday), startOf(dateOf(now), monday + 7))
  }
  const y = year ? Number(year) : d.getFullYear() - (unit === 'year' ? back : month && MONTHS.indexOf(month) > d.getMonth() ? 1 : 0)
  if (unit === 'year') return span(new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime())
  const m = month ? MONTHS.indexOf(month) : d.getMonth() - back
  return span(new Date(y, m, 1).getTime(), new Date(y, m + 1, 1).getTime())
}

/** Whether they differ by one letter: another, one more, one less, or two swapped. */
function slip(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const [x, y] = [a.slice(i), b.slice(i)]
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1) || (x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2))
}

/** How well a name fits what was typed, best first; null when it doesn't. */
function fit(name: string, typed: string): number | null {
  const n = name.toLowerCase()
  if (n === typed) return 0
  if (typed.length < 3) return null
  if (n.startsWith(typed)) return 1
  if (n.split(' ').some((w) => w.startsWith(typed))) return 2
  return typed.length > 4 && slip(n, typed) ? 3 : null
}

interface Named {
  name: string
  fit: number
  app: boolean
  sites: Set<string>
}

/** The apps and sites a name could mean. An app and a site of the same name are one thing. */
function named(reader: Reader, typed: string): Named[] {
  const all = new Map<string, Named>()
  const add = (name: string, fits: (number | null)[], site: string | null) => {
    const best = Math.min(...fits.map((f) => f ?? Infinity))
    if (best === Infinity) return
    const key = name.toLowerCase()
    const had = all.get(key) ?? { name, fit: best, app: false, sites: new Set() }
    all.set(key, had)
    had.fit = Math.min(had.fit, best)
    if (site) had.sites.add(site)
    else had.app = true
  }
  for (const a of reader.apps()) if (a.app_name) add(a.app_name, [fit(a.app_name, typed)], null)
  for (const site of reader.sites()) {
    const parts = site.split('.')
    add(siteTitle(site), [fit(siteTitle(site), typed), fit(site, typed), fit(parts[0]!, typed)], site)
    // "odoo" also means acme.odoo.com, but the end of an address, as in .com or .co.uk, names nothing.
    for (let i = 1; i < parts.length - 1; i++) {
      const root = parts.slice(i).join('.')
      if (parts[i]!.length > 3 && within(site, root)) add(siteTitle(root), [fit(siteTitle(root), typed), fit(root, typed), fit(parts[i]!, typed)], site)
    }
  }
  return [...all.values()]
}

const isIn = (n: Named) => {
  const name = n.name.toLowerCase()
  return (x: Span) => (n.app && x.app_name.toLowerCase() === name) || (x.site !== null && n.sites.has(x.site))
}

const tally = (spans: readonly Span[], of: (x: Span) => string | null) => {
  const all = new Map<string, number>()
  for (const x of spans) {
    const k = of(x)
    if (k) all.set(k, (all.get(k) ?? 0) + x.e - x.s)
  }
  return all
}

const longest = (spans: readonly Span[], of: (x: Span) => string | null) => [...tally(spans, of)].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null

/** `days` is how many to look back, null for all of them; left out, the last 30, or all when those have none of it. */
export function searchTime(reader: Reader, sr: ScreenReader, text: string, days?: 7 | 30 | null): SearchTime | null {
  const now = sr.now()
  const asked = parse(text, now)
  const typed = plainSite(asked.name)
  if (!typed) return null
  const could = named(reader, typed)
  if (could.length === 0) return null
  const first = sr.firstDay()
  if (!first) return null
  const all = startOf(first)
  const from = asked.from ?? (days === null ? all : Math.max(all, startOf(dateOf(now), 1 - (days ?? 30))))

  // The closest name that has any time, and of names as close, the one with the most.
  const most = (spans: readonly Span[]) => {
    const apps = tally(spans, (x) => x.app_name.toLowerCase())
    const sites = tally(spans, (x) => x.site)
    const n = could
      .map((n) => ({ n, ms: (n.app ? (apps.get(n.name.toLowerCase()) ?? 0) : 0) + [...n.sites].reduce((ms, s) => ms + (sites.get(s) ?? 0), 0) }))
      .filter((x) => x.ms > 0)
      .sort((a, b) => a.n.fit - b.n.fit || b.ms - a.ms)[0]?.n
    return n && { n, on: spans.filter(isIn(n)) }
  }
  let start = from
  let spans = sr.spans(from, asked.to)
  let found = most(spans)
  let on = found?.on ?? []
  if (!found) {
    const ever = from === all && asked.to === now ? spans : sr.spans(all, now)
    found = most(ever)
    if (!found) return null
    if (asked.from === null && days === undefined) [start, spans, on] = [all, ever, found.on]
  }

  const { n } = found
  const called = n.name.toLowerCase()
  const app = found.on.filter((x) => x.app_name.toLowerCase() === called)
  // What goes by one name as an app and a site opens where most of its time was.
  const site = time(app) * 2 > time(found.on) ? null : longest(found.on, (x) => x.site)
  // An app is a browser when most of its time was on sites: its time is theirs.
  const browser = n.sites.size === 0 && time(found.on.filter((x) => x.site)) * 2 > time(found.on)
  const listed = browser
    ? sum(on, byWhere).filter((r) => r.site).map((r) => ({ ...r, app_name: null, url: null, last_ms: null }))
    : things(sr, on).map((t) => ({ name: t.title, app_id: t.app_id, app_name: t.app, site: t.site, ms: t.ms, url: t.url, last_ms: t.last_ms }))
  const until = Math.max(asked.to, start + 1)
  const total = totalOf(on, dateOf(start), until)
  const starts = n.name.toLowerCase().startsWith(typed) && text.toLowerCase().endsWith(typed)
  return {
    name: n.name,
    app_id: longest(app, (x) => x.app_id),
    site,
    full: starts ? text.slice(0, -typed.length) + n.name : null,
    asked: asked.asked,
    from: dateOf(start),
    to: dateOf(until - 1),
    days: start === all && days !== 7 && days !== 30 ? null : (days ?? 30),
    dated: asked.from !== null,
    blocks: on.length === 0 ? [] : [total, ...(dateOf(start) === dateOf(until - 1) ? [] : [overTime(spans, on, dateOf(start), until, '')])],
    rows: listed.filter((r) => r.ms >= MINUTE).slice(0, ROWS),
  }
}
