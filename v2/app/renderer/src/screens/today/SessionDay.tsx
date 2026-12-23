// A day: its length, a ribbon of when each session ran, and the sessions.
import { memo, useCallback, useLayoutEffect, useRef, type CSSProperties } from 'react'
import type { DaySessions, SessionView } from '../../../../shared/sessions.ts'
import { useQuery } from '../../lib/api.ts'
import { duration, longDay, parseKey } from '../../lib/format.ts'
import { Clamp } from '../../ui/Clamp.tsx'
import { hourName, hourOf, hoursShown } from './hoursShown.ts'
import { sessionAt } from './sessionAt.ts'
import { PlaceIcon, SessionCard, when } from './SessionCard.tsx'
import type { TodayNav } from './Today.tsx'
import type { ReactNode } from 'react'

export function SessionDay({ nav, setNav, onAsk, onMark, notice }: { nav: TodayNav; setNav: (n: TodayNav) => void; onAsk: (question: string) => void; onMark: (name: string) => void; notice: ReactNode }) {
  const { data } = useQuery({ q: 'sessions', date: nav.date }, { live: true })
  const list = useRef<HTMLDivElement>(null)
  const day = data?.date === nav.date ? data : null
  const open = day && nav.openHour !== null ? sessionAt(day.sessions, nav.openHour) : null
  const row = (start: number | undefined) => list.current?.querySelector<HTMLElement>(`.session[data-hour="${start}"]`) ?? null
  const from = useCallback(() => row(open?.start_ms), [open?.start_ms])
  useLayoutEffect(() => {
    if (day) onMark('day_painted')
  }, [day, onMark])
  useLayoutEffect(() => {
    if (open) row(open.start_ms)?.scrollIntoView({ block: 'nearest' })
  }, [open?.start_ms, nav.jump])
  const toggle = useCallback((s: SessionView) => setNav({ ...nav, openHour: s.start_ms }), [nav, setNav])
  return (
    <div className="scroll">
      <div className="session-day" ref={list}>
        <header>
          <h1 className="title grow">{longDay(nav.date)}</h1>
          {day && day.total_ms > 0 && <span className="session-total">{duration(day.total_ms)}</span>}
        </header>
        {notice}
        {day && (
          <>
            <Ribbon day={day} onOpen={toggle} />
            {day.sessions.map((s) => (
              <SessionRow key={s.start_ms} s={s} onOpen={toggle} />
            ))}
            {day.sessions.length === 0 && <p className="session-none">{day.date === day.today ? 'Nothing recorded yet' : 'Nothing recorded'}</p>}
          </>
        )}
      </div>
      {open && <SessionCard key={nav.openHour} s={open} from={from} onClose={() => setNav({ ...nav, openHour: null })} onAsk={onAsk} onMark={onMark} />}
    </div>
  )
}

/** Every update brings the whole day again, and drawing a row measures its words, so one that says the same is left alone. */
const SessionRow = memo(function SessionRow({ s, onOpen }: { s: SessionView; onOpen: (s: SessionView) => void }) {
  return (
    <button type="button" className="session" data-hour={s.start_ms} data-current={s.current || undefined} data-untimed={s.ms === null || undefined} data-project={s.work[0]?.color ?? 0} onClick={() => onOpen(s)}>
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
    </button>
  )
}, (a, b) => a.onOpen === b.onOpen && JSON.stringify(a.s) === JSON.stringify(b.s))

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
            key={s.start_ms}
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
