import { useEffect } from 'react'
import type { MonthView } from '../../../../shared/today.ts'
import type { RecordingView, ShellState } from '../../../../shared/types.ts'
import { useQuery } from '../../lib/api.ts'
import { duration, monthOf, monthTitle, parseKey, weekStart } from '../../lib/format.ts'
import { DateControls } from '../../shell/DateControls.tsx'
import { AppIcon } from '../../ui/records.tsx'
import { StatusNotice } from '../../ui/status.tsx'
import { DayFolder, FolderShapes } from './DayFolder.tsx'
import { SessionDay } from './SessionDay.tsx'
import { SessionWeek } from './SessionWeek.tsx'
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

export function Today({ nav, setNav, shell, rec, onAsk, onMark }: { nav: TodayNav; setNav: (n: TodayNav) => void; shell: ShellState | null; rec: RecordingView | null; onAsk: (question: string) => void; onMark: (name: string) => void }) {
  const { date, scope } = nav
  const ws = weekStart(date)
  const notice = (
    <div className="today-notice">
      <StatusNotice shell={shell} rec={rec} />
    </div>
  )
  return (
    <>
      <DateControls date={date} scope={scope} scopes={['day', 'week', 'month']} firstDay={rec?.first_day ?? null} onChange={(d, s) => setNav({ date: d, scope: s, openHour: null, jump: Date.now() })} />
      {scope === 'day' && <SessionDay key={date} nav={nav} setNav={setNav} onAsk={onAsk} onMark={onMark} notice={notice} />}
      {scope === 'week' && <SessionWeek key={ws} start={ws} setNav={setNav} onAsk={onAsk} onMark={onMark} notice={notice} />}
      {scope === 'month' && (
        <>
          <div className="header">
            <h1 className="title grow">{monthTitle(monthOf(date))}</h1>
          </div>
          {notice}
          <MonthGrid month={monthOf(date)} setNav={setNav} onMark={onMark} />
        </>
      )}
    </>
  )
}

function ByApp({ apps }: { apps: { id: string; name: string; ms: number }[] }) {
  if (apps.length === 0) return null
  return (
    <div className="totals">
      <h2 className="section-label">Time by app</h2>
      {apps.map((a) => (
        <div className="total-row" key={a.id}>
          <AppIcon id={a.id} name={a.name} size={16} />
          <span className="grow">{a.name}</span>
          <span className="ms">{duration(a.ms)}</span>
        </div>
      ))}
    </div>
  )
}

function MonthGrid({ month, setNav, onMark }: { month: string; setNav: (n: TodayNav) => void; onMark: (name: string) => void }) {
  const { data } = useQuery({ q: 'month', month }, { live: true })
  const view: MonthView | null = data && data.month === month ? data : null
  useEffect(() => {
    if (view) onMark('month_painted')
  }, [view, onMark])
  if (!view) return <div className="scroll" />
  const lead = (parseKey(`${month}-01`).getDay() + 6) % 7
  return (
    <div className="scroll">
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
            <div key={d.date} className="month-day">
              {d.pieces.length > 0 ? (
                <DayFolder date={d.date} isToday={d.date === view.today} total={d.total_ms} pieces={d.pieces} onDay={() => setNav({ date: d.date, scope: 'day', openHour: null })} onHour={(start) => setNav({ date: d.date, scope: 'day', openHour: start })} />
              ) : (
                <button type="button" className={`month-plain${d.date === view.today ? ' today' : ''}`} disabled={d.date > view.today} onClick={() => setNav({ date: d.date, scope: 'day', openHour: null })}>
                  {parseKey(d.date).getDate()}
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
      <ByApp apps={view.apps} />
    </div>
  )
}
