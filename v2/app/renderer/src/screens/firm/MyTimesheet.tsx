// The person's own week: what Daylens recorded as entries they can change, then send for approval.
import { useEffect, useState } from 'react'
import { weekTasks, withoutProject } from '../../../../shared/weekTasks.ts'
import type { FirmDay, MyWeek, WeekLine } from '../../../../shared/firm.ts'
import { act, useQuery, useShell } from '../../lib/api.ts'
import { change, useFirm } from '../../lib/firm.ts'
import { addDays, firmWeek, plainDay, rangeTitle } from '../../lib/format.ts'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { EmptyState } from '../../ui/status.tsx'
import { Dialog, Popover, useToast } from '../../ui/overlays.tsx'
import { NotYet, time, WeekControls, weekQuery } from './parts.tsx'
import { weekSummary } from './summary.ts'
import { edit, save, useDraft } from './week.ts'
import './firm.css'

const QUARTER = 15 * 60_000
const hours = (lines: WeekLine[]) => lines.reduce((n, l) => n + l.hours, 0) * 3600

export function MyTimesheet({ week, onWeek }: { week: string | null; onWeek: (week: string | null) => void }) {
  const { data, error, refetch } = useFirm('my-week', weekQuery(week))
  const current = firmWeek(data?.timeZone)
  const monday = week ?? current
  // What this computer has just sent is in the week the firm answers with.
  const synced = useShell()?.workAccount?.sync?.lastSyncMs
  useEffect(() => {
    if (synced) refetch()
  }, [synced, refetch])
  useEffect(() => {
    if (error !== 'network') return
    window.addEventListener('online', refetch)
    return () => window.removeEventListener('online', refetch)
  }, [error, refetch])
  return (
    <>
      <WeekControls current={current} read="my-week" week={week} onWeek={onWeek} />
      {data ? <Week key={data.weekStart} week={data} check={error ? refetch : undefined} /> : <WeekHeader monday={monday} />}
      {!data && (error === 'network'
        ? <OfflineWeek key={monday} weekStart={monday} retry={refetch} />
        : <NotYet error={error} what="your timesheet" refetch={refetch} />)}
    </>
  )
}

// The firm hasn’t confirmed access yet. Acknowledge the local copy without displaying its contents.
function OfflineWeek({ weekStart, retry }: { weekStart: string; retry: () => void }) {
  const [message, setMessage] = useState('Couldn’t load your timesheet.')
  useEffect(() => {
    let active = true
    void act({ a: 'firm_draft', weekStart }).catch(() => null).then((reply) => {
      if (!active) return
      if (!reply?.ok) setMessage('Couldn’t load your timesheet or check for a draft on this computer.')
      else if (reply.result) setMessage('Your draft is on this computer. Reconnect to check this week with your firm.')
    })
    return () => { active = false }
  }, [weekStart])
  return <EmptyState action={<Button onClick={retry}>Try again</Button>}><span role="status">{message}</span></EmptyState>
}

function RequestChange({ week, project, onClose }: { week: MyWeek; project: boolean; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [version] = useState(week.version)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const changed = version !== week.version
  const send = async () => {
    if (busy || changed || !reason.trim()) return
    setBusy(true)
    setError(null)
    const failed = await change(project
      ? { change: 'request-project', body: { weekStart: week.weekStart, reason: reason.trim() } }
      : { change: 'request-change', body: { weekStart: week.weekStart, version, reason: reason.trim() } })
    setBusy(false)
    if (failed) return setError(failed)
    onClose()
  }
  const title = project ? 'Request a project' : 'Request a change'
  return (
    <Dialog label={title} onClose={() => { if (!busy) onClose() }}>
      <h2>{title}</h2>
      <form className="firm-reason" onSubmit={(event) => { event.preventDefault(); void send() }}>
        {!project && <p>Ask your reviewer to send back {rangeTitle(week.weekStart, addDays(week.weekStart, 6))} so you can edit your hours.</p>}
        <textarea className="field" autoFocus rows={4} aria-label={project ? 'What did you work on?' : 'What needs to change'} placeholder={project ? 'What did you work on?' : 'What do you need to correct?'} value={reason} disabled={busy} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
        {(changed || error) && <p role="alert">{changed ? 'This week changed. Cancel and check it again.' : error}</p>}
        <div className="dialog-actions">
          <Button kind="primary" type="submit" loading={busy} disabled={changed || !reason.trim()}>Send request</Button>
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  )
}

function WeekHeader({ monday, seconds }: { monday: string; seconds?: number }) {
  return (
    <div className="header" data-page="sheet">
      <h1 className="title grow">{rangeTitle(monday, addDays(monday, 6))}</h1>
      {seconds !== undefined && <p className="apps-total">{time(seconds)}</p>}
    </div>
  )
}

function state(week: MyWeek): string {
  if (week.changeRequest) return 'Your week stays locked until your reviewer sends it back.'
  if (week.status === 'submitted') return 'Waiting for approval'
  if (week.status === 'approved') return 'Approved'
  if (week.reviewNote) return 'Draft'
  if (week.status === 'rejected') return 'Sent back'
  return 'Not sent yet'
}

function Week({ week, check }: { week: MyWeek; check?: () => void }) {
  const toast = useToast()
  const { data: here } = useQuery({ q: 'firm_days', start: week.weekStart }, { live: week.weekStart === firmWeek(week.timeZone) })
  const { draft, busy, ready, storageError, writing } = useDraft(week)
  const [requesting, setRequesting] = useState<'project' | 'change' | null>(null)
  const locked = week.status === 'submitted' || week.status === 'approved'
  const [everyDay, setEveryDay] = useState(false)
  const [checked, setChecked] = useState(false)
  const editable = ready && (week.status === 'draft' || week.status === 'rejected')
  const conflict = editable && draft && draft.version !== week.version
  const lines = editable && draft ? draft.lines : week.lines
  const summary = weekSummary(week, week.weekStart === firmWeek(week.timeZone), lines)
  const workingDay = (date: string) => week.workingDays.includes(new Date(`${date}T00:00:00Z`).getUTCDay() || 7)
  const blank = editable && !lines.length && !week.lines.length
  const request = editable ? week.projectRequest : undefined
  const available = blank ? new Set(week.projects.flatMap((p) => p.dates)) : null
  // If assignments only cover days outside the working week, show those days first.
  const regular = !available || [...available].some(workingDay)
  const days = week.tracked.filter((d) => everyDay || (regular ? workingDay(d.date) : available.has(d.date))
    || d.seconds > 0 || lines.some((l) => l.date === d.date)
    || here?.some((h) => h.date === d.date && (h.here_ms >= QUARTER || h.waits_ms >= 60_000)))

  const needsTask = (l: WeekLine) => {
    const tasks = weekTasks(week.projects.find((p) => p.id === l.projectId), [], l)
    return tasks.unavailable || (tasks.required && !l.taskId)
  }
  const wrong = (l: WeekLine) => needsTask(l) || !l.projectId || !(l.hours > 0 && l.hours <= 24 && Number.isInteger(l.hours * 4)) || !week.projects.some((p) => p.id === l.projectId && p.dates.includes(l.date))
  const send = async (submit: boolean) => {
    if (lines.some(wrong)) {
      setChecked(true)
      return toast({ text: lines.some(needsTask) ? 'Choose a task for each highlighted entry.' : 'Every entry needs a project and its time, in quarter hours.', error: true })
    }
    const failed = await save(week, submit)
    if (failed) return toast({ text: failed, error: true })
    setChecked(false)
    toast({ text: submit ? 'Sent for approval.' : 'Saved.' })
  }

  return (
    <>
      <WeekHeader monday={week.weekStart} seconds={hours(lines)} />
      <div className="scroll">
        <div className="firm-sheet">
          {summary && <p className="firm-summary">{summary}</p>}
          <p className="firm-state" role="status">
            {busy === 'send' ? 'Sending…' : check ? (
              <>Couldn’t confirm this week’s status. <Button kind="quiet" onClick={check}>Check status</Button></>
            ) : request?.status === 'pending' ? `Project request with ${request.with}`
              : request?.status === 'declined' ? 'Project request declined'
              : request?.status === 'assigned' ? 'Project assigned'
              : request === null && available?.size === 0 ? 'No projects this week'
              : available?.size === 0 ? 'No projects are assigned to you this week. Ask your admin to assign one.'
              : blank && !week.version && !week.tracked.some((day) => day.seconds) ? 'Daylens adds matching client work here. You can also enter hours yourself.'
              : state(week)}
            {request !== undefined && request?.status !== 'pending' && <Button kind="quiet" disabled={!!busy || !!check} onClick={() => setRequesting('project')}>Request a project</Button>}
            {locked && !week.changeRequest && <Button kind="quiet" onClick={() => setRequesting('change')}>Request a change</Button>}
          </p>
          {locked && week.changeRequest && (
            <div className="firm-note" role="status">
              <b>Change requested</b>
              <p>{week.changeRequest}</p>
            </div>
          )}
          {requesting && !week.changeRequest && <RequestChange week={week} project={requesting === 'project'} onClose={() => setRequesting(null)} />}
          {storageError && <p role="alert">Couldn’t update the draft on this computer. Save your changes before quitting.</p>}
          {week.reviewNote && (
            <div className="firm-note">
              <b>{week.status === 'rejected' ? 'Sent back' : 'Reopened'}</b>
              <p>{week.reviewNote}</p>
            </div>
          )}
          {days.map((d) => (
            <Day key={d.date} waiting={editable && !busy ? waitingFor(week, d, lines) : []} onChoose={(clientId, projectId) => edit(week, choose(week, lines, clientId, projectId))} week={week} date={d.date} recorded={d.seconds} unassigned={d.unassignedSeconds} recordedFor={d.projects ?? []} here={here?.find((h) => h.date === d.date)} lines={lines} editable={editable && !busy} wrong={checked ? wrong : () => false} onLines={(next) => edit(week, next.length || week.lines.length ? next : null)} />
          ))}
          {editable && regular && days.length < 7 && (
            <Button kind="quiet" className="firm-more" onClick={() => setEveryDay(true)}>
              Show every day
            </Button>
          )}
        </div>
      </div>
      {editable && (draft || lines.length > 0) && (
        <div className="firm-foot">
          <span className="grow" role="status">
            {conflict && <Button kind="quiet" onClick={() => {
              edit(week, draft.lines, true)
            }}>Use my edits for the updated week</Button>}
            {draft && !busy && (check && !storageError && !writing ? 'Changes kept on this computer' : 'Not saved yet')}
          </span>
          {draft && (
            <>
              <Button kind="quiet" disabled={!!busy} onClick={() => edit(week, null)}>
                Discard
              </Button>
              <Button loading={busy === 'save'} disabled={!!busy || !!check || !!conflict} onClick={() => void send(false)}>
                Save
              </Button>
            </>
          )}
          {lines.length > 0 && (
            <Button kind="primary" loading={busy === 'send'} disabled={!!busy || !!check || !!conflict} onClick={() => void send(true)}>
              {week.status === 'rejected' ? 'Send again' : 'Send for approval'}
            </Button>
          )}
        </div>
      )}
    </>
  )
}

type Waiting = { id: string; name: string; seconds: number; projects: MyWeek['projects'] }

/** Time recorded for a client that day, with only its project left to choose. */
function waitingFor(week: MyWeek, day: MyWeek['tracked'][number], lines: WeekLine[]): Waiting[] {
  const own = lines.filter((l) => l.date === day.date).map((l) => week.projects.find((p) => p.id === l.projectId)?.clientId)
  return (day.clients ?? []).flatMap((c) => {
    const projects = week.projects.filter((p) => p.clientId === c.id && p.dates.includes(day.date))
    return c.seconds >= QUARTER / 2000 && projects.length && !own.includes(c.id) ? [{ ...c, projects }] : []
  })
}

/** One choice covers every day that week the client is still waiting on. */
function choose(week: MyWeek, lines: WeekLine[], clientId: string, projectId: string): WeekLine[] {
  const project = week.projects.find((p) => p.id === projectId)!
  return [...lines, ...week.tracked.flatMap((day) => waitingFor(week, day, lines)
    .filter((w) => w.id === clientId && project.dates.includes(day.date))
    .map((w) => ({ date: day.date, projectId, taskId: weekTasks(project, lines.filter((l) => l.date === day.date)).auto, hours: Math.max(1, Math.round((w.seconds * 1000) / QUARTER)) / 4, description: project.name })))]
}

function Day({ waiting, onChoose, week, date, recorded, unassigned, recordedFor, here, lines, editable, wrong, onLines }: { waiting: Waiting[]; onChoose: (clientId: string, projectId: string) => void; week: MyWeek; date: string; recorded: number; unassigned: number; recordedFor: { projectId: string; seconds: number }[]; here: FirmDay | undefined; lines: WeekLine[]; editable: boolean; wrong: (l: WeekLine) => boolean; onLines: (lines: WeekLine[]) => void }) {
  const own = lines.filter((l) => l.date === date)
  const free = week.projects.filter((p) => p.dates.includes(date) && weekTasks(p, own).canAdd)
  const pick = (projectId: string) => ({ projectId, taskId: weekTasks(free.find((p) => p.id === projectId), own).auto })
  const day = plainDay(date)
  const asked = waiting.reduce((n, w) => n + w.seconds, 0)
  const left = withoutProject(recorded, unassigned, hours(own.filter((l) => l.projectId)) + asked)
  const add = () => onLines([...lines, { date, projectId: '', hours: 0, description: '' }])
  // Entries are quarter hours, so a few minutes on one project can be in none of them.
  const missing = recordedFor.flatMap(({ projectId, seconds }) => {
    const project = week.projects.find((p) => p.id === projectId)
    return project && seconds >= 60 && !own.some((l) => l.projectId === projectId) ? [`${time(seconds)} for ${project.clientName} · ${project.name}`] : []
  })
  return (
    <section className="firm-day" aria-label={day}>
      <div className="firm-day-head">
        <h2>{day}</h2>
        <span className="grow">{left > 0 && editable
          ? `${recorded > left + asked ? `${time(recorded)} recorded · ` : ''}${time(left)} without a project`
          : recorded > 0 && Math.abs(hours(own) - recorded) >= 450 && `${time(recorded)} recorded`}</span>
        {own.length > 0 && <b>{time(hours(own))}</b>}
        {editable && free.length > 0 && !own.some((l) => !l.projectId) && (
          !lines.length ? <Button kind="quiet" aria-label={`Add entry on ${day}`} onClick={add}><Icon name="plus" />Add entry</Button>
            : <IconButton icon="plus" label={`Add an entry on ${day}`} onClick={add} />
        )}
      </div>
      {own.map((line, i) => {
        const update = (patch: Partial<WeekLine>) => onLines(lines.map((l) => (l === line ? { ...line, ...patch } : l)))
        const project = week.projects.find((p) => p.id === line.projectId)
        const tasks = weekTasks(project, own, line)
        if (!editable)
          return (
            <div className="firm-entry" key={i}>
              <span className="grow">
                <b>{project ? `${project.clientName} · ${project.name}` : 'A project you no longer have'}{tasks.selected && ` · ${tasks.selected.name}`}</b>
                {line.description && <p>{line.description}</p>}
              </span>
              {time(line.hours * 3600)}
            </div>
          )
        return (
          <div className="firm-line" key={i} data-wrong={wrong(line) || undefined}>
            <ProjectPicker projects={free} project={project} label={`Project for entry ${i + 1} on ${day}`} open={!line.projectId} onPick={(projectId) => update(pick(projectId))} />
            {(tasks.required || tasks.unavailable) && (
              <div className="firm-task">
                <select className="field" title={tasks.selected?.name} aria-label={`Task for entry ${i + 1} on ${day}`} value={line.taskId ?? ''} aria-invalid={tasks.unavailable}
                  onChange={(e) => update({ taskId: e.target.value || undefined })}>
                  <option value="" disabled={tasks.required}>{tasks.required ? 'Choose a task' : 'No task'}</option>
                  {tasks.unavailable && <option disabled value={line.taskId}>{tasks.selected?.name ?? 'Task'} (unavailable)</option>}
                  {tasks.choices.map((task) => <option key={task.id} value={task.id}>{task.name}</option>)}
                </select>
                <Icon name="chevron-down" size={12} />
              </div>
            )}
            <input className="field" value={line.description} maxLength={2000} placeholder="What you did" aria-label={`What you did, entry ${i + 1} on ${day}`} onChange={(e) => update({ description: e.target.value })} />
            <input className="field firm-hours" type="number" min="0.25" max="24" step="0.25" value={line.hours || ''} placeholder="Hours" aria-label={`Hours for entry ${i + 1} on ${day}`} onChange={(e) => update({ hours: Number(e.target.value) })} />
            <IconButton icon="x" label={`Remove entry ${i + 1} on ${day}`} onClick={() => onLines(lines.filter((l) => l !== line))} />
          </div>
        )
      })}
      {waiting.map((w) => (
        <div className="firm-line" key={w.id}>
          <ProjectPicker projects={w.projects} project={undefined} prompt={`${w.name} · Choose a project`} label={`Project for ${w.name} on ${day}`} open={false} onPick={(projectId) => onChoose(w.id, projectId)} />
          <span />
          <span className="firm-hours">{time(w.seconds)}</span>
        </div>
      ))}
      {editable && missing.length > 0 && (
        <div className="firm-here">
          <Icon name="today" size={14} />
          <span className="grow">Not entered: {missing.join(', ')}</span>
        </div>
      )}
      {editable && here && <Here here={here} beyond={hours(own) - (recorded - unassigned)} projects={free} choosing={own.some((l) => !l.projectId)} onAdd={(projectId, hours) => onLines([...lines, { date, ...pick(projectId), hours, description: '' }])} />}
    </section>
  )
}

/** The day's time the firm doesn't have: matched to no client, so it stays unless they add it, or today's web work.
 * `beyond`: the seconds they entered past what the firm has recorded on their projects, which came out of what stayed. */
function Here({ here, beyond, projects, choosing, onAdd }: { here: FirmDay; beyond: number; projects: MyWeek['projects']; choosing: boolean; onAdd: (projectId: string, hours: number) => void }) {
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const firm = useShell()?.workAccount?.member?.orgName
  const left = here.here_ms - Math.max(0, beyond * 1000)
  const firms = projects.filter((p) => !p.billable)
  const add = (projectId: string) => onAdd(projectId, Math.min(24, Math.round(left / QUARTER) / 4))
  const send = async () => {
    setBusy(true)
    const r = await act({ a: 'firm_release', date: here.date }).catch(() => null)
    setBusy(false)
    if (!r?.ok) toast({ text: 'Couldn’t send it. Try again.', error: true })
  }
  if (!firm) return null
  return (
    <>
      {left >= QUARTER && (
        <div className="firm-here">
          <Icon name="lock" size={14} />
          <span className="grow">{time(left / 1000)} without a client, kept on this computer</span>
          {firms.length === 1 && <Button kind="quiet" onClick={() => add(firms[0]!.id)}><span className="firm-clip">Add as {firms[0]!.name}</span></Button>}
          {projects.length > 0 && !choosing && <Button kind="quiet" onClick={() => add('')}>Add to timesheet</Button>}
        </div>
      )}
      {here.waits_ms >= 60_000 && (
        <div className="firm-here">
          <Icon name="globe" size={14} />
          <span className="grow">{time(here.waits_ms / 1000)} of web work goes to {firm} tomorrow</span>
          <Button kind="quiet" loading={busy} onClick={() => void send()}>Send now</Button>
        </div>
      )}
    </>
  )
}

/** The projects someone can still add that day, under their clients. */
function ProjectPicker({ projects, project, prompt = 'Choose a project', label, open: first, onPick }: { projects: MyWeek['projects']; project: MyWeek['projects'][number] | undefined; prompt?: string; label: string; open: boolean; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(first)
  const clients = [...Map.groupBy(projects, (p) => p.clientName)]
  return (
    <div className="firm-picker">
      <button type="button" className="field" title={project && `${project.clientName} · ${project.name}`} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="grow">{project ? `${project.clientName} · ${project.name}` : prompt}</span>
        <Icon name="chevron-down" size={12} />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} align="left" className="firm-menu">
        <div role="menu" aria-label="Projects">
          {clients.map(([client, own]) => (
            <div key={client} role="group" aria-label={client}>
              <p>{client}</p>
              {own.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    setOpen(false)
                    if (project?.id !== p.id) onPick(p.id)
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>
          ))}
          {!clients.length && <p>No other project that day.</p>}
        </div>
      </Popover>
    </div>
  )
}
