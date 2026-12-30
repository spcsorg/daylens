// The time on the app or site typed in Search, answered from the record as the person types. No AI.
import type { SearchTime } from '../app/shared/search.ts'
import { GOOGLE_EDITORS, siteHost, siteKey, siteTitle } from '../app/shared/sites.ts'
import { dateOf, startOf, type Reader as ScreenReader, type Span } from '../app/reader/queries.ts'
import { things } from './assistantTools.ts'
import { byWhere, overTime, plainSite, sum, time, totalOf, within } from './chatPage.ts'
import type { Reader } from './reader.ts'

const MINUTE = 60_000
const ROWS = 5
// Parts of an address that name no one: what comes before a company's own part, and what ends one, as in .co.uk.
const BEFORE = /^(?:app|web|en|m)\.(?=.*\.)/
const ENDS = new Set(['com', 'co', 'org', 'net', 'gov', 'edu', 'ac', 'or', 'ne', 'go'])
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

/** Whether `b` is `a` with two letters swapped or, in a longer word, one left out; when `loose`, with any one letter wrong. "stack", "canvas" and "liner" are words before they are Slack, Canva and Linear. */
function slip(a: string, b: string, loose: boolean): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const [x, y] = [a.slice(i), b.slice(i)]
  return ((loose || b.length > 5) && x.slice(1) === y) || (loose && (x === y.slice(1) || x.slice(1) === y.slice(1))) || (x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2))
}

/** How well a name fits what was typed, best first; null when it doesn't. */
function fit(name: string, typed: string, loose: boolean): number | null {
  const n = name.toLowerCase()
  if (n === typed) return 0
  if (typed.length < 3) return null
  if (n.startsWith(typed)) return 1
  if (n.split(' ').some((w) => w.startsWith(typed))) return 2
  return typed.length > 4 && slip(n, typed, loose) ? 3 : null
}

interface Named {
  name: string
  fit: number
  apps: Set<string>
  sites: Set<string>
}

/** The apps and sites a name could mean. An app and a site of the same name are one thing. `loose` also takes a name with one letter wrong. */
function named(apps: ReturnType<Reader['apps']>, sites: string[], typed: string, loose: boolean): Named[] {
  const all = new Map<string, Named>()
  const add = (name: string, words: string[], of: { app: string } | { site: string }) => {
    const best = Math.min(...words.map((w) => fit(w, typed, loose) ?? Infinity))
    if (best === Infinity) return
    const key = name.toLowerCase()
    const had = all.get(key) ?? { name, fit: best, apps: new Set(), sites: new Set() }
    all.set(key, had)
    had.fit = Math.min(had.fit, best)
    if ('site' in of) had.sites.add(of.site)
    else had.apps.add(of.app)
  }
  for (const a of apps) if (a.app_name) add(a.app_name, [a.app_name], { app: a.app_id })
  for (const site of sites) {
    const parts = site.split('.')
    // "odoo" also means acme.odoo.com.
    for (let i = parts.length - 2; i > 0; i--) {
      const root = parts.slice(i).join('.')
      if (!ENDS.has(parts[i]!) && within(site, root)) add(siteTitle(root), [siteTitle(root), root], { site })
    }
    const [title, address] = [siteTitle(site), typed === site ? site : site.replace(BEFORE, '')]
    add(title, title === site ? [address] : [title, address], { site })
    if (site === 'docs.google.com') for (const editor of GOOGLE_EDITORS) add(editor, typed === site ? [editor, site] : [editor], { site: editor })
  }
  return [...all.values()]
}

// By the app's id: an app keeps its time when it changes its name.
const isIn = (n: Named) => (x: Span) => n.apps.has(x.app_id) || (n.sites.has(siteKey(x) ?? ''))

/** What is left of them from `at` on. */
const since = (spans: readonly Span[], at: number) => spans.filter((x) => x.e > at).map((x) => (x.s < at ? { ...x, s: at } : x))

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
  const apps = reader.apps()
  const could = named(apps, reader.sites(), typed, asked.asked)
  if (could.length === 0) return null
  const first = sr.firstDay()
  if (!first) return null
  const all = startOf(first)
  const back = (n: number) => Math.max(all, startOf(dateOf(now), 1 - n))
  const from = asked.from ?? (days === null ? all : back(days ?? 30))

  // The closest name that has any time, and of names as close, the one with the most.
  const most = (spans: readonly Span[]) => {
    const apps = tally(spans, (x) => x.app_id)
    const sites = tally(spans, siteKey)
    const n = could
      .map((n) => ({ n, ms: [...[...n.apps].map((a) => apps.get(a)), ...[...n.sites].map((s) => sites.get(s))].reduce<number>((ms, t) => ms + (t ?? 0), 0) }))
      .filter((x) => x.ms > 0)
      .sort((a, b) => a.n.fit - b.n.fit || b.ms - a.ms)[0]?.n
    return n && { n, on: spans.filter(isIn(n)) }
  }
  let start = from
  // Choosing other days never changes whose time it is, so the name is always picked from the same ones.
  const usual = asked.from ?? back(30)
  const only = { asOf: now, apps: could.flatMap(n => [...n.apps]), sites: could.flatMap(n => [...n.sites].map(siteHost)) }
  const wide = sr.spans(Math.min(from, usual), asked.to, only)
  const spans = from > usual ? since(wide, from) : wide
  let found = most(usual > from ? since(wide, usual) : wide)
  let on = found ? spans.filter(isIn(found.n)) : []
  if (!found) {
    const ever = from === all && asked.to === now ? spans : sr.spans(all, now, only)
    found = most(ever)
    if (!found) return null
    if (asked.from === null && days !== 7 && days !== 30) [start, on] = [all, found.on]
  }

  const { n } = found
  const app = found.on.filter((x) => n.apps.has(x.app_id))
  // What goes by one name as an app and a site opens where most of its time was.
  const site = time(app) * 2 > time(found.on) ? null : longest(found.on, (x) => x.site)
  const app_id = longest(app, (x) => x.app_id)
  // An app is a browser when most of its time was on sites: its time is theirs.
  const browser = n.sites.size === 0 && time(found.on.filter((x) => x.site)) * 2 > time(found.on)
  const listed = browser
    ? sum(on, byWhere).filter((r) => r.site).map((r) => ({ ...r, app_name: null, url: null, last_ms: null }))
    : things(sr, on).map((t) => ({ name: t.title, app_id: t.app_id, app_name: t.app, site: t.site, ms: t.ms, url: t.url, last_ms: t.last_ms }))
  const until = Math.max(asked.to, start + 1)
  const background = (starts: number[]) => sr.activity(starts, until, apps, Math.min(start, usual), now)
  const total = totalOf(on, dateOf(start), until)
  const starts = n.name.toLowerCase().startsWith(typed) && text.toLowerCase().endsWith(typed)
  return {
    name: n.name,
    app_id,
    site,
    full: starts ? text.slice(0, -typed.length) + n.name : null,
    asked: asked.asked,
    from: dateOf(start),
    to: dateOf(until - 1),
    days: start === all && days !== 7 && days !== 30 ? null : (days ?? 30),
    dated: asked.from !== null,
    blocks: on.length === 0 ? [] : [total, ...(dateOf(start) === dateOf(until - 1) ? [] : [overTime(background, { spans: on, of: { name: n.name, app_id, site } }, dateOf(start), until, '')])],
    rows: listed.filter((r) => r.ms >= MINUTE).slice(0, ROWS),
  }
}
