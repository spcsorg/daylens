// A day: its length, a ribbon of when each session ran, and the sessions.
import { memo, useCallback, useLayoutEffect, useRef, type CSSProperties } from 'react'
import type { DaySessions, SessionView } from '../../../../shared/sessions.ts'
import { identity } from './calendarTime.ts'
import { useSessionGesture } from './SessionGesture.tsx'
import { duration, longDay, parseKey } from '../../lib/format.ts'
import { Clamp } from '../../ui/Clamp.tsx'
import { hourName, hourOf, hoursShown } from './hoursShown.ts'
import { sessionAt } from './sessionAt.ts'
import { PlaceIcon, SessionCard, when } from './SessionCard.tsx'
import type { TodayNav } from './Today.tsx'
import type { ReactNode } from 'react'

export function SessionDay({ day, nav, setNav, onAsk, onMark, notice }: { day: DaySessions; nav: TodayNav; setNav: (n: TodayNav) => void; onAsk: (question: string) => void; onMark: (name: string) => void; notice: ReactNode }) {
  const list = useRef<HTMLDivElement>(null)
  const open = nav.openHour !== null ? day.sessions.find(s => identity(s) === nav.openHour) ?? sessionAt(day.sessions, nav.openHour) : null
  const openId = open && identity(open)
  const row = (start: number | undefined) => list.current?.querySelector<HTMLElement>(`.session[data-hour="${start}"]`) ?? null
  const from = useCallback(() => row(openId ?? undefined), [openId])
  useLayoutEffect(() => {
    onMark('day_painted')
  }, [day, onMark])
  useLayoutEffect(() => {
    if (open) row(identity(open))?.scrollIntoView({ block: 'nearest' })
  }, [openId, nav.jump])
  const toggle = useCallback((s: SessionView) => setNav({ date: day.date, scope: 'day', openHour: identity(s) }), [day.date, setNav])
  return (
    <div className="scroll">
      <div className="session-day" ref={list}>
        <header>
          <h1 className="title grow">{longDay(day.date)}</h1>
          {day.total_ms > 0 && <span className="session-total" title="Time recorded on this day">{duration(day.total_ms)}</span>}
        </header>
        {notice}
        <Ribbon day={day} onOpen={toggle} />
        {day.sessions.map((s) => (
          <SessionRow key={identity(s)} s={s} all={day.sessions} onOpen={toggle} />
        ))}
        {day.sessions.length === 0 && <p className="session-none">{day.total_ms > 0 ? 'No sessions on this day' : day.date === day.today ? 'Nothing recorded yet' : 'Nothing recorded'}</p>}
      </div>
      {open && <SessionCard key={nav.openHour} s={open} from={from} onClose={() => setNav({ ...nav, openHour: null })} onAsk={onAsk} onMark={onMark} />}
    </div>
  )
}

/** What a dragged row can find under the pointer. */
const targets = (all: SessionView[]) => all.map((s) => `${identity(s)} ${s.work[0]?.key} ${s.work[0]?.name}`).join()

/** Every update brings the whole day again, and drawing a row measures its words, so one that says the same is left alone. */
const SessionRow = memo(function SessionRow({ s, all, onOpen }: { s: SessionView; all: SessionView[]; onOpen: (s: SessionView) => void }) {
  const gesture = useSessionGesture(s, all)
  return (
    <button type="button" className="session" {...gesture.props} data-title={s.title} data-current={s.current || undefined} data-untimed={s.ms === null || undefined} data-project={s.work[0]?.color ?? 0} onClick={() => onOpen(s)}>
      <PlaceIcon place={s.places[0]} size={36} />
      <span className="session-text">
        <span className="session-line">
          <Clamp className="session-title">{s.title}</Clamp>
          {s.current && <span className="session-now">Now</span>}
          <span className="grow" />
          {s.work.slice(0, 2).map((w) => (
            <span key={w.key} className="session-project" data-project={w.color}>
              <span className="project-dot" />
              {w.name}
            </span>
          ))}
        </span>
        <span className="session-line">
          <span className="session-when grow">{when(s)}</span>
          {s.places.length > 1 && (
            <span className="session-places">
              {s.places.slice(1).map((p) => (
                <PlaceIcon key={p.site ?? p.app.id} place={p} size={18} />
              ))}
            </span>
          )}
        </span>
        {s.summary && <Clamp className="session-summary">{s.summary}</Clamp>}
      </span>
      {gesture.handles}
      {gesture.preview}
    </button>
  )
}, (a, b) => a.onOpen === b.onOpen && JSON.stringify(a.s) === JSON.stringify(b.s) && targets(a.all) === targets(b.all))

function Ribbon({ day, onOpen }: { day: DaySessions; onOpen: (s: SessionView) => void }) {
  const start = parseKey(day.date).getTime()
  const { from, to } = hoursShown(day.sessions)
  const at = (hour: number) => `${((hour - from) / (to - from)) * 100}%`
  const every = to - from > 14 ? 4 : 2
  const labels = Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((h) => (h - from) % every === 0 && (h === from || to - h >= every / 2 || h === to))
  return (
    <div className="ribbon" aria-hidden="true">
      <div className="ribbon-track">
        {day.sessions.map((s) => (
          <span
            key={identity(s)}
            data-untimed={s.ms === null || undefined}
            data-project={s.work[0]?.color ?? 0}
            style={{ left: at(hourOf(s.start_ms, start)), right: `calc(100% - ${at(hourOf(s.end_ms, start))})` } as CSSProperties}
            onClick={() => onOpen(s)}
          />
        ))}
        {day.date === day.today && <i style={{ left: at(Math.min(to, Math.max(from, hourOf(Date.now(), start)))) }} />}
      </div>
      <div className="ribbon-hours">
        {labels.map((h) => (
          <span key={h} style={{ left: at(h) }} data-edge={h === from ? 'start' : h === to ? 'end' : undefined}>
            {h === 24 ? '12 AM' : hourName(h)}
          </span>
        ))}
      </div>
    </div>
  )
}
