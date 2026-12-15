// Enterprise Today (Figma 06): the day as a timeline of blocks of work, or the week as the shared grid.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DayView, HourRow, RecordingView, ShellState } from '../../../../shared/types.ts'
import { useQuery } from '../../lib/api.ts'
import { addDays, dateKey, duration, factsTitle, longDay, parseKey, rangeTitle, weekStart } from '../../lib/format.ts'
import { EnterpriseIcon } from '../../ui/Icon.tsx'
import { EmptyState, StatusNotice } from '../../ui/status.tsx'
import { dayRows, historyLines, kindOf } from './rows.ts'
import { axisHour, GAP_TEXT, HourOpen, WeekGrid, type TodayNav } from './Today.tsx'
import './enterprise-today.css'

const HOUR_MS = 3_600_000
const HOUR_PX = 80

type Block =
  | { kind: 'work'; h: HourRow; start: number; end: number; title: string; meta: string | null; ms: number; fill: number }
  | { kind: 'gap'; start: number; end: number; text: string }

// The same leading app always gets the same soft fill, so a day reads by what it was spent on.
function fillOf(appId: string): number {
  let n = 0
  for (const c of appId) n = (n * 31 + c.charCodeAt(0)) >>> 0
  return 1 + (n % 4)
}

function blockOf(h: HourRow, now: number): Block {
  const kind = kindOf(h)
  const history = kind === 'filled' ? historyLines(h) : null
  const title = h.title ?? history?.title ?? (factsTitle(h) || 'No apps recorded')
  const meta = h.summary ?? history?.where ?? (kind === 'facts' && !h.edited ? h.facts.titles.slice(0, 2).join(', ') : factsTitle(h))
  // The current hour ends now, drawn at least half an hour tall so its title fits.
  const end = h.current ? Math.max(Math.min(h.end_ms, now), h.start_ms + HOUR_MS / 2) : h.end_ms
  return { kind: 'work', h, start: h.start_ms, end, title, meta: meta && meta !== title ? meta : null, ms: h.facts.apps.reduce((s, a) => s + a.ms, 0), fill: fillOf(h.facts.apps[0]?.id ?? '') }
}

/** The day's blocks: back-to-back hours with the same title read as one piece of work; quiet stretches before the first
 * and after the last recorded hour are left off. */
function dayBlocks(hours: readonly HourRow[], now: number, openHour: number | null): Block[] {
  const out: Block[] = []
  for (const r of dayRows(hours)) {
    if (r.kind === 'gap') {
      out.push({ kind: 'gap', start: r.start_ms, end: r.end_ms, text: GAP_TEXT[r.reason] })
      continue
    }
    const b = blockOf(r.h, now)
    const last = out.at(-1)
    // A citation can point into the middle of a run. Keep the selected hour separate for editing.
    if (b.kind === 'work' && last?.kind === 'work' && last.title === b.title && last.end === b.start && b.start !== openHour && last.start !== openHour) {
      last.end = b.end
      last.ms += b.ms
    } else out.push(b)
  }
  while (out[0]?.kind === 'gap') out.shift()
  while (out.at(-1)?.kind === 'gap') out.pop()
  return out
}

export function EnterpriseToday({ nav, setNav, shell, rec, onMark, onAsk }: { nav: TodayNav; setNav: (n: TodayNav) => void; shell: ShellState | null; rec: RecordingView | null; onMark: (name: string) => void; onAsk: () => void }) {
  const today = dateKey(new Date())
  const week = nav.scope === 'week'
  const { data } = useQuery(week ? null : { q: 'day', date: nav.date }, { live: true })
  const day = !week && data && data.date === nav.date ? data : null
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
  return (
    <div className="ent-today">
      <div className="ent-header">
        <div className="ent-heading">
          <h1 className="ent-title">{week ? rangeTitle(ws, addDays(ws, 6)) : longDay(nav.date)}</h1>
          {day && day.total_ms > 0 && <p className="ent-sub">{duration(day.total_ms)}</p>}
        </div>
        <div className="ent-switcher" role="group" aria-label={week ? 'Week' : 'Day'}>
          <button type="button" aria-label={`Previous ${unit}`} disabled={prevDisabled} onClick={() => step(-1)}>
            <EnterpriseIcon name="chevron-left" small />
          </button>
          <button type="button" className="ent-switcher-now" onClick={() => setNav({ date: today, scope: nav.scope, openHour: null, jump: Date.now() })}>
            {week ? 'This week' : 'Today'}
          </button>
          <button type="button" aria-label={`Next ${unit}`} disabled={nextDisabled} onClick={() => step(1)}>
            <EnterpriseIcon name="chevron-right" small />
          </button>
        </div>
        <button type="button" className="ent-ask" onClick={onAsk}>
          <EnterpriseIcon name="ask" />
          Ask Daylens
        </button>
      </div>
      <div className="ent-notice">
        <StatusNotice shell={shell} rec={rec} />
      </div>
      {week ? <WeekGrid start={ws} setNav={setNav} onMark={onMark} /> : <Timeline key={nav.date} day={day} nav={nav} setNav={setNav} onMark={onMark} />}
    </div>
  )
}

function Timeline({ day, nav, setNav, onMark }: { day: DayView | null; nav: TodayNav; setNav: (n: TodayNav) => void; onMark: (name: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  const now = Date.now()
  const blocks = day ? dayBlocks(day.hours, now, nav.openHour) : []
  const isToday = day !== null && day.date === day.today
  useLayoutEffect(() => {
    if (!day) return
    onMark('day_painted')
    const root = scroller.current
    const open = root?.querySelector('.hour[aria-expanded="true"]')
    const to = open ?? root?.querySelector('.ent-now') ?? root?.querySelector('.ent-block')
    to?.scrollIntoView({ block: open ? 'start' : 'center' })
  }, [day !== null, nav.jump, onMark])
  if (!day) return <div className="scroll ent-scroll" />
  if (blocks.length === 0)
    return (
      <div className="scroll ent-scroll">
        <EmptyState>{isToday ? 'Your work appears here as you go.' : 'Nothing was recorded on this day.'}</EmptyState>
      </div>
    )
  const from = blocks[0]!.start
  const until = Math.max(blocks.at(-1)!.end, isToday ? now : 0)
  const row = (ms: number) => Math.floor((ms - from) / HOUR_MS) + 1
  const lines = Array.from({ length: Math.ceil((until - from) / HOUR_MS) + 1 }, (_, i) => from + i * HOUR_MS)
  return (
    <div className="scroll ent-scroll" ref={scroller}>
      <section className="ent-timeline" aria-label="Timeline">
        {lines.map((ms) => (
          <div key={ms} className="ent-hour" style={{ gridRow: row(ms), height: ms < until ? HOUR_PX : 1 }}>
            <span>{axisHour(new Date(ms).getHours())}</span>
          </div>
        ))}
        {blocks.map((b) => {
          const hours = (b.end - b.start) / HOUR_MS
          const gridRow = `${row(b.start)} / span ${Math.ceil(hours)}`
          const open = nav.openHour === b.start
          return (
            <div key={b.start} className={open ? 'ent-slot hour-sheet' : 'ent-slot'} style={{ gridRow }}>
              {b.kind === 'gap' ? (
                <div className="ent-block ent-away">{b.text} · {duration(b.end - b.start)}</div>
              ) : (
                <>
                  <button type="button" className="hour ent-block" data-hour={b.start} data-fill={b.fill} aria-expanded={open}
                    style={{ height: hours * HOUR_PX - 4 }}
                    onClick={() => setNav({ ...nav, openHour: open ? null : b.start, jump: open ? nav.jump : Date.now() })}>
                    <span className="ent-block-top">
                      <EnterpriseIcon name="doc" small />
                      <span className="ent-block-title">{b.title}</span>
                      {b.h.edited && <span className="ent-block-time">Edited</span>}
                      {b.ms > 0 && <span className="ent-block-time">{duration(b.ms)}</span>}
                    </span>
                    {b.meta && <span className="ent-block-meta">{b.meta}</span>}
                  </button>
                  {open && <HourOpen start={b.start} day={day} history={b.h.from_history} title={b.title} summary={b.h.summary ?? ''} onMark={onMark} />}
                </>
              )}
            </div>
          )
        })}
        {isToday && <div className="ent-now" role="img" aria-label="Now" style={{ gridRow: row(now), top: ((now - from) % HOUR_MS) / HOUR_MS * HOUR_PX - 4 }} />}
      </section>
    </div>
  )
}
