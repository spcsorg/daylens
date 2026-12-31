// The week as a calendar: a column a day, each session as tall as it was long, in its project's colour.
import { memo, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { SessionView, WeekSessions } from '../../../../shared/sessions.ts'
import { addDays, clock, duration, parseKey, rangeTitle, shortDay, span } from '../../lib/format.ts'
import { HOUR_PX, identity, lanes } from './calendarTime.ts'
import { useSessionGesture, useTargets } from './SessionGesture.tsx'
import { hourName, hourOf, hoursShown } from './hoursShown.ts'
import { PlaceIcon, SessionCard, when } from './SessionCard.tsx'
import type { TodayNav } from './Today.tsx'
import { WorkKey } from './WorkKey.tsx'

const MIN_PX = 18

export function SessionWeek({ week, setNav, onAsk, onMark, notice }: { week: WeekSessions; setNav: (n: TodayNav) => void; onAsk?: (question: string) => void; onMark: (name: string) => void; notice: ReactNode }) {
  const { start } = week
  const [openAt, setOpenAt] = useState<number | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpenAt(null), [])
  useLayoutEffect(() => {
    onMark('week_painted')
  }, [week, onMark])
  const all = week.days.flatMap((d) => d.sessions)
  const open = all.find(s => identity(s) === openAt)
  const from = useCallback(() => grid.current?.querySelector<HTMLElement>(`[data-hour="${openAt}"]`) ?? null, [openAt])
  return (
    <>
      <div className="header">
        <h1 className="title">{rangeTitle(start, addDays(start, 6))}</h1>
        <WorkKey work={week.work} />
      </div>
      {notice}
      <Calendar week={week} all={all} grid={grid} onOpen={setOpenAt} onDay={(date) => setNav({ date, scope: 'day', openHour: null })} />
      {open && <SessionCard key={openAt} s={open} from={from} onClose={close} onAsk={onAsk} />}
    </>
  )
}

function Calendar({ week, all, grid, onOpen, onDay }: { week: WeekSessions; all: SessionView[]; grid: React.RefObject<HTMLDivElement | null>; onOpen: (start: number) => void; onDay: (date: string) => void }) {
  const { from, to } = hoursShown(all)
  const targets = useTargets(all)
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  // The week opens on the first thing done from 6 AM on; the night's work is there to scroll up to.
  useLayoutEffect(() => {
    const first = Math.min(8, ...all.map((s) => new Date(s.start_ms).getHours()).filter((h) => h >= 6))
    if (grid.current) grid.current.scrollTop = (first - from) * HOUR_PX
  }, [])
  return (
    <div className="scroll week-calendar" ref={grid}>
      <div className="week-days" style={{ gridTemplateColumns: '54px repeat(7, minmax(0, 1fr))', '--hour': `${HOUR_PX}px`, '--hours': to - from } as CSSProperties}>
        <span className="week-corner" />
        {week.days.map((d) => (
          <button type="button" key={d.date} className="week-day-head" data-today={d.date === week.today || undefined} disabled={d.date > week.today} onClick={() => onDay(d.date)}>
            <span>
              {shortDay(d.date).split(' ')[0]} <b>{parseKey(d.date).getDate()}</b>
            </span>
            <small>{d.total_ms > 0 && <span title="Time recorded on this day">{duration(d.total_ms)}</span>}</small>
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
          const layout = lanes(d.sessions)
          return (
            <div key={d.date} className="week-day" data-date={d.date}>
              {d.sessions.map((s, i) => {
                const top = y(s.start_ms)
                const lane = layout[i]!
                const next = d.sessions.find((_, j) => j > i && layout[j]!.index === lane.index)
                const height = Math.max(4, Math.min(Math.max(y(s.end_ms) - top, MIN_PX), next ? y(next.start_ms) - top : Infinity) - 3)
                return <Block key={identity(s)} s={s} all={targets} top={top} height={height} lane={lane.index} lanes={lane.count} onOpen={onOpen} />
              })}
              {d.date === week.today && <i className="week-now" style={{ top: y(Date.now()) }} />}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const Block = memo(function Block({ s, all, top, height, lane, lanes, onOpen }: { s: SessionView; all: SessionView[]; top: number; height: number; lane: number; lanes: number; onOpen: (id: number) => void }) {
  const gesture = useSessionGesture(s, all)
  const icons = height >= 68
  const time = height >= 45
  const lines = Math.max(1, Math.floor((height - 10 - (time ? 16 : 0) - (icons ? 22 : 0)) / 16))
  const style = { top, height, left: `calc(${100 * lane / lanes}% + 3px)`, width: `calc(${100 / lanes}% - 6px)` }
  return (
    <button {...gesture.props} type="button" className="week-session" data-title={s.title} data-untimed={s.ms === null || undefined} data-project={s.work[0]?.color ?? 0} data-size={height < 14 ? 'bar' : height < 32 ? 'line' : undefined} style={style} title={`${s.title}\n${when(s)}`} aria-label={`${s.title}, ${when(s)}`} onClick={() => onOpen(identity(s))}>
      {height >= 14 && <span className="week-session-title" style={{ WebkitLineClamp: lines }}>{s.title}</span>}
      {time && <span className="week-session-ms"><span>{span(s.start_ms, s.end_ms)}</span><span>{clock(s.start_ms)}</span></span>}
      {icons && <span className="week-meta">
        <span className="week-icons">{s.places.slice(0, 3).map(p => <PlaceIcon key={p.site ?? p.app.id} place={p} size={17} />)}</span>
        {s.ms !== null && <span>{duration(s.ms)}</span>}
      </span>}
      {gesture.handles}
      {gesture.preview}
    </button>
  )
})
