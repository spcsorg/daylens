// The firm's clients with this week's time, and one client's projects and people.
import { useFirm } from '../../lib/firm.ts'
import { addDays, rangeTitle } from '../../lib/format.ts'
import { Icon } from '../../ui/Icon.tsx'
import { SlidingList } from '../../ui/records.tsx'
import { EmptyState } from '../../ui/status.tsx'
import type { FirmClients } from '../../../../shared/firm.ts'
import { FirmRow, Initials, NotYet, shownWeek, time, WeekControls, weekQuery, type FirmNav } from './parts.tsx'
import './firm.css'

const LIST = new Intl.ListFormat('en-GB')
const count = (n: number) => `${n} ${n === 1 ? 'project' : 'projects'}`

/** `reports`: whether this person can also see who worked on a client. */
export function Clients({ timeZone, nav, setNav, reports, onPerson }: { timeZone: string; nav: FirmNav; setNav: (n: FirmNav) => void; reports: boolean; onPerson: (id: string) => void }) {
  const { current, monday, asked } = shownWeek(nav.week, timeZone)
  const { data, error, refetch } = useFirm('clients', weekQuery(asked))
  const clients = data?.clients.filter((c) => !c.archived) ?? []
  const selected = clients.find((c) => c.id === nav.open) ?? clients[0]
  return (
    <>
      <WeekControls current={current} timeZone={timeZone} read="clients" week={nav.week} onWeek={(week) => setNav({ ...nav, week })} />
      <div className="header">
        <h1 className="title grow">{rangeTitle(monday, addDays(monday, 6))}</h1>
        {data?.showsHours && <p className="apps-total">{time(clients.reduce((n, c) => n + c.seconds, 0))}</p>}
      </div>
      <div className="apps">
        {!data && <NotYet error={error} what="the clients" refetch={refetch} />}
        {data && !selected && <EmptyState>No clients yet.</EmptyState>}
        {data && selected && (
          <div className="apps-layout">
            <SlidingList of={data} selected={selected.id}>
              {clients.map((c) => (
                <FirmRow key={c.id} name={c.name} seconds={data.showsHours ? c.seconds : null} note={count(c.projects.filter((p) => !p.archived).length)} selected={c === selected} onClick={() => setNav({ ...nav, open: c.id })} />
              ))}
            </SlidingList>
            <Client key={selected.id} client={selected} hours={data.showsHours} week={asked} reports={reports} onPerson={onPerson} />
          </div>
        )}
      </div>
    </>
  )
}

function Client({ client, hours, week, reports, onPerson }: { client: FirmClients['clients'][number]; hours: boolean; week: string | null; reports: boolean; onPerson: (id: string) => void }) {
  const { data } = useFirm(reports ? 'reports' : null, weekQuery(week))
  const people = data?.clients.find((c) => c.id === client.id)?.contributors.filter((p) => p.seconds > 0) ?? []
  const projects = client.projects.filter((p) => !p.archived)
  return (
    <div className="app-detail" aria-label={client.name}>
      <div className="app-head">
        <Initials name={client.name} size={44} />
        <div className="grow">
          <h2 className="app-name">{client.name}</h2>
          <p className="app-time">{[hours && time(client.seconds), !client.billable && 'Not billable'].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      <h3 className="firm-heading">Projects</h3>
      {!projects.length && <p className="muted">No projects yet.</p>}
      <ul className="firm-list">
        {projects.map((p) => (
          <li key={p.id}>
            <span className="grow">
              <b>{p.name}</b>
              <small>{p.assignments.length ? LIST.format(p.assignments.map((a) => (a.team ? `${a.name} team` : a.name))) : 'No one assigned'}</small>
            </span>
            {hours && time(p.seconds)}
          </li>
        ))}
      </ul>
      {people.length > 0 && (
        <>
          <h3 className="firm-heading">People</h3>
          <ul className="firm-list">
            {people.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => onPerson(p.id)}>
                  <Initials name={p.name} size={24} />
                  <span className="grow">{p.name}</span>
                  {time(p.seconds)}
                  <Icon name="chevron-right" size={12} />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
