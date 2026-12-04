// The week's timesheet: drafted from the record by project in quarter hours, with the stretches Daylens couldn't place
// on top, editable until it's sent. Copy and states follow the Enterprise prototype's screen 9.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { OrgProject, OrgView, OrgWeek, Stretch } from '../../../../shared/org.ts'
import { act } from '../../lib/api.ts'
import { addDays, clock, dateKey, dayMonth, duration, rangeTitle, shortDay, span } from '../../lib/format.ts'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Dialog, Popover, useToast } from '../../ui/overlays.tsx'
import { EmptyState } from '../../ui/status.tsx'
import { orgProblemText, projectName, workColors } from '../../ui/org.tsx'
import './timesheet.css'

const DAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const fmt = (h: number) => String(parseFloat(h.toFixed(2)))

function weekOfToday(): string {
  const d = new Date()
  return addDays(dateKey(d), -((d.getDay() + 6) % 7))
}

function deadlineText(org: OrgView): string | null {
  const dl = org.deadline
  if (!dl) return null
  const day = DAYS_FULL[dl.weekday % 7]
  const t = new Date(2000, 0, 1, Math.floor(dl.minutes / 60), dl.minutes % 60)
  return `${day} at ${clock(t.getTime())}`
}

export function Timesheet({ org }: { org: OrgView }) {
  const [start, setStart] = useState(weekOfToday)
  const [week, setWeek] = useState<OrgWeek | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const toast = useToast()

  const load = useCallback(async () => {
    const n = ++seq.current
    const r = await act({ a: 'org_week', start })
    if (n !== seq.current) return
    if (r.ok) {
      setWeek(r.result as OrgWeek)
      setError(null)
    } else setError(r.error)
  }, [start])
  useEffect(() => {
    setWeek(null)
    void load()
  }, [load])

  const colors = useMemo(
    () => (week ? workColors(week.lines.map((l) => ({ projectId: l.projectId, ms: Object.values(l.hours).reduce((a, b) => a + b, 0) })), org.projects) : new Map<string, string>()),
    [week, org.projects],
  )

  if (error)
    return (
      <>
        <Head org={org} start={start} setStart={setStart} week={null} onSend={() => undefined} busy={false} />
        <div className="scroll">
          <div className="notice problem" role="alert">
            <span className="grow">Couldn’t load this week’s timesheet. Daylens can’t reach {org.org?.shortName ?? 'your firm'} right now; your time is still recorded on this computer.</span>
            <button type="button" className="notice-action" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      </>
    )
  if (!week)
    return (
      <>
        <Head org={org} start={start} setStart={setStart} week={null} onSend={() => undefined} busy={false} />
        <div className="scroll" />
      </>
    )
  return <Week org={org} week={week} colors={colors} start={start} setStart={setStart} reload={load} toast={toast} />
}

function Head({ org, start, setStart, week, onSend, busy }: { org: OrgView; start: string; setStart: (s: string) => void; week: OrgWeek | null; onSend: () => void; busy: boolean }) {
  const status = week?.timesheet?.status ?? 'missing'
  const locked = status === 'submitted' || status === 'approved'
  const current = start >= weekOfToday()
  const sub = statusLine(org, week)
  return (
    <div className="header">
      <div className="ts-head">
        <h1 className="title">Timesheet</h1>
        <span className="ts-sub">
          Week of {rangeTitle(start, addDays(start, 6))}
          {sub ? ` · ${sub}` : ''}
        </span>
      </div>
      <span className="grow" />
      <div className="today-steps">
        <IconButton icon="chevron-left" label="Earlier week" onClick={() => setStart(addDays(start, -7))} />
        <IconButton icon="chevron-right" label="Later week" disabled={current} onClick={() => setStart(addDays(start, 7))} />
      </div>
      {week && (locked ? <StatusTag status={status} /> : week.timesheet && <Button kind="primary" size="small" loading={busy} onClick={onSend}>{status === 'rejected' ? 'Send again' : 'Send for review'}</Button>)}
    </div>
  )
}

function StatusTag({ status }: { status: 'submitted' | 'approved' }) {
  return (
    <span className={`status ${status}`} style={{ marginLeft: 8 }}>
      <span className="status-dot" />
      {status === 'submitted' ? 'Sent' : 'Approved'}
    </span>
  )
}

function statusLine(org: OrgView, week: OrgWeek | null): string | null {
  const ts = week?.timesheet
  if (!ts) return null
  const deadline = deadlineText(org)
  switch (ts.status) {
    case 'submitted': {
      const at = ts.submittedAt ? new Date(ts.submittedAt) : null
      const sent = at ? `Sent ${dateKey(at) === dateKey(new Date()) ? `at ${clock(at.getTime())}` : `${shortDay(dateKey(at))} at ${clock(at.getTime())}`}` : 'Sent'
      return `${sent} · waiting for review`
    }
    case 'approved':
      return 'Approved'
    case 'rejected':
      return 'Sent back'
    default:
      return deadline ? `Draft · due ${deadline}` : 'Draft'
  }
}

function Week({ org, week, colors, start, setStart, reload, toast }: { org: OrgView; week: OrgWeek; colors: ReadonlyMap<string, string>; start: string; setStart: (s: string) => void; reload: () => Promise<void>; toast: ReturnType<typeof useToast> }) {
  const [confirmSend, setConfirmSend] = useState(false)
  const [busy, setBusy] = useState(false)
  const ts = week.timesheet
  const status = ts?.status ?? 'missing'
  const locked = status === 'submitted' || status === 'approved'
  const canSend = ts !== null
  const byProject = useMemo(() => new Map(org.projects.map((p) => [p.id, p])), [org.projects])
  const totals = week.days.map((d) => week.lines.reduce((n, l) => n + (l.hours[d] ?? 0), 0))
  const needsTotals = week.days.map((d) => week.needs[d] ?? 0)
  const grand = totals.reduce((a, b) => a + b, 0)
  const needsGrand = needsTotals.reduce((a, b) => a + b, 0)
  const over = totals.some((t) => t > 24)

  const send = async (skipConfirm: boolean) => {
    if (!ts) return
    if (over) {
      toast({ text: 'A day can’t have more than 24 hours. Check the highlighted cell.', error: true })
      return
    }
    if (!skipConfirm && needsGrand > 0) {
      setConfirmSend(true)
      return
    }
    setBusy(true)
    try {
      const r = await act({ a: 'org_submit', start, version: ts.version })
      if (!r.ok) {
        if (r.error === 'conflict') {
          toast({ text: 'This timesheet changed since you opened it. Daylens loaded the latest.', error: true })
          await reload()
        } else toast({ text: sendError(r.error, org), error: true })
        return
      }
      setConfirmSend(false)
      await reload()
      toast({ text: 'Sent for review' })
    } finally {
      setBusy(false)
    }
  }

  const takeBack = async () => {
    if (!ts) return
    setBusy(true)
    try {
      const r = await act({ a: 'org_take_back', start, version: ts.version })
      if (!r.ok) {
        toast({ text: r.error === 'conflict' ? 'This timesheet changed since you opened it. Daylens loaded the latest.' : sendError(r.error, org), error: true })
        await reload()
        return
      }
      await reload()
      toast({ text: 'Taken back. Send it again when you’re ready.' })
    } finally {
      setBusy(false)
    }
  }

  const change = async (edit: { kind: 'cell'; projectId: string; date: string; hours: number } | { kind: 'description'; projectId: string; text: string } | { kind: 'add' | 'remove'; projectId: string }) => {
    const r = await act({ a: 'org_edit_week', start, edit })
    if (!r.ok) {
      toast({ text: orgProblemText(r.error as never, org.org?.name ?? null), error: true })
      return
    }
    await reload()
  }

  const pick = async (s: Stretch, projectId: string) => {
    const r = await act({ a: 'org_pick', from_ms: s.from_ms, to_ms: s.to_ms, project_id: projectId })
    if (!r.ok) {
      toast({ text: 'Couldn’t save your pick. The stretch still needs a project.', error: true })
      return
    }
    await reload()
  }

  const empty = week.lines.length === 0 && week.stretches.length === 0 && needsGrand === 0
  return (
    <>
      <Head org={org} start={start} setStart={setStart} week={week} onSend={() => void send(false)} busy={busy} />
      <div className="scroll">
        <div className="ts-page">
          {status === 'rejected' && ts?.reviewNote && (
            <div className="notice ts-note">
              <span className="grow">
                <b>Sent back.</b> “{ts.reviewNote}”
              </span>
            </div>
          )}
          {status === 'submitted' && (
            <div className="notice ts-note">
              <span className="grow">Your firm hasn’t reviewed it yet. You can take it back to change something until it does.</span>
              <button type="button" className="notice-action" onClick={() => void takeBack()}>
                Take it back
              </button>
            </div>
          )}
          {week.timesheet_error && (
            <div className="notice problem ts-note" role="alert">
              <span className="grow">Couldn’t reach {org.org?.shortName ?? 'your firm'} to check this week’s timesheet. The draft below is from what’s recorded here.</span>
              <button type="button" className="notice-action" onClick={() => void reload()}>
                Try again
              </button>
            </div>
          )}
          {!locked && week.stretches.length > 0 && <ConfirmQueue stretches={week.stretches} org={org} colors={colors} onPick={pick} />}
          {empty && !locked ? (
            <EmptyState>
              <span className="lede">Nothing to put on this week’s timesheet yet</span>
              <br />
              Daylens drafts it from your recorded work as the week goes. Add a project if you worked away from this computer.
            </EmptyState>
          ) : (
            <Grid org={org} week={week} colors={colors} byProject={byProject} totals={totals} needsTotals={needsTotals} grand={grand} needsGrand={needsGrand} locked={locked} onChange={change} />
          )}
          {over && <p className="ts-over">A day can’t have more than 24 hours. Check the highlighted cell.</p>}
          {!empty && <p className="ts-foot">Hours are in quarter hours, drafted from what Daylens recorded. Change anything; your firm sees what you send.</p>}
        </div>
      </div>
      {confirmSend && (
        <Dialog onClose={() => setConfirmSend(false)} label="Send without a project">
          <h2>{fmt(needsGrand)}h doesn’t have a project yet</h2>
          <p className="muted">If you send now, that time is left off your timesheet. Your firm still sees it as time without a project.</p>
          <div className="dialog-actions">
            <Button kind="secondary" loading={busy} onClick={() => void send(true)}>
              Send without it
            </Button>
            <Button kind="primary" onClick={() => setConfirmSend(false)} autoFocus>
              Pick projects
            </Button>
          </div>
        </Dialog>
      )}
      {canSend && null}
    </>
  )
}

function sendError(error: string, org: OrgView): string {
  if (error === 'invalid') return 'Your firm couldn’t use those hours. Check each day is quarter hours, over 0 and at most 24.'
  return orgProblemText(error as Parameters<typeof orgProblemText>[0], org.org?.name ?? null)
}

function ConfirmQueue({ stretches, org, colors, onPick }: { stretches: Stretch[]; org: OrgView; colors: ReadonlyMap<string, string>; onPick: (s: Stretch, projectId: string) => Promise<void> }) {
  const total = stretches.reduce((n, s) => n + s.ms, 0)
  return (
    <section className="left-off cq">
      <h2 className="left-off-title">
        {stretches.length === 1 ? 'One stretch needs a project' : `${stretches.length} stretches need a project`} <span className="cq-total">· {duration(total)}</span>
      </h2>
      <p className="cq-why">Daylens wasn’t sure enough to pick. Your choice also teaches it for next time.</p>
      {stretches.map((s) => (
        <StretchRow key={`${s.from_ms}-${s.to_ms}`} s={s} org={org} colors={colors} onPick={onPick} />
      ))}
    </section>
  )
}

function StretchRow({ s, org, colors, onPick }: { s: Stretch; org: OrgView; colors: ReadonlyMap<string, string>; onPick: (s: Stretch, projectId: string) => Promise<void> }) {
  const [menu, setMenu] = useState<'other' | 'internal' | null>(null)
  const byId = useMemo(() => new Map(org.projects.map((p) => [p.id, p])), [org.projects])
  const suggested = s.suggested.filter((id) => byId.has(id)).slice(0, 3)
  const internal = org.projects.filter((p) => !p.billable)
  const today = dateKey(new Date())
  const when = `${s.date === today ? '' : `${shortDay(s.date)}, `}${span(s.from_ms, s.to_ms)} · ${duration(s.ms)}`
  const chip = (p: OrgProject) => (
    <button type="button" className="ask-chip" key={p.id} onClick={() => void onPick(s, p.id)}>
      <span className="swatch" style={{ background: colors.get(p.client.id) ?? 'var(--work-other)' }} />
      <span>{projectName(p)}</span>
    </button>
  )
  return (
    <div className="cq-row">
      <div className="cq-text">
        <span className="cq-when">{when}</span>
        <span className="cq-what">{s.what}</span>
      </div>
      <div className="cq-picks">
        {suggested.map((id) => chip(byId.get(id)!))}
        <span className="cq-more">
          <button type="button" className="ask-chip" onClick={() => setMenu(menu === 'other' ? null : 'other')}>
            <span>Other…</span>
          </button>
          <Popover open={menu === 'other'} onClose={() => setMenu(null)} align="left">
            {org.projects.map((p) => (
              <button type="button" className="menu-item" key={p.id} onClick={() => void onPick(s, p.id)}>
                <span className="swatch" style={{ background: colors.get(p.client.id) ?? 'var(--work-other)' }} />
                {projectName(p)}
              </button>
            ))}
          </Popover>
        </span>
        {internal.length === 1 ? (
          <Button kind="quiet" size="small" onClick={() => void onPick(s, internal[0]!.id)}>
            Not client work
          </Button>
        ) : internal.length > 1 ? (
          <span className="cq-more">
            <Button kind="quiet" size="small" onClick={() => setMenu(menu === 'internal' ? null : 'internal')}>
              Not client work
            </Button>
            <Popover open={menu === 'internal'} onClose={() => setMenu(null)} align="left">
              {internal.map((p) => (
                <button type="button" className="menu-item" key={p.id} onClick={() => void onPick(s, p.id)}>
                  {p.name}
                </button>
              ))}
            </Popover>
          </span>
        ) : null}
      </div>
    </div>
  )
}

function Grid({ org, week, colors, byProject, totals, needsTotals, grand, needsGrand, locked, onChange }: { org: OrgView; week: OrgWeek; colors: ReadonlyMap<string, string>; byProject: Map<string, OrgProject>; totals: number[]; needsTotals: number[]; grand: number; needsGrand: number; locked: boolean; onChange: (edit: { kind: 'cell'; projectId: string; date: string; hours: number } | { kind: 'description'; projectId: string; text: string } | { kind: 'add' | 'remove'; projectId: string }) => Promise<void> }) {
  const [adding, setAdding] = useState(false)
  const addable = org.projects.filter((p) => !week.lines.some((l) => l.projectId === p.id))
  return (
    <table className="table ts-table">
      <thead>
        <tr>
          <th>Project</th>
          {week.days.map((d) => (
            <th className="r" key={d}>
              {shortDay(d)}
            </th>
          ))}
          <th className="r">Total</th>
          {!locked && <th className="ts-rm" />}
        </tr>
      </thead>
      <tbody>
        {week.lines.map((l) => {
          const p = byProject.get(l.projectId)
          const total = Object.values(l.hours).reduce((a, b) => a + b, 0)
          return (
            <tr key={l.projectId}>
              <td className="ts-proj">
                <div className="ts-name">
                  <span className="swatch" style={{ background: p ? colors.get(p.client.id) ?? 'var(--work-other)' : 'var(--work-other)' }} />
                  <b>{p ? projectName(p) : 'A project'}</b>
                  {p && !p.billable && <span className="ts-nonbill">non-billable</span>}
                </div>
                {locked ? (
                  l.description && <div className="muted ts-desc">{l.description}</div>
                ) : (
                  <input
                    className="ts-desc-in"
                    key={`d${l.projectId}${l.description}`}
                    defaultValue={l.description}
                    placeholder="What the time was for"
                    aria-label="Description"
                    onBlur={(e) => {
                      if (e.target.value !== l.description) void onChange({ kind: 'description', projectId: l.projectId, text: e.target.value })
                    }}
                  />
                )}
              </td>
              {week.days.map((d, i) => (
                <td className="r" key={d}>
                  {locked ? (
                    l.hours[d] ? fmt(l.hours[d]!) : <span className="faint">—</span>
                  ) : (
                    <Cell key={`${l.projectId}|${d}|${l.hours[d] ?? 0}`} value={l.hours[d] ?? 0} bad={totals[i]! > 24} label={`${p ? projectName(p) : 'project'} ${dayMonth(d)}`} onCommit={(hours) => void onChange({ kind: 'cell', projectId: l.projectId, date: d, hours })} />
                  )}
                </td>
              ))}
              <td className="r">
                <b className="ts-line-total">{fmt(total)}</b>
              </td>
              {!locked && (
                <td>
                  <IconButton icon="x" label={`Remove ${p ? p.name : 'project'}`} onClick={() => void onChange({ kind: 'remove', projectId: l.projectId })} />
                </td>
              )}
            </tr>
          )
        })}
        {needsGrand > 0 && !locked && (
          <tr className="ts-pending">
            <td className="ts-proj">
              <span className="tag unattributed">Needs a project</span>
            </td>
            {week.days.map((d) => (
              <td className="r" key={d}>
                {week.needs[d] ? fmt(week.needs[d]!) : ''}
              </td>
            ))}
            <td className="r">{fmt(needsGrand)}</td>
            <td />
          </tr>
        )}
      </tbody>
      <tfoot>
        <tr>
          <td className="ts-foot-add">
            {!locked && addable.length > 0 && (
              <span className="cq-more">
                <Button kind="quiet" size="small" onClick={() => setAdding((a) => !a)}>
                  + Add a project
                </Button>
                <Popover open={adding} onClose={() => setAdding(false)} align="left">
                  {addable.map((p) => (
                    <button
                      type="button"
                      className="menu-item"
                      key={p.id}
                      onClick={() => {
                        setAdding(false)
                        void onChange({ kind: 'add', projectId: p.id })
                      }}
                    >
                      <span className="swatch" style={{ background: colors.get(p.client.id) ?? 'var(--work-other)' }} />
                      {projectName(p)}
                    </button>
                  ))}
                </Popover>
              </span>
            )}
          </td>
          {totals.map((t, i) => (
            <td className={`r ts-day-total${t > 24 ? ' bad' : ''}`} key={i}>
              {fmt(t)}
            </td>
          ))}
          <td className="r ts-grand">{fmt(grand)}</td>
          {!locked && <td />}
        </tr>
      </tfoot>
    </table>
  )
}

function Cell({ value, bad, label, onCommit }: { value: number; bad: boolean; label: string; onCommit: (hours: number) => void }) {
  const [text, setText] = useState(value ? fmt(value) : '')
  const commit = () => {
    const n = parseFloat(text.replace(',', '.'))
    const hours = Number.isFinite(n) && n > 0 ? Math.round(n * 4) / 4 : 0
    setText(hours ? fmt(hours) : '')
    if (hours !== value) onCommit(hours)
  }
  return <input className={`ts-cell${bad ? ' bad' : ''}`} inputMode="decimal" aria-label={label} value={text} placeholder="–" onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
}
