// Time by app over some days, and one app's detail, for assistants; and for the Apps screen the same by site and app.
import { KNOWN_BROWSER_APP_IDS, KNOWN_BROWSER_EXES } from '../../capture/defaults.ts'
import { basename } from '../../capture/normalize.ts'
import { matchesSite } from '../../storage/rules.ts'
import type { AppDetail, AppsQuery, AppsView, Labelled, PlaceDetail, PlacesView } from '../shared/apps.ts'
import { OTHER_PAGES, siteKey } from '../shared/sites.ts'
import type { Source } from '../shared/types.ts'
import { length, placesOf, placing } from './places.ts'
import { label } from './sessions.ts'
import { dateOf, HOUR_MS, hourStarts, spread, startOf, type Handlers, type Reader, type Span } from './queries.ts'

const spansOf = (r: Reader, from: string, days: number): Span[] => {
  const [lo, hi] = [startOf(from), Math.min(startOf(from, days), r.now())]
  return hi > lo ? r.spans(lo, hi) : []
}

const visitsOf = (r: Reader, from: string, days: number) => r.visits(startOf(from), Math.min(startOf(from, days), r.now()))

const eachDay = (spans: readonly Span[], from: string, days: number) => {
  const starts = Array.from({ length: days }, (_, i) => startOf(from, i))
  return spread(spans, starts).map((ms, i) => ({ date: dateOf(starts[i]!), ms }))
}

const overview = (r: Reader, from: string, days: number, spans: readonly Span[]) => ({
  from,
  days,
  total_ms: spans.reduce((n, x) => n + length(x), 0),
  per_day: eachDay(spans, from, days).map((d) => ({ date: d.date, total_ms: d.ms })),
  first_day: r.firstDay(),
  today: dateOf(r.now()),
})

export function appsView(r: Reader, from: string, days: number, spans = spansOf(r, from, days)): AppsView {
  return { ...overview(r, from, days, spans), apps: r.appTotals(spans) }
}

export function placesView(r: Reader, from: string, days: number): PlacesView {
  const spans = spansOf(r, from, days)
  return { ...overview(r, from, days, spans), places: placesOf(spans) }
}

/** One row per page as a person reads it: titles that differ only in what label() drops, such as an unread count, are one page. */
function pages(sources: Source[]): Labelled[] {
  const by = new Map<string, Labelled>()
  for (const s of sources) {
    const name = label({ title: s.title, site: s.site, app_name: s.app.name, url: s.url })
    const key = s.site ? `${siteKey(s)}\u0000${name}` : `${s.url ?? ''}\u0000${s.title}`
    const same = by.get(key)
    if (same) Object.assign(same, { ms: same.ms + s.ms, first_ms: Math.min(same.first_ms, s.first_ms), last_ms: Math.max(same.last_ms, s.last_ms) })
    else by.set(key, { ...s, label: name })
  }
  return [...by.values()].sort((a, b) => b.ms - a.ms)
}

/** The hours and days these were in, and their pages and windows; `browsers` are those whose history to list when they have none. */
function use(r: Reader, spans: readonly Span[], from: string, days: number, browsers: ReadonlySet<string>) {
  const hours = new Map<number, number>()
  for (const x of spans) for (const h of hourStarts(x.s, x.e)) hours.set(h, (hours.get(h) ?? 0) + Math.min(x.e, h + HOUR_MS) - Math.max(x.s, h))
  const timed = r.sources(spans, spans).filter((s) => s.title !== s.app.name || s.url !== null)
  const sources = timed.length > 0 || browsers.size === 0 ? timed : r.visitSources(visitsOf(r, from, days).filter((v) => browsers.has(v.app_id)))
  return {
    hours: [...hours].map(([start_ms, ms]) => ({ start_ms, ms })).sort((a, b) => a.start_ms - b.start_ms),
    per_day: eachDay(spans, from, days).filter((d) => d.ms > 0),
    sources: pages(sources),
  }
}

export function app(r: Reader, id: string, from: string, days: number): AppDetail | null {
  const spans = spansOf(r, from, days).filter((x) => x.app_id === id)
  if (spans.length === 0) return null
  // On Windows and Linux an app's identifier is its path.
  const browser = KNOWN_BROWSER_APP_IDS.has(id.toLowerCase()) || KNOWN_BROWSER_EXES.has(basename(id)) || spans.some((x) => x.url !== null)
  return { app: { id, name: spans[0]!.app_name, ms: spans.reduce((n, x) => n + length(x), 0) }, ...use(r, spans, from, days, new Set(browser ? [id] : [])) }
}

export function place(r: Reader, id: string, from: string, days: number): PlaceDetail | null {
  const all = spansOf(r, from, days)
  const placeOf = placing()
  const spans = all.filter((x) => placeOf(x).id === id)
  const found = placesOf(all, placeOf).find((p) => p.id === id)
  if (!found) return null
  const other = found.name === OTHER_PAGES
  // A browser with any page timed has its pages under their own sites; its other time may be private.
  const timed = new Set(all.filter((x) => x.site !== null).map((x) => x.app_id))
  const browsers = new Set(other ? spans.map((x) => x.app_id).filter((a) => !timed.has(a)) : [])
  const sites = [...new Set(spans.flatMap((x) => x.site ?? []))]
  // An address takes its parts with it, so m.youtube.com goes with youtube.com.
  const addresses = sites.filter((s) => !sites.some((t) => t !== s && matchesSite(s, t)))
  const owns = new Set(spans.filter((x) => x.site === null).map((x) => x.app_id))
  // Pages only the browser's history has go too.
  const every = other ? [] : [...all, ...visitsOf(r, from, days).map((v) => ({ ...v, s: v.t, e: v.t }))]
  const gone = (x: Span) => owns.has(x.app_id) || addresses.some((s) => matchesSite(x.site, s))
  const goes = new Set(every.filter(gone).map((x) => placeOf(x).id))
  const also = placesOf(every, placeOf).filter((p) => p.id !== id && goes.has(p.id)).map((p) => p.name)
  return {
    place: found,
    ...use(r, spans, from, days, browsers),
    removes: other ? [] : [...[...owns].map((app_id) => ({ kind: 'app' as const, app_id })), ...addresses.map((site) => ({ kind: 'site' as const, site }))],
    also,
  }
}

export const apps: Handlers<AppsQuery> = {
  apps: ({ record }, q) => placesView(record, q.from, q.days),
  app: ({ record }, q) => place(record, q.id, q.from, q.days),
}
