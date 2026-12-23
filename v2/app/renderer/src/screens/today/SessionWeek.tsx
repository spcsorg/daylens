// The week as a calendar: a column a day, each session as tall as it was long, in its project's colour.
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { SessionView, WeekSessions } from '../../../../shared/sessions.ts'
import { useQuery } from '../../lib/api.ts'
import { addDays, duration, parseKey, rangeTitle, shortDay } from '../../lib/format.ts'
import { hourName, hourOf, hoursShown } from './hoursShown.ts'
import { sessionAt } from './sessionAt.ts'
import { SessionCard, when } from './SessionCard.tsx'
import type { TodayNav } from './Today.tsx'

const HOUR_PX = 62
const MIN_PX = 18
const LEGEND = 4

export function SessionWeek({ start, setNav, onAsk, onMark, notice }: { start: string; setNav: (n: TodayNav) => void; onAsk: (question: string) => void; onMark: (name: string) => void; notice: ReactNode }) {
  const { data } = useQuery({ q: 'sessions_week', start }, { live: true })
  const week = data?.start === start ? data : null
  const [openAt, setOpenAt] = useState<number | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpenAt(null), [])
  useLayoutEffect(() => {
    if (week) onMark('week_painted')
  }, [week, onMark])
  const all = week?.days.flatMap((d) => d.sessions) ?? []
  const open = openAt === null ? null : sessionAt(all, openAt)
  const from = useCallback(() => grid.current?.querySelector<HTMLElement>(`[data-hour="${open?.start_ms}"]`) ?? null, [open?.start_ms])
  return (
    <>
      <div className="header">
        <h1 className="title">{rangeTitle(start, addDays(start, 6))}</h1>
        <div className="week-legend">
          {week?.work
            .filter((w) => w.color > 0)
            .slice(0, LEGEND)
            .map((w) => (
              <span key={w.key} data-project={w.color}>
                <span className="project-dot" />
                {w.name}
                <b>{duration(w.ms)}</b>
              </span>
            ))}
        </div>
      </div>
      {notice}
      {week && <Calendar key={start} week={week} all={all} grid={grid} onOpen={setOpenAt} onDay={(date) => setNav({ date, scope: 'day', openHour: null })} />}
      {open && <SessionCard key={openAt} s={open} from={from} onClose={close} onAsk={onAsk} />}
    </>
  )
}

function Calendar({ week, all, grid, onOpen, onDay }: { week: WeekSessions; all: SessionView[]; grid: React.RefObject<HTMLDivElement | null>; onOpen: (start: number) => void; onDay: (date: string) => void }) {
  const { from, to } = hoursShown(all)
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  // The week opens on the first thing done from 6 AM on; the night's work is there to scroll up to.
  useLayoutEffect(() => {
    const first = Math.min(8, ...all.map((s) => new Date(s.start_ms).getHours()).filter((h) => h >= 6))
    if (grid.current) grid.current.scrollTop = (first - from) * HOUR_PX
  }, [])
  const wide = week.days.map((d, i) => i < 5 || d.sessions.length > 0)
  return (
    <div className="scroll week-calendar" ref={grid}>
      <div className="week-days" style={{ gridTemplateColumns: `60px ${wide.map((w) => (w ? 'minmax(0, 1fr)' : '72px')).join(' ')}`, '--hour': `${HOUR_PX}px`, '--hours': to - from } as CSSProperties}>
        <span className="week-corner" />
        {week.days.map((d) => (
          <button type="button" key={d.date} className="week-day-head" data-today={d.date === week.today || undefined} disabled={d.date > week.today} onClick={() => onDay(d.date)}>
            <span>
              {shortDay(d.date).split(' ')[0]} <b>{parseKey(d.date).getDate()}</b>
            </span>
            <small>{d.total_ms > 0 && duration(d.total_ms)}</small>
          </button>
        ))}
        <div className="week-hours">
          {hours.map((h) => (
            <span key={h} style={{ top: (h - from) * HOUR_PX }}>
              {h === 24 ? '12 AM' : hourName(h)}
            </span>
          ))}
        </div>
        {week.days.map((d) => {
          const start = parseKey(d.date).getTime()
          const y = (ms: number) => (hourOf(ms, start) - from) * HOUR_PX
          return (
            <div key={d.date} className="week-day">
              {d.sessions.map((s, i) => {
                const top = y(s.start_ms)
                const next = d.sessions[i + 1]
                // A few minutes still get a block a person can see and press, never over the next one.
                const height = Math.max(4, Math.min(Math.max(y(s.end_ms) - top, MIN_PX), next ? y(next.start_ms) - top : Number.POSITIVE_INFINITY) - 2)
                return (
                  <button key={s.start_ms} type="button" className="week-session" data-hour={s.start_ms} data-untimed={s.ms === null || undefined} data-project={s.work[0]?.color ?? 0} data-size={height < 14 ? 'bar' : height < 32 ? 'line' : undefined} style={{ top, height }} title={`${s.title}\n${when(s)}`} aria-label={`${s.title}, ${when(s)}`} onClick={() => onOpen(s.start_ms)}>
                    {height >= 14 && <span className="week-session-title" style={{ WebkitLineClamp: Math.max(1, Math.floor((height - (height >= 72 ? 32 : 14)) / 20)) }}>{s.title}</span>}
                    {height >= 72 && s.ms !== null && <span className="week-session-ms">{duration(s.ms)}</span>}
                  </button>
                )
              })}
              {d.date === week.today && <i className="week-now" style={{ top: y(Date.now()) }} />}
            </div>
          )
        })}
      </div>
    </div>
  )
}
