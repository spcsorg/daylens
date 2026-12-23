// Enterprise's week: a row per clock hour, a block per hour of each day.
import { useLayoutEffect, type CSSProperties } from 'react'
import type { WeekView } from '../../../../shared/today.ts'
import { useQuery } from '../../lib/api.ts'
import { duration, hourLabel, parseKey, shortDay } from '../../lib/format.ts'
import { Fade } from '../../ui/Fade.tsx'
import { WeekBlock } from '../../ui/records.tsx'
import { EmptyState } from '../../ui/status.tsx'
import { EMPTY } from './copy.ts'
import type { TodayNav } from './Today.tsx'
import { weekPieces, weekTotal, type Piece } from './weekSummary.ts'

export function WeekGrid({ start, setNav, onMark, onTotal, openHour, onOpenHour }: { start: string; setNav: (n: TodayNav) => void; onMark: (name: string) => void; onTotal: (ms: number | null) => void; openHour: number | null; onOpenHour: (start: number) => void }) {
  const { data } = useQuery({ q: 'week', start }, { live: true })
  const week: WeekView | null = data && data.start === start ? data : null
  useLayoutEffect(() => {
    if (week) onMark('week_painted')
    onTotal(week ? weekTotal(week) : null)
  }, [week, onMark, onTotal])
  if (!week) return <div className="scroll" />
  const hours = week.days.flatMap((d) => d.blocks.map((b) => new Date(b.start_ms).getHours()))
  if (hours.length === 0)
    return (
      <div className="scroll">
        {start <= week.today && <EmptyState>{EMPTY.week}</EmptyState>}
      </div>
    )
  const lo = Math.min(...hours)
  const hi = Math.max(...hours)
  const rows = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
  return (
    <div className="scroll">
      <div className="week" style={{ '--days': week.days.map((d) => (d.total_ms ? 'minmax(0, 1fr)' : '72px')).join(' ') } as CSSProperties}>
        <span />
        {week.days.map((d) => (
          <button key={d.date} className={`week-head${d.date === week.today ? ' today' : ''}`} disabled={d.date > week.today} onClick={() => setNav({ date: d.date, scope: 'day', openHour: null })}>
            {shortDay(d.date).split(' ')[0]}
            <span className="n">{parseKey(d.date).getDate()}</span>
            <span className="faint">{d.total_ms ? duration(d.total_ms) : '\u00a0'}</span>
          </button>
        ))}
        {rows.map((h) => (
          <WeekRow key={h} hour={h} week={week} openHour={openHour} onOpenHour={onOpenHour} />
        ))}
      </div>
      <ByWork pieces={weekPieces(week)} />
    </div>
  )
}

function ByWork({ pieces }: { pieces: Piece[] }) {
  if (pieces.length === 0) return null
  const top = pieces[0]!.ms
  return (
    <div className="totals by-work">
      <h2 className="section-label">Time by piece of work</h2>
      {pieces.map((p) => (
        <div className="total-row" key={p.title}>
          <span className="grow">
            <Fade className="total-title">{p.title}</Fade>
            <span className="total-bar" style={{ width: `${(p.ms / top) * 100}%` }} />
          </span>
          <span className="ms">{duration(p.ms)}</span>
        </div>
      ))}
    </div>
  )
}

function WeekRow({ hour, week, openHour, onOpenHour }: { hour: number; week: WeekView; openHour: number | null; onOpenHour: (start: number) => void }) {
  return (
    <>
      <div className="week-hour">{hourLabel(new Date(2000, 0, 1, hour).getTime())}</div>
      {week.days.map((d) => {
        const b = d.blocks.find((x) => new Date(x.start_ms).getHours() === hour)
        return (
          <div className="week-cell" key={d.date}>
            {b && (
              <WeekBlock
                title={b.title}
                length={b.ms > 0 ? duration(b.ms) : undefined}
                call={b.call}
                current={d.date === week.today && hour === new Date().getHours()}
                start={b.start_ms}
                open={openHour === b.start_ms}
                onClick={() => onOpenHour(b.start_ms)}
              />
            )}
          </div>
        )
      })}
    </>
  )
}
