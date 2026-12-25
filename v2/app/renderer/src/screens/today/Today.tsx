import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Interval, SessionView, TimeCorrection } from '../../../../shared/sessions.ts'
import type { MonthView } from '../../../../shared/today.ts'
import type { RecordingView, ShellState } from '../../../../shared/types.ts'
import { useQuery } from '../../lib/api.ts'
import { monthOf, monthTitle, parseKey, weekStart } from '../../lib/format.ts'
import { useToast } from '../../ui/overlays.tsx'
import { CalendarZoom } from './CalendarZoom.tsx'
import { CalendarContext } from './SessionGesture.tsx'
import { dayOf, identity, replaceTime } from './calendarTime.ts'
import { DateControls } from '../../shell/DateControls.tsx'
import { StatusNotice } from '../../ui/status.tsx'
import { DayFolder, FolderShapes } from './DayFolder.tsx'
import { SessionDay } from './SessionDay.tsx'
import { SessionWeek } from './SessionWeek.tsx'
import { TimeByApp } from './TimeByApp.tsx'
import { WorkKey } from './WorkKey.tsx'
import './today.css'

export type Scope = 'day' | 'week' | 'month'

export interface TodayNav {
  date: string
  scope: Scope
  // A moment inside what is open: the start of a session, or of an hour another screen linked to.
  openHour: number | null
  // Set by each jump from elsewhere (Search), so jumping to the same hour again scrolls to it again.
  jump?: number
}

const storage = 'daylens.calendarTimes'
function corrections(): TimeCorrection[] {
  try {
    const times: TimeCorrection[] = JSON.parse(localStorage.getItem(storage) ?? '[]')
    return times.filter(t => [t?.start_ms, t?.end_ms, t?.recorded?.start_ms, t?.recorded?.end_ms].every(n => Number.isSafeInteger(n) && n > 0 && n < 8.64e15) && t.start_ms < t.end_ms)
  } catch {
    return []
  }
}

export function Today({ nav, setNav, shell, rec, onAsk, onMark }: { nav: TodayNav; setNav: (n: TodayNav) => void; shell: ShellState | null; rec: RecordingView | null; onAsk: (question: string) => void; onMark: (name: string) => void }) {
  const { date, scope } = nav
  const toast = useToast()
  const [selected, select] = useState<string | null>(null)
  const [times, setTimes] = useState(corrections)
  const pending = useRef<{ id: number; focus: boolean } | null>(null)
  const firstDay = times.reduce((first, t) => {
    const d = dayOf(t.start_ms)
    return first && d < first ? d : first
  }, rec?.first_day ?? null)
  const sourceLink = nav.jump !== undefined && nav.openHour !== null
  const { data, error, current } = useQuery<'sessions' | 'sessions_week' | 'month'>(
    scope === 'day' ? { q: 'sessions', date, times: sourceLink ? [] : times } : scope === 'week' ? { q: 'sessions_week', start: weekStart(date), times } : { q: 'month', month: monthOf(date), times },
    { live: true },
  )
  useLayoutEffect(() => {
    if (!current || !pending.current) return
    const { id, focus } = pending.current
    pending.current = null
    const target = document.querySelector<HTMLElement>(`.calendar-zoom [data-hour="${id}"]`)
    if (!target) return
    if (focus) target.focus({ preventScroll: true })
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    target.animate({ transform: ['scale(1.018)', 'scale(.996)', 'none'], opacity: [.82, 1, 1] }, { duration: 210, easing: 'cubic-bezier(.18,.8,.3,1)' })
  }, [data, current])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.shiftKey || (e.target instanceof HTMLElement && e.target.closest('textarea,input,[contenteditable=true]')) || document.querySelector('[aria-modal=true]')) return
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() === 'z') {
          const undo = document.querySelector<HTMLButtonElement>('.toast-action')
          if (undo?.textContent === 'Undo') {
            e.preventDefault()
            undo.click()
          }
        }
        return
      }
      if (e.key === 'Escape') select(null)
      const next = ({ d: 'day', w: 'week', m: 'month' } as const)[e.key.toLowerCase() as 'd' | 'w' | 'm']
      if (next && next !== scope) setNav({ date, scope: next, openHour: null })
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [date, scope, setNav])
  const write = useCallback((next: TimeCorrection[]) => {
    try {
      localStorage.setItem(storage, JSON.stringify(next))
      setTimes(next)
      return true
    } catch {
      toast({ text: 'Couldn’t save the time. Free some space and try again.', error: true })
      return false
    }
  }, [toast])
  const save = useCallback((s: SessionView, next: Interval) => {
    if (next.start_ms === s.start_ms && next.end_ms === s.end_ms) return
    if (!write(replaceTime(times, s, next))) return
    const id = identity(s)
    const from = document.querySelector<HTMLElement>(`.calendar-zoom [data-hour="${id}"]`)
    pending.current = { id, focus: from === document.activeElement }
    const destination = dayOf(next.start_ms)
    if ((scope === 'day' && date !== destination) || (scope === 'week' && weekStart(date) !== weekStart(destination))) {
      setNav({ date: destination, scope, openHour: null })
    }
    toast({ text: next === s.recorded ? 'Recorded time restored' : 'Session time changed', from, action: { label: 'Undo', run: () => write(times) } })
  }, [date, scope, times, setNav, toast, write])
  const calendar = useMemo(() => ({ selected, select, save }), [selected, save])
  const notice = (
    <div className="today-notice">
      <StatusNotice shell={shell} rec={rec} />
    </div>
  )
  return (
    <>
      <DateControls date={date} scope={scope} scopes={['day', 'week', 'month']} firstDay={firstDay} onChange={(d, s) => setNav({ date: d, scope: s, openHour: null, jump: Date.now() })} />
      {error && <p role="alert">Couldn’t open this calendar. Try again.</p>}
      <CalendarContext.Provider value={calendar}>
        {data && <CalendarZoom scope={'month' in data ? 'month' : 'days' in data ? 'week' : 'day'}>
          {'month' in data ? <Month view={data} setNav={setNav} onMark={onMark} notice={notice} />
            : 'days' in data ? <SessionWeek key={data.start} week={data} setNav={setNav} onAsk={onAsk} onMark={onMark} notice={notice} />
            : <SessionDay key={data.date} day={data} nav={current ? nav : { ...nav, openHour: null }} setNav={setNav} onAsk={onAsk} onMark={onMark} notice={notice} />}
        </CalendarZoom>}
      </CalendarContext.Provider>
    </>
  )
}

function Month({ view, setNav, onMark, notice }: { view: MonthView; setNav: (n: TodayNav) => void; onMark: (name: string) => void; notice: ReactNode }) {
  const { month } = view
  useEffect(() => {
    onMark('month_painted')
  }, [view, onMark])
  return (
    <div className="scroll month-page" key={month}>
      <div className="header">
        <h1 className="title">{monthTitle(month)}</h1>
        <WorkKey work={view.work} />
      </div>
      {notice}
      <MonthGrid view={view} setNav={setNav} />
    </div>
  )
}

function MonthGrid({ view, setNav }: { view: MonthView; setNav: (n: TodayNav) => void }) {
  const selected = useContext(CalendarContext)?.selected
  const lead = (parseKey(`${view.month}-01`).getDay() + 6) % 7
  return (
    <>
      <div className="month-frame">
        <FolderShapes />
        <div className="month-head">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
            <span key={d} className="month-dow">
              {d}
            </span>
          ))}
        </div>
        <div className="month">
          {Array.from({ length: lead }, (_, i) => (
            <div key={`e${i}`} className="month-day" />
          ))}
          {view.days.map((d) => (
            <div key={d.date} className="month-day" data-dim={selected && d.pieces.length > 0 && !d.workKeys?.includes(selected) || undefined}>
              {d.pieces.length > 0 ? (
                <DayFolder date={d.date} isToday={d.date === view.today} total={d.total_ms} color={d.color} pieces={d.pieces} onDay={() => setNav({ date: d.date, scope: 'day', openHour: null })} onSession={(start) => setNav({ date: d.date, scope: 'day', openHour: start })} />
              ) : (
                <button type="button" className={`month-plain${d.date === view.today ? ' today' : ''}`} disabled={d.date > view.today} onClick={() => setNav({ date: d.date, scope: 'day', openHour: null })}>
                  {parseKey(d.date).getDate()}
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
      {view.apps.length > 0 && <TimeByApp view={view} onDay={(date) => setNav({ date, scope: 'day', openHour: null })} />}
    </>
  )
}
