// Today's reads: an open hour, what Search calls Recent, the week and the month.
import { OTHER_PAGES } from '../shared/sites.ts'
import type { Source } from '../shared/types.ts'
import { isCall, type DayPiece, type HourDetail, type MonthApp, type MonthView, type TodayQuery, type WeekBlock, type WeekView } from '../shared/today.ts'
import { HOUR_MS, dateOf, factsTitle, hourStarts, startOf, type Handlers, type Reader, type Span } from './queries.ts'
import { isBrowser } from './work.ts'

export function hour(r: Reader, startMs: number): HourDetail {
  const end = startMs + HOUR_MS
  const inHour = r.spans(startMs, Math.min(end, r.now()))
  const visits = r.visits(startMs, Math.min(end, r.now()))
  const timed = r.sources(inHour, inHour)
  const sources = [...timed, ...r.visitSources(visits).filter((v) => !timed.some((s) => s.site === v.site && s.title === v.title))]
  const w = r.writtenHours(startMs, end, inHour, visits).get(startMs)
  return { start_ms: startMs, detail: w?.edited ? null : w?.detail ?? null, sources, edit_id: w ? r.editOf(startMs) : null }
}

/** Today's last windows and pages, most recent first: what assistants are told the person was just doing. */
export function recent(r: Reader): Source[] {
  const now = r.now()
  const spans = r.spans(startOf(dateOf(now)), now)
  return r.sources(spans, spans)
    .sort((a, b) => b.last_ms - a.last_ms)
    .slice(0, 3)
}

const BREAK_MS = 30 * 60_000

/**
 * The last three windows and pages before your most recent break, half an hour or more with nothing in front, looking
 * back a week; most recent first, never the one in front now or a window that says only its app's name. No time spent:
 * what matters is when you left each.
 */
export function leftOff(r: Reader): Source[] {
  const now = r.now()
  const spans = r.spans(startOf(dateOf(now), -7), now).sort((a, b) => a.s - b.s)
  const key = (x: Span) => `${x.app_id}\u0000${x.url ?? ''}\u0000${x.title ?? ''}`
  // A page is the same page by its address, whatever its title says now.
  const same = (x: Span) => (x.url ? `${x.app_id}\u0000${x.url}` : key(x))
  const front = spans.length > 0 && now - spans.at(-1)!.e < BREAK_MS ? same(spans.at(-1)!) : null
  let edge = now
  let i = spans.length
  while (i > 0 && edge - spans[i - 1]!.e < BREAK_MS) edge = Math.min(edge, spans[--i]!.s)
  const last = new Map<string, Span>()
  for (let j = i - 1; j >= 0 && last.size < 3; j--) {
    const x = spans[j]!
    if (!x.url && (!x.title || x.title === x.app_name)) continue
    const k = same(x)
    if (k !== front && !last.has(k)) last.set(k, x)
  }
  const picked = [...last.values()]
  return r.sources(picked, picked).map((s) => ({ ...s, ms: 0 })).sort((a, b) => b.last_ms - a.last_ms)
}

/** An hour's block for each hour from `from` to `to` with anything in it: its written title, or its facts' title. */
function blocks(r: Reader, from: number, to: number, spans: readonly Span[]): WeekBlock[] {
  const visits = r.visits(from, to)
  const written = r.writtenHours(from, to, spans, visits)
  const out: WeekBlock[] = []
  for (const h of hourStarts(from, to)) {
    const live = r.facts(spans.filter((x) => x.e > h && x.s < h + HOUR_MS).map((x) => ({ ...x, s: Math.max(x.s, h), e: Math.min(x.e, h + HOUR_MS) })))
    const f = r.withVisits(live, visits.filter((v) => v.t >= h && v.t < h + HOUR_MS))
    const w = written.get(h)
    if (f.apps.length === 0 && !w) continue
    const title = w?.title ?? factsTitle(f.apps)
    out.push({ start_ms: h, title, ms: live.total_ms, written: w?.title != null, call: isCall(f.apps[0]?.name, title) })
  }
  return out
}

/** A day's three longest pieces of work: its blocks gathered by title, longest first (ties keep the order they first appeared in), each opening at its first hour. */
function dayPieces(day: readonly WeekBlock[]): DayPiece[] {
  const byTitle = new Map<string, DayPiece>()
  for (const b of day) {
    const p = byTitle.get(b.title)
    if (p) p.ms += b.ms
    else byTitle.set(b.title, { title: b.title, ms: b.ms, start_ms: b.start_ms })
  }
  return [...byTitle.values()].sort((a, b) => b.ms - a.ms).slice(0, 3)
}

export function week(r: Reader, start: string): WeekView {
  const now = r.now()
  const days: WeekView['days'] = []
  for (let i = 0; i < 7; i++) {
    const date = dateOf(startOf(start, i))
    const from = startOf(start, i)
    const to = Math.min(startOf(start, i + 1), now)
    if (to <= from) {
      days.push({ date, total_ms: 0, blocks: [] })
      continue
    }
    const spans = r.spans(from, to)
    days.push({ date, total_ms: r.facts(spans).total_ms, blocks: blocks(r, from, to, spans) })
  }
  return { start, days, total_ms: days.reduce((n, d) => n + d.total_ms, 0), first_day: r.firstDay(), today: dateOf(now) }
}

export function month(r: Reader, month: string): MonthView {
  const now = r.now()
  const first = `${month}-01`
  const days: MonthView['days'] = []
  const all: Span[] = []
  for (let i = 0; ; i++) {
    const from = startOf(first, i)
    const date = dateOf(from)
    if (!date.startsWith(month)) break
    const to = Math.min(startOf(first, i + 1), now)
    const spans = to > from ? r.spans(from, to) : []
    all.push(...spans)
    const apps = r.appTotals(spans)
    days.push({ date, total_ms: apps.reduce((n, a) => n + a.ms, 0), pieces: to > from ? dayPieces(blocks(r, from, to, spans)) : [], apps })
  }
  const apps = r.appTotals(all)
  return { month, days, apps, total_ms: apps.reduce((n, a) => n + a.ms, 0), first_day: r.firstDay(), today: dateOf(now) }
}

/** The ten sites or windows an app spent most of the month on. A browser's other time is one row at the end, so its rows add up. */
export function monthApp(r: Reader, month: string, id: string): MonthApp {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const places = new Map<string, MonthApp['places'][number]>()
  for (const x of r.spans(startOf(`${month}-01`), Math.min(new Date(y, m, 1).getTime(), r.now()))) {
    if (x.app_id !== id) continue
    const name = x.site ?? x.title ?? (isBrowser(x.app_name) ? OTHER_PAGES : x.app_name)
    const p = places.get(name)
    if (p) p.ms += x.e - x.s
    else places.set(name, { name, site: x.site !== null, ms: x.e - x.s })
  }
  const other = places.get(OTHER_PAGES)
  const longest = [...places.values()].filter((p) => p !== other).sort((a, b) => b.ms - a.ms)
  const rest = longest.slice(9)
  if (!other && !(rest.length > 1 && longest[0]!.site)) return { month, id, places: longest.slice(0, 10) }
  return { month, id, places: [...longest.slice(0, 9), { name: OTHER_PAGES, site: false, ms: rest.reduce((n, p) => n + p.ms, other?.ms ?? 0) }] }
}

export const today: Handlers<TodayQuery> = {
  hour: ({ record }, q) => hour(record, q.start_ms),
  left_off: ({ record }) => leftOff(record),
  week: ({ record }, q) => week(record, q.start),
  month: ({ record }, q) => month(record, q.month),
  month_app: ({ record }, q) => monthApp(record, q.month, q.id),
}
