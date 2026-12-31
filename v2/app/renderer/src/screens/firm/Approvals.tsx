// The weeks people sent, and what they sent, to approve or send back.
import { useEffect, useState, type CSSProperties } from 'react'
import type { ProjectDecision, ProjectInbox, QueueRow, Review } from '../../../../shared/firm.ts'
import { change, prepare, useFirm } from '../../lib/firm.ts'
import { addDays, firmWeek, dayMonth, rangeTitle, shortDay } from '../../lib/format.ts'
import { Button, Segmented } from '../../ui/controls.tsx'
import { Dialog, useToast } from '../../ui/overlays.tsx'
import { SlidingList } from '../../ui/records.tsx'
import { EmptyState } from '../../ui/status.tsx'
import { firmTime, FirmRow, NotYet, STATUS, time, WeekControls, weekQuery, type FirmNav } from './parts.tsx'
import './firm.css'

const ORDER = ['submitted', 'rejected', 'draft', 'missing', 'approved'] as const

/** `admin`: an owner or admin, who can also reopen an approved week. */
export function Approvals({ nav, setNav, admin, timeZone }: { nav: FirmNav; setNav: (n: FirmNav) => void; admin: boolean; timeZone: string }) {
  const { data, error, refetch } = useFirm('approvals', weekQuery(nav.week))
  const [approving, setApproving] = useState<readonly string[]>([])
  const toast = useToast()
  const approve = async (sheet: Review, name: string) => {
    if (approving.includes(sheet.id)) return
    setApproving(ids => [...ids, sheet.id])
    try {
      const failed = await change({ change: 'approve', body: { sheets: [{ id: sheet.id, version: sheet.version }] } })
      toast(failed ? { text: failed, error: true } : { text: `Approved ${name}’s week.` })
    } finally {
      setApproving(ids => ids.filter(id => id !== sheet.id))
    }
  }
  const current = firmWeek(timeZone)
  const monday = nav.week ?? current
  const [filter, setFilter] = useState<'all' | 'submitted' | 'staff' | 'approved'>('all')
  const everyone = data ? ORDER.flatMap((s) => data.people.filter((p) => p.status === s)) : []
  const waitingOnReview = (r: QueueRow) => r.status === 'submitted' || !!r.changeRequested
  const rows = everyone.filter((r) => filter === 'submitted' ? waitingOnReview(r) : filter === 'all' || (filter === 'staff' ? r.status !== 'submitted' && r.status !== 'approved' : r.status === filter))
  const selected = rows.find((r) => r.memberId === nav.open) ?? rows[0]
  const waiting = everyone.filter(waitingOnReview).length + (data?.projectInbox?.requests.length ?? 0)
  const summary = filter === 'staff' ? `${rows.length} with staff` : filter === 'approved' ? `${rows.length} approved` : waiting ? `${waiting} to review` : 'Nothing to review'
  const elsewhere = data?.waitingElsewhere[0]
  const inbox = data?.projectInbox
  return (
    <>
      <WeekControls current={current} read="approvals" week={nav.week} onWeek={(week) => setNav({ ...nav, week })} />
      <div className="header">
        <h1 className="title grow">{rangeTitle(monday, addDays(monday, 6))}</h1>
        {data && <p className="apps-total">{summary}</p>}
      </div>
      <div className="apps">
        {!data && <NotYet error={error} what="the timesheets" refetch={refetch} />}
        {(everyone.length > 0 || elsewhere || inbox?.requests.length) ? (
          <div className="firm-filters">
            {everyone.length > 0 && (
              <Segmented
                label="Timesheet status"
                value={filter}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'submitted', label: 'To review' },
                  { value: 'staff', label: 'With staff' },
                  { value: 'approved', label: 'Approved' },
                ]}
                onChange={(next) => {
                  if (next === filter) return
                  setFilter(next)
                  setNav({ ...nav, open: null })
                }}
              />
            )}
            {elsewhere && (
              <button
                type="button"
                className="firm-elsewhere"
                onPointerEnter={() => prepare('approvals', { date: elsewhere.weekStart })}
                onClick={() => {
                  setFilter('submitted')
                  setNav({ week: elsewhere.weekStart, open: null })
                }}
              >
                {elsewhere.count} to review · Week of {dayMonth(elsewhere.weekStart)}
              </button>
            )}
            {inbox?.requests.length ? <ProjectRequests key={inbox.requests[0]!.id} inbox={inbox} /> : null}
          </div>
        ) : null}
        {data && !rows.length && !inbox?.requests.length && (
          <EmptyState>
            {!everyone.length ? 'No timesheets this week.' : filter === 'staff' ? 'Everyone has sent their week.' : filter === 'approved' ? 'No weeks approved yet.' : 'You’re caught up.'}
          </EmptyState>
        )}
        {data && selected && (
          <div className="apps-layout">
            <SlidingList key={filter} of={data} selected={selected.memberId} count={rows.length}>
              {(first, end) => rows.slice(first, end).map((r) => (
                <FirmRow
                  key={r.memberId}
                  name={r.name}
                  seconds={r.sheet ? r.hours * 3600 : null}
                  note={r.changeRequested ? 'Change requested' : STATUS[r.status]}
                  waiting={waitingOnReview(r)}
                  selected={r === selected}
                  onNear={() => r.sheet && prepare('approval', { id: r.sheet.id })}
                  onClick={() => setNav({ ...nav, open: r.memberId })}
                />
              ))}
            </SlidingList>
            <Sheet
              key={selected.sheet?.id ?? selected.memberId}
              row={selected}
              admin={admin}
              timeZone={timeZone}
              busy={!!selected.sheet && approving.includes(selected.sheet.id)}
              approve={approve}
              refreshQueue={refetch}
            />
          </div>
        )}
      </div>
    </>
  )
}

function ProjectRequests({ inbox }: { inbox: ProjectInbox }) {
  const [open, setOpen] = useState(false)
  const [projectId, setProjectId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { id, name, reason, weekStart, canForward } = inbox.requests[0]!
  const decide = async (body: ProjectDecision) => {
    if (busy) return
    setBusy(true)
    const failed = await change({ change: 'review-project', body })
    setBusy(false)
    if (failed) return setError(failed)
    setOpen(false)
  }
  return <>
    <button className="firm-elsewhere" type="button" onClick={() => setOpen(true)}>Project requests · {inbox.requests.length}</button>
    {open && <Dialog label="Project request" onClose={() => !busy && setOpen(false)}>
      <h2>Project request</h2>
      <div className="firm-reason">
        <b>{name} · {rangeTitle(weekStart, addDays(weekStart, 6))}</b>
        <p className="firm-note">{reason}</p>
        {!!inbox.projects.length && <select className="field" aria-label="Project" disabled={busy} value={projectId} onChange={e => setProjectId(e.target.value)}>
          <option disabled value="">Choose a project</option>
          {inbox.projects.map(p => <option key={p.id} value={p.id}>{p.client} · {p.name}</option>)}
        </select>}
        {error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          {!!inbox.projects.length && <Button kind="primary" disabled={busy || !projectId} onClick={() => void decide({ id, action: 'assign', projectId })}>Assign for this week</Button>}
          {canForward && <Button disabled={busy} onClick={() => void decide({ id, action: 'forward' })}>Send to admin</Button>}
          <Button kind="quiet" disabled={busy} onClick={() => void decide({ id, action: 'decline' })}>Decline</Button>
        </div>
      </div>
    </Dialog>}
  </>
}

/** What is worth a second look before approving. */
function flags(r: QueueRow): string[] {
  // Entering more is usual: time matched to no client stays on the person's computer, and they add it themselves.
  const missing = r.trackedSeconds - r.hours * 3600
  return [
    missing >= 2 * 3600 && `${time(missing)} less than Daylens recorded`,
    r.unattributedSeconds >= 1.5 * 3600 && `${time(r.unattributedSeconds)} recorded without a project`,
  ].filter((x) => x !== false)
}

function Sheet({ row, admin, timeZone, busy, approve, refreshQueue }: {
  row: QueueRow
  admin: boolean
  timeZone: string
  busy: boolean
  approve: (sheet: Review, name: string) => Promise<void>
  refreshQueue: () => void
}) {
  const { data: preview, error, refetch } = useFirm(row.sheet ? 'approval' : null, row.sheet ? { id: row.sheet.id } : undefined)
  const stale = preview && row.sheet && (preview.id !== row.sheet.id || preview.version < row.sheet.version)
  const data = stale ? null : preview
  const [asking, setAsking] = useState<'send-back' | 'reopen' | null>(null)
  const first = row.name.split(' ')[0]!
  const newer = data && row.sheet && data.version > row.sheet.version
  useEffect(() => {
    if (newer) refreshQueue()
  }, [newer, data?.version, refreshQueue])
  const status = data?.status ?? row.status
  const requested = !!data?.changeRequest || !!row.changeRequested
  const currentTotals = !data || (data.id === row.sheet?.id && data.version === row.sheet.version)
  return (
    <div className="app-detail firm-review" aria-label={row.name}>
      <div className="app-head">
        <div className="grow">
          <h2 className="app-name">{row.name}</h2>
          {currentTotals && <p className="app-time">{row.sheet ? `${time(row.hours * 3600)} entered · ${time(row.trackedSeconds)} recorded · ${time(row.billableHours * 3600)} billable` : `${time(row.trackedSeconds)} recorded`}</p>}
        </div>
        {status === 'submitted' && (
          <>
            <Button kind={requested ? 'primary' : 'secondary'} disabled={busy || !data} onClick={() => setAsking('send-back')}>
              Send back
            </Button>
            <Button kind={requested ? 'secondary' : 'primary'} loading={busy} disabled={!data || requested} onClick={() => data && void approve(data, row.name)}>
              Approve
            </Button>
          </>
        )}
        {status === 'approved' && admin && (
          <Button kind={requested ? 'primary' : 'secondary'} disabled={busy || !data} onClick={() => setAsking('reopen')}>
            Reopen
          </Button>
        )}
      </div>
      {currentTotals && status === 'submitted' && flags(row).map((f) => <p key={f} className="firm-flag">{f}</p>)}
      {data?.changeRequest && (
        <div className="firm-note">
          <b>Change requested</b>
          <p>{data.changeRequest}</p>
          {status === 'approved' && <p>{admin ? 'Reopen this week, then send it back.' : 'An admin can reopen this week.'}</p>}
        </div>
      )}
      {data?.note && (
        <div className="firm-note">
          <b>{status === 'rejected' ? 'Sent back' : 'Reopened'}</b>
          <p>{data.note}</p>
        </div>
      )}
      {!row.sheet && <p className="muted">{first} hasn’t started this week’s timesheet.</p>}
      {row.sheet && !data && <NotYet error={stale ? "stale" : error} what="this timesheet" refetch={refetch} />}
      {data && (data.rows.length ? <Hours review={data} /> : <p className="muted">Nothing on it yet.</p>)}
      {data?.approved && <p className="muted">Approved{data.approved.by ? ` by ${data.approved.by}` : ''} on {firmTime(data.approved.at, timeZone, true)}.</p>}
      {asking && row.sheet && <Reason asking={asking} first={first} review={data ?? row.sheet} stale={!data} onClose={() => setAsking(null)} />}
    </div>
  )
}

function Hours({ review }: { review: Review }) {
  const recorded = (seconds: number) => (seconds ? time(seconds) : '')
  const cell = (hours: number) => recorded(hours * 3600)
  const tracked = review.trackedSeconds ?? review.tracked.map((h) => Math.round(h * 3_600_000) / 1000)
  const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0)
  return (
    <table className="firm-table" style={{ '--cells': review.days.length + 1 } as CSSProperties}>
      <thead>
        <tr>
          <th />
          {review.days.map((d) => (
            <th key={d}>{shortDay(d)}</th>
          ))}
          <th>Total</th>
        </tr>
      </thead>
      <tbody>
        {review.rows.map((r) => (
          <tr key={r.taskId ?? r.projectId}>
            <th scope="row">
              {r.project.clientName} · {r.project.name}{r.taskName && ` · ${r.taskName}`}
              {r.descriptions.length > 0 && <small>{r.descriptions.join(' · ')}</small>}
            </th>
            {r.hours.map((h, i) => (
              <td key={i} data-day={shortDay(review.days[i]!)}>{cell(h)}</td>
            ))}
            <td data-day="Total">{cell(r.total)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          {review.claimed.map((h, i) => (
            <td key={i} data-day={shortDay(review.days[i]!)}>{cell(h)}</td>
          ))}
          <td data-day="Total">{cell(sum(review.claimed))}</td>
        </tr>
        <tr className="firm-recorded">
          <th scope="row">Recorded</th>
          {tracked.map((seconds, i) => (
            <td key={i} data-day={shortDay(review.days[i]!)}>{recorded(seconds)}</td>
          ))}
          <td data-day="Total">{recorded(sum(tracked))}</td>
        </tr>
      </tfoot>
    </table>
  )
}

/** Sending back and reopening each need a reason, which the person reads on their timesheet. */
function Reason({ asking, first, review, stale, onClose }: { asking: 'send-back' | 'reopen'; first: string; review: Pick<Review, 'id' | 'version'>; stale: boolean; onClose: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const toast = useToast()
  const back = asking === 'send-back'
  const [sheet] = useState({ id: review.id, version: review.version })
  const changed = !busy && (stale || sheet.id !== review.id || sheet.version !== review.version)
  const save = async () => {
    if (changed) return
    setBusy(true)
    const problem = await change(back ? { change: 'send-back', body: { sheet, comment: text } } : { change: 'reopen', body: { sheet, reason: text } })
    setBusy(false)
    if (problem) return setFailed(problem)
    onClose()
    toast({ text: back ? `Sent back to ${first}.` : 'Reopened.' })
  }
  return (
    <Dialog onClose={onClose} label={back ? 'Send back' : 'Reopen'}>
      <h2>{back ? `Send ${first}’s week back` : `Reopen ${first}’s week`}</h2>
      <form
        className="firm-reason"
        onSubmit={(e) => {
          e.preventDefault()
          if (text.trim() && !busy) void save()
        }}
      >
        <textarea className="field" rows={3} autoFocus aria-label={back ? 'What should change' : 'Why'} placeholder={back ? 'What should change?' : 'Why does it need reopening?'} value={text} onChange={(e) => setText(e.target.value)} />
        {(changed || failed) && <p role="alert">{changed ? 'This week changed. Cancel and check it again.' : failed}</p>}
        <div className="dialog-actions">
          <Button kind="primary" type="submit" loading={busy} disabled={changed || !text.trim()}>
            {back ? 'Send back' : 'Reopen'}
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  )
}
