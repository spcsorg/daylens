// The month: a folder for each day, and where the time went, by site and app.
import { OTHER_PAGES, siteKey, siteTitle } from '../shared/sites.ts'
import type { SessionView } from '../shared/sessions.ts'
import type { DayPiece, MonthApp, MonthPlace, MonthView } from '../shared/today.ts'
import { dateOf, startOf, type Reader, type Span } from './queries.ts'
import { label, timedDays } from './sessions.ts'
import { isBrowser } from './work.ts'

type Named = Pick<MonthPlace, 'id' | 'name' | 'app_id' | 'site'>

/** What time counts under: the site, never the browser it was in, else the app. One name is one place, so Claude's site and app are together. */
function placing(): (x: Span) => Named {
  // Every window switch of a month asks, and there are only so many sites and apps.
  const places = new Map<string, Named>()
  return (x) => {
    const key = siteKey(x) ?? x.app_id
    let place = places.get(key)
    if (!place) {
      const name = x.site ? siteTitle(x.site, x.url) : isBrowser(x.app_name) ? OTHER_PAGES : x.app_name
      places.set(key, (place = { id: name.toLowerCase(), name, app_id: x.site || name === OTHER_PAGES ? null : x.app_id, site: x.site }))
    }
    return place
  }
}

/** The time under each key, longest first. */
function totals<T, K>(xs: readonly T[], key: (x: T) => K, ms: (x: T) => number): [K, number][] {
  const by = new Map<K, number>()
  for (const x of xs) by.set(key(x), (by.get(key(x)) ?? 0) + ms(x))
  return [...by].sort((a, b) => b[1] - a[1])
}
const length = (x: Span) => x.e - x.s

/** A day's three longest pieces of work: its sessions gathered by title, each opening at its first. */
function dayPieces(sessions: readonly SessionView[]): DayPiece[] {
  const byTitle = new Map<string, DayPiece>()
  for (const s of sessions) {
    const p = byTitle.get(s.title)
    if (p) p.ms += s.ms ?? 0
    else byTitle.set(s.title, { title: s.title, ms: s.ms ?? 0, start_ms: s.start_ms, color: s.work[0]?.color ?? 0 })
  }
  return [...byTitle.values()].sort((a, b) => b.ms - a.ms).slice(0, 3)
}

const bounds = (month: string): { first: string; count: number } => {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return { first: `${month}-01`, count: new Date(y, m, 0).getDate() }
}

export function month(r: Reader, month: string): MonthView {
  const { first, count } = bounds(month)
  const placeOf = placing()
  const { days, work } = timedDays(r, first, count)
  const spans = days.flatMap((d) => d.spans)
  const shown = new Map<string, Named>()
  for (const x of spans) {
    const p = placeOf(x)
    // An app's own icon stands for its site's too.
    if (!shown.has(p.id) || (p.app_id && !shown.get(p.id)!.app_id)) shown.set(p.id, p)
  }
  // The colour of what a place was mostly for.
  const colors = new Map<string, number>()
  for (const [id, parts] of Map.groupBy(days.flatMap((d) => d.parts), (p) => placeOf(p.x).id)) colors.set(id, totals(parts, (p) => p.color, (p) => length(p.x))[0]![0])
  const byPlace = (xs: readonly Span[]) => totals(xs, (x) => placeOf(x).id, length)
  // Every bar stacks the month's work in one order, what has no colour on top.
  const order = [...new Set(work.map((w) => w.color).filter((c) => c > 0)), 0]
  return {
    month,
    days: days.map((d) => {
      const main = totals(d.parts, (p) => p.key, (p) => length(p.x))[0]?.[0]
      const timed = new Map(totals(d.parts, (p) => p.color, (p) => length(p.x)))
      // Moments too short to be listed count as other time.
      timed.set(0, (timed.get(0) ?? 0) + d.total_ms - [...timed.values()].reduce((n, ms) => n + ms, 0))
      return {
        date: d.date,
        total_ms: d.total_ms,
        color: d.parts.find((p) => p.key === main)?.color ?? d.sessions[0]?.work[0]?.color ?? 0,
        pieces: dayPieces(d.sessions),
        work: order.filter((c) => (timed.get(c) ?? 0) > 0).map((color) => ({ color, ms: timed.get(color)! })),
        apps: byPlace(d.spans).map(([id, ms]) => ({ id, ms })),
      }
    }),
    apps: byPlace(spans).map(([id, ms]) => ({ ...shown.get(id)!, ms, color: colors.get(id) ?? 0 })),
    work,
    total_ms: days.reduce((n, d) => n + d.total_ms, 0),
    first_day: r.firstDay(),
    today: dateOf(r.now()),
  }
}

/** The ten pages or windows a site or app spent most of the month on. */
export function monthApp(r: Reader, month: string, id: string): MonthApp {
  const { first, count } = bounds(month)
  const placeOf = placing()
  const spans = r.spans(startOf(first), Math.min(startOf(first, count), r.now())).filter((x) => placeOf(x).id === id)
  const nameOf = (x: Span) => (placeOf(x).name === OTHER_PAGES && (!x.title || x.title === x.app_name) ? OTHER_PAGES : label(x))
  return { month, id, places: totals(spans, nameOf, length).slice(0, 10).map(([name, ms]) => ({ name, ms })) }
}
