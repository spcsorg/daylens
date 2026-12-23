// The Apps screen's reads: time by app over a day or a week, and one app's detail.
import { KNOWN_BROWSER_APP_IDS, KNOWN_BROWSER_EXES } from '../../capture/defaults.ts'
import { basename } from '../../capture/normalize.ts'
import type { AppDetail, AppsQuery, AppsView } from '../shared/apps.ts'
import type { Source } from '../shared/types.ts'
import { label } from './sessions.ts'
import { dateOf, HOUR_MS, hourStarts, spread, startOf, type Handlers, type Reader, type Span } from './queries.ts'

const spansOf = (r: Reader, from: string, days: number): Span[] => {
  const [lo, hi] = [startOf(from), Math.min(startOf(from, days), r.now())]
  return hi > lo ? r.spans(lo, hi) : []
}

const eachDay = (spans: readonly Span[], from: string, days: number) => {
  const starts = Array.from({ length: days }, (_, i) => startOf(from, i))
  return spread(spans, starts).map((ms, i) => ({ date: dateOf(starts[i]!), ms }))
}

export function appsView(r: Reader, from: string, days: number, spans = spansOf(r, from, days)): AppsView {
  const now = r.now()
  const perDay = eachDay(spans, from, days).map((d) => ({ date: d.date, total_ms: d.ms }))
  const apps = r.appTotals(spans)
  return { from, days, apps, total_ms: apps.reduce((n, a) => n + a.ms, 0), per_day: perDay, first_day: r.firstDay(), today: dateOf(now) }
}

export function app(r: Reader, id: string, from: string, days: number): AppDetail | null {
  const spans = spansOf(r, from, days).filter((x) => x.app_id === id)
  if (spans.length === 0) return null
  const hours = new Map<number, number>()
  for (const x of spans) for (const h of hourStarts(x.s, x.e)) hours.set(h, (hours.get(h) ?? 0) + Math.min(x.e, h + HOUR_MS) - Math.max(x.s, h))
  const perDay = eachDay(spans, from, days).filter((d) => d.ms > 0)
  const total = spans.reduce((n, x) => n + (x.e - x.s), 0)
  // On Windows and Linux an app's identifier is its path.
  const browser = KNOWN_BROWSER_APP_IDS.has(id.toLowerCase()) || KNOWN_BROWSER_EXES.has(basename(id)) || spans.some((x) => x.url !== null)
  const sources = r.sources(spans, spans).filter((s) => s.title !== s.app.name || s.url !== null)
  return {
    app: { id, name: spans[0]!.app_name, ms: total },
    hours: [...hours].map(([start_ms, ms]) => ({ start_ms, ms })).sort((a, b) => a.start_ms - b.start_ms),
    per_day: perDay,
    // A browser whose pages couldn't be timed shows the ones its history holds.
    sources: pages(browser && sources.length === 0 ? r.visitSources(r.visits(startOf(from), Math.min(startOf(from, days), r.now())).filter((v) => v.app_id === id)) : sources),
    browser,
  }
}

/** One row per page as a person reads it: titles that differ only in what label() drops, such as an unread count, are one page. */
function pages(sources: Source[]): AppDetail['sources'] {
  const by = new Map<string, AppDetail['sources'][number]>()
  for (const s of sources) {
    const name = label({ title: s.title, site: s.site, app_name: s.app.name })
    const key = s.site ? `${s.site}\u0000${name}` : `${s.url ?? ''}\u0000${s.title}`
    const same = by.get(key)
    if (same) Object.assign(same, { ms: same.ms + s.ms, first_ms: Math.min(same.first_ms, s.first_ms), last_ms: Math.max(same.last_ms, s.last_ms) })
    else by.set(key, { ...s, label: name })
  }
  return [...by.values()].sort((a, b) => b.ms - a.ms)
}

export const apps: Handlers<AppsQuery> = {
  apps: ({ record }, q) => appsView(record, q.from, q.days),
  app: ({ record }, q) => app(record, q.id, q.from, q.days),
}
