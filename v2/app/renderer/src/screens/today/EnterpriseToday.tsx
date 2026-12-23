// Enterprise Today (Figma 06): the day as a timeline of blocks of work, or the week as the shared grid.
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { isCall } from '../../../../shared/today.ts'
import type { DayView, HourRow, RecordingView, ShellState } from '../../../../shared/types.ts'
import { useQuery } from '../../lib/api.ts'
import { addDays, clock, dateKey, duration, factsTitle, hourLabel, longDay, parseKey, rangeTitle, weekStart } from '../../lib/format.ts'
import { EnterpriseIcon } from '../../ui/Icon.tsx'
import { Fade } from '../../ui/Fade.tsx'
import { AppIcon } from '../../ui/records.tsx'
import { EmptyState, StatusNotice } from '../../ui/status.tsx'
import { AWAY_TEXT, EMPTY } from './copy.ts'
import { HourCardLayer } from './HourCard.tsx'
import { dayRows, historyLines, hourTitle, kindOf } from './rows.ts'
import type { TodayNav } from './Today.tsx'
import { WeekGrid } from './WeekGrid.tsx'
import './enterprise-today.css'

const HOUR_PX = 64

function nextHour(ms: number): number {
  const d = new Date(ms)
  return d.setHours(d.getHours() + 1, 0, 0, 0)
}

type Block =
  | { kind: 'work'; h: HourRow; start: number; end: number; title: string; meta: string | null; ms: number; app: { id: string; name: string } | null }
  | { kind: 'gap'; start: number; end: number; text: string }

function blockOf(h: HourRow, now: number): Block {
  const kind = kindOf(h)
  const history = kind === 'filled' ? historyLines(h) : null
  const title = hourTitle(h)
  const meta = h.summary ?? history?.where ?? (kind === 'facts' && !h.edited ? h.facts.titles.slice(0, 2).join(', ') : factsTitle(h))
  const end = h.current ? Math.max(h.start_ms, Math.min(h.end_ms, now, h.recorded_until_ms ?? now)) : h.end_ms
  return { kind: 'work', h, start: h.start_ms, end, title, meta: meta && meta !== title ? meta : null, ms: h.facts.apps.reduce((s, a) => s + a.ms, 0), app: h.facts.apps[0] ?? null }
}

/** Only gaps merge. Each worked hour has its own sources and edits, even when the titles match. */
function dayBlocks(hours: readonly HourRow[], now: number): Block[] {
  const out: Block[] = []
  for (const r of dayRows(hours)) {
    if (r.kind === 'gap') {
      out.push({ kind: 'gap', start: r.start_ms, end: r.end_ms, text: AWAY_TEXT[r.reason] })
      continue
    }
    out.push(blockOf(r.h, now))
  }
  while (out[0]?.kind === 'gap') out.shift()
  while (out.at(-1)?.kind === 'gap') out.pop()
  return out
}

export function EnterpriseToday({ nav, setNav, shell, rec, onMark, onAsk, navSlot }: { nav: TodayNav; setNav: (n: TodayNav) => void; shell: ShellState | null; rec: RecordingView | null; onMark: (name: string) => void; onAsk: (question: string) => void; navSlot: HTMLElement | null }) {
  const root = useRef<HTMLDivElement>(null)
  const today = dateKey(new Date())
  const week = nav.scope === 'week'
  const { data } = useQuery(week ? null : { q: 'day', date: nav.date }, { live: true })
  const day = !week && data && data.date === nav.date ? data : null
  const [weekTotal, setWeekTotal] = useState<number | null>(null)
  const first = rec?.first_day ?? null
  const [sunday, setSunday] = useState(() => localStorage.getItem('daylens.weekStart') === 'sunday')
  useEffect(() => {
    const refresh = () => setSunday(localStorage.getItem('daylens.weekStart') === 'sunday')
    window.addEventListener('daylens:week-start', refresh)
    return () => window.removeEventListener('daylens:week-start', refresh)
  }, [])
  const ws = sunday ? addDays(nav.date, -parseKey(nav.date).getDay()) : weekStart(nav.date)
  const step = (n: number) => {
    const next = week ? addDays(ws, 7 * n) : addDays(nav.date, n)
    setNav({ date: next > today ? today : next, scope: nav.scope, openHour: null })
  }
  const unit = week ? 'week' : 'day'
  const prevDisabled = first === null || (week ? ws <= first : nav.date <= first)
  const nextDisabled = week ? addDays(ws, 7) > today : nav.date >= today
  const total = week ? weekTotal : day?.total_ms ?? null
  const title = week ? rangeTitle(ws, addDays(ws, 6)) : longDay(nav.date)
  const switcher = (
    <div className="ent-switcher" role="group" aria-label={week ? 'Week' : 'Day'}>
      <button type="button" aria-label={`Previous ${unit}`} title={`Previous ${unit}`} disabled={prevDisabled} onClick={() => step(-1)}>
        <EnterpriseIcon name="chevron-left" small />
      </button>
      <button type="button" aria-label={`Next ${unit}`} title={`Next ${unit}`} disabled={nextDisabled} onClick={() => step(1)}>
        <EnterpriseIcon name="chevron-right" small />
      </button>
      <button type="button" className="ent-switcher-now" onClick={() => setNav({ date: today, scope: nav.scope, openHour: null, jump: Date.now() })}>
        {week ? 'This week' : 'Today'}
      </button>
    </div>
  )
  return (
    <div className="ent-today" ref={root}>
      {navSlot && createPortal(switcher, navSlot)}
      <div className="ent-header">
        <Fade key={title} as="h1" className="ent-title">{title}</Fade>
        {!!total && <p className="ent-sub">{duration(total)}</p>}
      </div>
      <div className="ent-notice">
        <StatusNotice shell={shell} rec={rec} />
      </div>
      {week ? (
        <WeekGrid key={ws} start={ws} setNav={setNav} onMark={onMark} onTotal={setWeekTotal} openHour={nav.openHour} onOpenHour={(start) => setNav({ ...nav, openHour: nav.openHour === start ? null : start })} />
      ) : (
        <Timeline key={nav.date} day={day} nav={nav} setNav={setNav} onMark={onMark} />
      )}
      <HourCardLayer open={nav.openHour} root={root} onClose={() => setNav({ ...nav, openHour: null })} onAsk={onAsk} onMark={onMark} />
    </div>
  )
}

function Timeline({ day, nav, setNav, onMark }: { day: DayView | null; nav: TodayNav; setNav: (n: TodayNav) => void; onMark: (name: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [, repaint] = useReducer((tick: number) => tick + 1, 0)
  const now = Date.now()
  // The reader's consecutive local hour starts can be 30 or 90 minutes apart at a clock change.
  const hours = day?.hours.map((h, i, rows) => ({ ...h, end_ms: rows[i + 1]?.start_ms ?? nextHour(h.start_ms) })) ?? []
  const blocks = dayBlocks(hours, now)
  const isToday = day?.date === dateKey(new Date(now))
  useEffect(() => {
    if (!isToday) return
    const timer = setInterval(repaint, 60_000)
    return () => clearInterval(timer)
  }, [isToday])
  useLayoutEffect(() => {
    if (!day) return
    onMark('day_painted')
    const root = scroller.current
    const open = root?.querySelector('.hour[aria-expanded="true"]')
    const to = open ?? root?.querySelector('.ent-now') ?? root?.querySelector('.ent-block')
    to?.scrollIntoView({ block: 'center' })
  }, [day !== null, nav.jump, onMark])
  if (!day) return <div className="scroll ent-scroll" />
  if (blocks.length === 0)
    return (
      <div className="scroll ent-scroll">
        <EmptyState>{isToday ? EMPTY.today : EMPTY.day}</EmptyState>
      </div>
    )
  const from = blocks[0]!.start
  const until = Math.max(blocks.at(-1)!.end, isToday ? now : 0)
  const lines = [from]
  for (const h of hours) if (h.start_ms >= from && h.start_ms < until) lines.push(h.end_ms)
  while (lines.at(-1)! < until) lines.push(nextHour(lines.at(-1)!))
  const row = (ms: number) => lines.findLastIndex((start) => start <= ms) + 1
  const nowRow = Math.max(1, row(now))
  const nowStart = lines[nowRow - 1]!
  const fraction = isToday && now > nowStart ? (now - nowStart) / (lines[nowRow]! - nowStart) : 0
  return (
    <div className="scroll ent-scroll" ref={scroller}>
      <section className="ent-timeline" aria-label="Timeline">
        {lines.map((ms, i) => (
          <div key={ms} className="ent-hour" style={{ gridRow: i + 1, height: ms < until ? HOUR_PX : 1 }}>
            <span>{hourLabel(ms)}</span>
          </div>
        ))}
        {blocks.map((b) => {
          const start = row(b.start)
          const gridRow = `${start} / span ${b.kind === 'gap' ? row(b.end) - start : 1}`
          const current = b.kind === 'work' && b.h.current
          const height = current ? (b.end - b.start) / (b.h.end_ms - b.start) * HOUR_PX : HOUR_PX - 8
          const open = nav.openHour === b.start
          return (
            <div key={b.start} className="ent-slot" style={{ gridRow, marginBlock: current ? 0 : undefined }}>
              {b.kind === 'gap' ? (
                <div className="ent-block ent-away"><span>{b.text} · {duration(b.end - b.start)}</span></div>
              ) : (
                <button type="button" className="hour ent-block" data-hour={b.start} data-current={current} data-call={isCall(b.app?.name, b.title) || undefined} aria-expanded={open}
                  style={{ height }} data-size={height < 24 ? 'short' : height < 52 ? 'compact' : undefined}
                  onClick={() => setNav({ ...nav, openHour: open ? null : b.start })}>
                  <span className="ent-block-top">
                    <AppIcon id={b.app?.id ?? null} name={b.app?.name} size={20} />
                    <Fade className="ent-block-title">{b.title}</Fade>
                    {b.h.edited && <span className="ent-block-time">Edited</span>}
                    {b.ms > 0 && <span className="ent-block-time">{duration(b.ms)}</span>}
                  </span>
                  {height >= 52 && b.meta && <Fade className="ent-block-meta">{b.meta}</Fade>}
                </button>
              )}
            </div>
          )
        })}
        {isToday && (
          <div className="ent-now" role="img" aria-label="Now" style={{ gridRow: nowRow, top: fraction * HOUR_PX - 7 }}>
            <span>{clock(now).slice(0, -3)}</span>
          </div>
        )}
      </section>
    </div>
  )
}
