// Today's reads: an open hour, what Search calls Recent and the week.
import type { Source } from '../shared/types.ts'
import { isCall, type HourDetail, type TodayQuery, type WeekBlock, type WeekView } from '../shared/today.ts'
import { HOUR_MS, dateOf, factsTitle, hourStarts, startOf, type Handlers, type Reader, type Span } from './queries.ts'
import { month, monthApp } from './month.ts'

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

export const today: Handlers<TodayQuery> = {
  hour: ({ record }, q) => hour(record, q.start_ms),
  left_off: ({ record }) => leftOff(record),
  week: ({ record }, q) => week(record, q.start),
  month: ({ record }, q) => month(record, q.month, q.times),
  month_app: ({ record }, q) => monthApp(record, q.month, q.id),
}
