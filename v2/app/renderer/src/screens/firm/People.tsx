// The people someone looks after, and one person's week as the firm sees it.
import { useState } from 'react'
import type { PersonRow, PersonWork } from '../../../../shared/firm.ts'
import { prepare, useFirm } from '../../lib/firm.ts'
import { addDays, firmDay, plainDay, rangeTitle, workOnDay } from '../../lib/format.ts'
import { WeekBars } from '../apps/Apps.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { SlidingList } from '../../ui/records.tsx'
import { EmptyState } from '../../ui/status.tsx'
import { FirmRow, Initials, NotYet, shownWeek, STATUS, time, WeekControls, weekQuery, type FirmNav } from './parts.tsx'
import './firm.css'

const personQuery = (id: string, week: string | null) => ({ id, range: 'week', ...weekQuery(week) })

/** `directory`: whether this person can also see addresses, approvers and clients. */
export function People({ nav, setNav, directory, timeZone }: { nav: FirmNav; setNav: (n: FirmNav) => void; directory: boolean; timeZone: string }) {
  const [find, setFind] = useState('')
  const { current, monday, asked } = shownWeek(nav.week, timeZone)
  const { data, error, refetch } = useFirm('people', weekQuery(asked))
  const words = find.trim().toLowerCase()
  const everyone = data?.toSorted((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name)) ?? []
  const rows = everyone.filter((p) => [p.name, p.title, ...p.teams].some((x) => x.toLowerCase().includes(words)))
  const selected = everyone.find((p) => p.memberId === nav.open) ?? rows[0]
  return (
    <>
      <WeekControls current={current} timeZone={timeZone} read="people" week={nav.week} onWeek={(week) => setNav({ ...nav, week })} />
      <div className="header">
        <h1 className="title grow">{rangeTitle(monday, addDays(monday, 6))}</h1>
        {data && <p className="apps-total">{time(everyone.reduce((n, p) => n + p.seconds, 0))}</p>}
      </div>
      <div className="apps">
        {!data && <NotYet error={error} what="the people" refetch={refetch} />}
        {data && !everyone.length && <EmptyState>No one has joined yet.</EmptyState>}
        {data && everyone.length > 0 && (
          <div className="apps-layout">
            <div className="firm-people">
              <label className="apps-filter">
                <Icon name="search" />
                <input placeholder="Search" aria-label="Search people" value={find} onChange={(e) => setFind(e.target.value)} />
              </label>
              <SlidingList of={`${monday}|${words}`} selected={selected?.memberId ?? null}>
                {rows.map((p) => (
                  <FirmRow key={p.memberId} name={p.name} seconds={p.seconds} note={p.teams.join(', ') || p.title} selected={p === selected} onNear={() => prepare('person', personQuery(p.memberId, asked))} onClick={() => setNav({ ...nav, open: p.memberId })} />
                ))}
              </SlidingList>
              {!rows.length && <p className="muted">No one matches “{find.trim()}”.</p>}
            </div>
            {selected && <Person key={`${selected.memberId}|${monday}`} row={selected} week={asked} directory={directory} timeZone={timeZone} />}
          </div>
        )}
      </div>
    </>
  )
}

function Person({ row, week, directory, timeZone }: { row: PersonRow; week: string | null; directory: boolean; timeZone: string }) {
  const { data, error, refetch } = useFirm('person', personQuery(row.memberId, week))
  const { data: all } = useFirm(directory ? 'directory' : null)
  const [day, setDay] = useState<string | null>(null)
  const about = all?.people.find((p) => p.id === row.memberId)
  const facts = [
    ['Email', about?.email],
    ['Approver', about?.approver],
    ['Clients', about?.clients.map((c) => c.name).join(', ')],
    ['Timesheet', data && STATUS[data.timesheet?.status ?? 'missing']],
  ].filter((f): f is [string, string] => !!f[1])
  return (
    <div className="app-detail" aria-label={row.name}>
      <div className="app-head">
        <Initials name={row.name} size={44} />
        <div className="grow">
          <h2 className="app-name">{row.name}</h2>
          <p className="app-time">{[row.title, time(row.seconds), row.billableShare !== null && `${Math.round(row.billableShare * 100)}% billable`].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      {!data && <NotYet error={error} what={`${row.name.split(' ')[0]}’s week`} refetch={refetch} />}
      {data && data.totals.seconds > 0 && <WeekBars days={data.days.map((d) => ({ date: d.date, total_ms: d.seconds * 1000 }))} today={firmDay(Date.now(), timeZone)} onDay={(d) => setDay(d === day ? null : d)} />}
      {data && data.totals.seconds === 0 && <p className="muted">Nothing recorded this week.</p>}
      {data && day && <PersonDay data={data} day={day} timeZone={timeZone} />}
      {data && !day && data.totals.seconds > 0 && <PersonWeek data={data} />}
      {facts.length > 0 && (
        <dl className="firm-facts">
          {facts.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

const workOf = (data: PersonWork, projectId: string | null | undefined) => {
  const p = projectId ? data.projects[projectId] : undefined
  return p ? `${p.clientName} · ${p.name}` : 'No project'
}

function PersonWeek({ data }: { data: PersonWork }) {
  return (
    <>
      {!!data.byClient?.length && (
        <>
          <h3 className="firm-heading">Clients</h3>
          <ul className="firm-list">
            {data.byClient.map((client) => (
              <li key={client.clientId ?? ''}>
                <span className="grow">{client.name}</span>
                {time(client.seconds)}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3 className="firm-heading">Work</h3>
      <ul className="firm-list">
        {data.byProject.map((p) => (
          <li key={p.projectId ?? ''}>
            <span className="grow">{workOf(data, p.projectId)}</span>
            {time(p.seconds)}
          </li>
        ))}
      </ul>
      {data.apps.length > 0 && (
        <>
          <h3 className="firm-heading">Apps</h3>
          <ul className="firm-list">
            {data.apps.map((a) => (
              <li key={a.name}>
                <span className="grow">{a.name}</span>
                {time(a.seconds)}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

/** One day's pieces of work in order, at the firm's own time. */
function PersonDay({ data, day, timeZone }: { data: PersonWork; day: string; timeZone: string }) {
  const at = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(ms).replace(':00', '')
  const entries = workOnDay(data.entries, day, timeZone)
  return (
    <>
      <h3 className="firm-heading">{plainDay(day)}</h3>
      <ul className="firm-list">
        {entries.map((e) => (
          <li key={e.start}>
            <span className="grow">
              <b>{e.label}</b>
              <small>
                {at(e.start)} to {at(e.end)} · {workOf(data, e.projectId)}
              </small>
            </span>
            {time((e.end - e.start) / 1000)}
          </li>
        ))}
      </ul>
    </>
  )
}
