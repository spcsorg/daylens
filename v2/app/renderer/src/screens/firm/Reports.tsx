// The firm's week in numbers: its hours by client and by person, beside the week before.
import { useFirm } from '../../lib/firm.ts'
import { addDays, rangeTitle } from '../../lib/format.ts'
import { EmptyState } from '../../ui/status.tsx'
import { NotYet, time, shownWeek, WeekControls, weekQuery } from './parts.tsx'
import './firm.css'

export function Reports({ timeZone, week, onWeek, onClient, onPerson }: { timeZone: string; week: string | null; onWeek: (week: string | null) => void; onClient: (id: string) => void; onPerson: (id: string) => void }) {
  const { current, monday, asked } = shownWeek(week, timeZone)
  const { data, error, refetch } = useFirm('reports', weekQuery(asked))
  const share = (t: { seconds: number; billableSeconds: number }) => (t.seconds ? `${Math.round((t.billableSeconds / t.seconds) * 100)}%` : '0%')
  const stats = data && [
    ['Recorded', time(data.current.seconds), time(data.previous.seconds)],
    ['Billable', share(data.current), share(data.previous)],
    ['Timesheets approved', `${data.current.approved} of ${data.people.length}`, String(data.previous.approved)],
  ]
  return (
    <>
      <WeekControls current={current} timeZone={timeZone} read="reports" week={week} onWeek={onWeek} />
      <div className="header" data-page="report">
        <h1 className="title grow">{rangeTitle(monday, addDays(monday, 6))}</h1>
      </div>
      <div className="scroll">
        {!data && <NotYet error={error} what="the report" refetch={refetch} />}
        {stats && (
          <dl className="firm-stats">
            {stats.map(([name, now, before]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{now}</dd>
                <small>{before} the week before</small>
              </div>
            ))}
          </dl>
        )}
        {data && data.current.seconds === 0 && data.previous.seconds === 0 && <EmptyState>Nothing recorded this week.</EmptyState>}
        {data && (
          <div className="firm-columns">
            <Ranked title="Clients" rows={data.clients} onOpen={onClient} />
            <Ranked title="People" rows={data.people} onOpen={onPerson} />
          </div>
        )}
      </div>
    </>
  )
}

function Ranked({ title, rows, onOpen }: { title: string; rows: { id: string | null; name: string; seconds: number; previousSeconds: number }[]; onOpen: (id: string) => void }) {
  const shown = rows.filter((r) => r.seconds > 0 || r.previousSeconds > 0).toSorted((a, b) => b.seconds - a.seconds)
  const most = Math.max(1, ...shown.map((r) => r.seconds))
  if (!shown.length) return null
  return (
    <section>
      <h2 className="firm-heading">{title}</h2>
      {shown.map((r) => (
        <button key={r.id ?? ''} type="button" className="app-row firm-rank" disabled={!r.id} title={`${time(r.previousSeconds)} the week before`} onClick={() => r.id && onOpen(r.id)}>
          <span className="app-row-name">{r.name}</span>
          <span className="app-row-ms">{time(r.seconds)}</span>
          <span className="app-row-share">
            {r.seconds > 0 && <span style={{ width: `${(r.seconds / most) * 100}%` }} />}
          </span>
        </button>
      ))}
    </section>
  )
}
