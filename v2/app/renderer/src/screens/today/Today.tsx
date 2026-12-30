import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactNode } from 'react'
import type { Downtime, Interval, SessionView, TimeCorrection } from '../../../../shared/sessions.ts'
import type { MonthView } from '../../../../shared/today.ts'
import type { RecordingView, ShellState } from '../../../../shared/types.ts'
import { useQuery } from '../../lib/api.ts'
import { dateKey, monthOf, monthTitle, parseKey, weekStart } from '../../lib/format.ts'
import { useToast } from '../../ui/overlays.tsx'
import { CalendarContext } from './SessionGesture.tsx'
import { dayOf, downtimeNotice, identity, replaceTime } from './calendarTime.ts'
import { corrections, forgetDeleted, onCorrections, setCorrections } from './corrections.ts'
import { DateControls } from '../../shell/DateControls.tsx'
import { Notice, StatusNotice } from '../../ui/status.tsx'
import { StudyLabels } from '../settings/Study.tsx'
import { DayFolder, FolderShapes } from './DayFolder.tsx'
import { SessionDay } from './SessionDay.tsx'
import { SessionWeek } from './SessionWeek.tsx'
import { TimeByApp } from './TimeByApp.tsx'
import { WorkKey } from './WorkKey.tsx'
import './today.css'

export type Scope = 'day' | 'week' | 'month'

function settleCalendar(e: PointerEvent<HTMLDivElement>) {
  const [move] = e.currentTarget.getAnimations()
  if (!move) return
  move.finish()
  const target = (e.target as Element).closest<HTMLElement>('button, .df-glass')
  if (!target || target.matches('.session, .week-session') || e.button !== 0 || e.pointerType !== 'mouse') return
  if (target.contains(document.elementFromPoint(e.clientX, e.clientY))) return
  const { pointerId, clientX, clientY } = e
  target.setPointerCapture(pointerId)
  const release = (p: globalThis.PointerEvent) => {
    if (p.pointerId === pointerId && Math.hypot(p.clientX - clientX, p.clientY - clientY) >= 4) target.releasePointerCapture(pointerId)
  }
  target.addEventListener('pointermove', release)
  target.addEventListener('lostpointercapture', () => target.removeEventListener('pointermove', release), { once: true })
}

export interface TodayNav {
  date: string
  scope: Scope
  // A moment inside what is open: the start of a session, or of an hour another screen linked to.
  openHour: number | null
  // Set by each jump from elsewhere (Search), so jumping to the same hour again scrolls to it again.
  jump?: number
}

// A day goes on changing for a little after it ends: its last session is still "Now", and its last pages are still being read.
const SETTLES_MS = 10 * 60_000
const period = { day: (date: string) => date, week: weekStart, month: monthOf }
const order = { day: 0, week: 1, month: 2 }

/** Whether new activity can still change the day, week or month a date is in. */
export const changing = (scope: Scope, date: string) => period[scope](date) >= period[scope](dateKey(new Date(Date.now() - SETTLES_MS)))

export function Today({ nav, setNav, shell, rec, onAsk, onMark }: { nav: TodayNav; setNav: (n: TodayNav) => void; shell: ShellState | null; rec: RecordingView | null; onAsk?: (question: string) => void; onMark: (name: string) => void }) {
  const { date, scope } = nav
  const toast = useToast()
  const [selected, select] = useState<string | null>(null)
  const times = useSyncExternalStore(onCorrections, corrections)
  const pending = useRef<{ id: number; focus: boolean } | null>(null)
  const firstDay = times.reduce((first, t) => {
    const d = dayOf(t.start_ms)
    return first && d < first ? d : first
  }, rec?.first_day ?? null)
  const sourceLink = nav.jump !== undefined && nav.openHour !== null
  const { data, error, current } = useQuery<'sessions' | 'sessions_week' | 'month'>(
    scope === 'day' ? { q: 'sessions', date, times: sourceLink ? [] : times, ...(import.meta.env.MODE === 'volunteer' && shell?.study?.phase === 'on' && { study: true }) } : scope === 'week' ? { q: 'sessions_week', start: weekStart(date), times } : { q: 'month', month: monthOf(date), times },
    { live: changing(scope, date) },
  )
  const page = useRef<HTMLDivElement>(null)
  const shown = data && ('month' in data ? 'month' : 'days' in data ? 'week' : 'day')
  const previous = useRef<Scope | null>(shown)
  useLayoutEffect(() => {
    const from = previous.current
    previous.current = shown
    if (!from || !shown || from === shown || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const x = order[shown] > order[from] ? 12 : -12
    const move = page.current!.animate(
      { transform: [`translateX(${x}px)`, 'none'], opacity: [.7, 1] },
      { duration: 170, easing: 'cubic-bezier(.22,1,.36,1)' },
    )
    return () => move.cancel()
  }, [shown])
  useLayoutEffect(() => {
    if (!current || !pending.current) return
    const { id, focus } = pending.current
    pending.current = null
    const target = page.current?.querySelector<HTMLElement>(`[data-hour="${id}"]`)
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
      setCorrections(next)
      return true
    } catch {
      toast({ text: 'Couldn’t save the time. Free some space and try again.', error: true })
      return false
    }
  }, [toast])
  const save = useCallback((s: SessionView, next: Interval) => {
    if (next.start_ms === s.start_ms && next.end_ms === s.end_ms) return
    // Not this render's: a deletion during a drag has already taken its own.
    const before = corrections()
    if (!write(replaceTime(before, s, next))) return
    const id = identity(s)
    const from = page.current?.querySelector<HTMLElement>(`[data-hour="${id}"]`)
    pending.current = { id, focus: from === document.activeElement }
    const destination = dayOf(next.start_ms)
    if ((scope === 'day' && date !== destination) || (scope === 'week' && weekStart(date) !== weekStart(destination))) {
      setNav({ date: destination, scope, openHour: null })
    }
    toast({ text: next === s.recorded ? 'Recorded time restored' : 'Session time changed', action: { label: 'Undo', run: () => { if (write(before)) void forgetDeleted().catch(() => {}) } } })
  }, [date, scope, setNav, toast, write])
  const calendar = useMemo(() => ({ selected, select, save }), [selected, save])
  const notice = (
    <div className="today-notice">
      <StatusNotice shell={shell} rec={rec} />
      {shell && data && 'downtime' in data && data.date === data.today && data.downtime && (
        <DowntimeNotice key={shell.workAccount?.member?.memberId} shell={shell} gap={data.downtime} today={data.today} />
      )}
      {import.meta.env.MODE === 'volunteer' && shell?.study?.phase === 'on' && data && 'sessions' in data && <StudyLabels key={data.date} day={data} since={shell.study.since} />}
    </div>
  )
  return (
    <>
      <DateControls date={date} scope={scope} scopes={['day', 'week', 'month']} firstDay={firstDay} onChange={(d, s) => setNav({ date: d, scope: s, openHour: null, jump: Date.now() })} />
      {error && <p role="alert">Couldn’t open this calendar. Try again.</p>}
      <CalendarContext.Provider value={calendar}>
        {data && <div className="calendar-view" ref={page} onPointerDownCapture={settleCalendar}>
          {'month' in data ? <Month view={data} setNav={setNav} onMark={onMark} notice={notice} />
            : 'days' in data ? <SessionWeek key={data.start} week={data} setNav={setNav} onAsk={onAsk} onMark={onMark} notice={notice} />
            : <SessionDay key={data.date} day={data} nav={current ? nav : { ...nav, openHour: null }} setNav={setNav} onAsk={onAsk} onMark={onMark} notice={notice} />}
        </div>}
      </CalendarContext.Provider>
    </>
  )
}

function DowntimeNotice({ shell, gap, today }: { shell: ShellState; gap: Downtime; today: string }) {
  const toast = useToast()
  const key = `daylens.dismissedDowntime.${shell.workAccount?.member?.memberId ?? 'personal'}`
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  })
  const notice = downtimeNotice(gap, today, dismissed, shell.platform === 'linux' ? null : shell.login_item)
  if (!notice) return null
  const dismiss = () => {
    try {
      localStorage.setItem(key, gap.token)
      setDismissed(gap.token)
    } catch {
      toast({ text: 'Couldn’t dismiss this notice. Free some space and try again.', error: true })
    }
  }
  return <Notice kind="history" {...notice} onDismiss={dismiss} />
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
                <DayFolder date={d.date} isToday={d.date === view.today} total={d.total_ms} color={d.color} pieces={d.pieces} setNav={setNav} />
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
