// Settings' organisation tab: joining a firm, what the firm sees and never sees, a read-only preview of the admin's
// view of today, and sending on demand. Copy follows the Enterprise prototype's screens 8 and 10.
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { OrgProblem, OrgView, PreviewBlock } from '../../../../shared/org.ts'
import type { ShellState } from '../../../../shared/types.ts'
import { act } from '../../lib/api.ts'
import { addDays, clock, dateKey, duration, longDay, shortDay, span } from '../../lib/format.ts'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Dialog, useToast } from '../../ui/overlays.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { ProjectTag, orgProblemText, workColors } from '../../ui/org.tsx'
import { Row, Section } from './Row.tsx'
import './org.css'

function initials(name: string): string {
  return name
    .split(/[^\p{L}]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
}

function sentAgo(ms: number): string {
  const diff = Date.now() - ms
  if (diff < 60_000) return 'Just now'
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} minutes ago`
  const today = dateKey(new Date())
  const day = dateKey(new Date(ms))
  return day === today ? clock(ms) : `${shortDay(day)}, ${clock(ms)}`
}

export function OrgTab({ shell, onOpenTimesheet }: { shell: ShellState | null; onOpenTimesheet: () => void }) {
  const org = shell?.org ?? null
  if (!org) return null
  if (org.state !== 'connected') return <Connect org={org} />
  return <Connected org={org} onOpenTimesheet={onOpenTimesheet} />
}

function Connect({ org }: { org: OrgView }) {
  const connect = () => void act({ a: 'org_connect' })
  const problem = org.problem
  const errText = problem && problem !== 'cancelled' ? orgProblemText(problem, null) : null
  return (
    <Section title="Organisation">
      <div className="settings-card org-join">
        {org.state === 'connecting' ? (
          <>
            <p className="org-lede">Finish signing in in your browser</p>
            <p className="org-copy">Your browser has your firm’s sign-in page open. Sign in there, then come back.</p>
            <p className="org-wait">
              <Icon name="spinner" className="spin" /> Waiting for your browser…
            </p>
            <div className="org-actions">
              <Button kind="quiet" onClick={() => void act({ a: 'org_cancel_connect' })}>
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            {errText && (
              <div className="notice problem org-problem" role="alert">
                <span className="grow">{errText}</span>
              </div>
            )}
            <p className="org-lede">Sign in with your work account</p>
            <p className="org-copy">Use the Microsoft account you use for work email. Daylens opens your browser to sign in, then brings you back here.</p>
            <div className="org-actions">
              <Button kind="primary" size="large" onClick={connect}>
                Continue with Microsoft
              </Button>
            </div>
          </>
        )}
      </div>
    </Section>
  )
}

function Connected({ org, onOpenTimesheet }: { org: OrgView; onOpenTimesheet: () => void }) {
  const toast = useToast()
  const [sending, setSending] = useState(false)
  const [signOut, setSignOut] = useState(false)
  const name = org.org?.name ?? 'your firm'
  const short = org.org?.shortName ?? name
  const minimised = org.sharing?.titles === 'minimised'
  const send = async () => {
    setSending(true)
    try {
      const r = await act({ a: 'org_send_now' })
      if (r.ok) toast({ text: `Sent. ${short} is up to date.` })
      else toast({ text: orgProblemText(r.error as OrgProblem, name), error: true })
    } finally {
      setSending(false)
    }
  }
  const seen: [string, string][] = [
    ['When you worked, and when you were idle, away or locked', 'Each stretch of work with its start and end. Idle time is shown as time with nothing in front, never what you did instead'],
    ...(minimised ? [] : [['The app and the document or page title in each stretch', 'For example a spreadsheet’s name in Excel'] as [string, string]]),
    ['The client and project each stretch is matched to', 'And how Daylens matched it. Your own picks and corrections replace Daylens’s guess'],
    ['Short summaries of your days', 'Written by Daylens from the stretches above'],
    ['Your timesheets', 'Only after you send them'],
  ]
  const never: [string, string][] = [
    ['What you type', 'Daylens never records keystrokes'],
    ['What’s on your screen', 'No screenshots or recordings'],
    ['Your browsing history', 'Only the page in front while you worked'],
    ['Private windows and apps you keep out', 'Never recorded at all'],
    ...(minimised ? [['Document and page titles', `Only the app and the site go to ${short}`] as [string, string]] : []),
  ]
  return (
    <>
      {org.failing_since_ms !== null && (
        <div className="notice problem org-problem" role="alert">
          <span className="grow">
            Couldn’t send your time to {short} since {sentAgo(org.failing_since_ms).toLowerCase()}. It’s saved on this computer and sends when Daylens can reach {short}.
          </span>
          <button type="button" className="notice-action" onClick={() => void send()}>
            Try again
          </button>
        </div>
      )}
      <Section title="Organisation">
        <div className="settings-row">
          <span className="avatar lg">{initials(short)}</span>
          <div className="settings-row-text">
            <span className="settings-row-label">{name}</span>
            <span className="settings-row-detail">Signed in as {org.member?.email}</span>
          </div>
        </div>
        <Row label="Who can see your time" detail={`The admins at ${name}`} />
        <Row label="Last sent" detail={org.last_sent_ms ? `${sentAgo(org.last_sent_ms)} · Daylens sends every few minutes` : 'Not sent yet'}>
          <Button onClick={() => void send()} loading={sending}>
            <Icon name="sync" /> Send now
          </Button>
        </Row>
      </Section>
      <div className="org-list-title">What your admins see</div>
      <div className="settings-card">
        {seen.map(([label, detail]) => (
          <SeenRow key={label} icon="check" ok label={label} detail={detail} />
        ))}
      </div>
      <div className="org-list-title">Never sent</div>
      <div className="settings-card">
        {never.map(([label, detail]) => (
          <SeenRow key={label} icon="x" ok={false} label={label} detail={detail} />
        ))}
      </div>
      <Preview org={org} onOpenTimesheet={onOpenTimesheet} />
      <div className="org-signout">
        <Button kind="quiet" onClick={() => setSignOut(true)}>
          Sign out of {short}
        </Button>
      </div>
      {signOut && <SignOutDialog org={org} onClose={() => setSignOut(false)} />}
    </>
  )
}

function SeenRow({ icon, ok, label, detail }: { icon: 'check' | 'x'; ok: boolean; label: string; detail: string }) {
  return (
    <div className="settings-row org-seen">
      <span className={ok ? 'org-ok' : 'org-never'}>
        <Icon name={icon} />
      </span>
      <div className="settings-row-text">
        <span className="org-seen-label">{label}</span>
        <span className="settings-row-detail">{detail}</span>
      </div>
    </div>
  )
}

function SignOutDialog({ org, onClose }: { org: OrgView; onClose: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const name = org.org?.name ?? 'your firm'
  const signOut = async () => {
    setBusy(true)
    const r = await act({ a: 'org_sign_out' })
    setBusy(false)
    if (!r.ok) return toast({ text: orgProblemText(r.error as OrgProblem, name), error: true })
    onClose()
    toast({ text: `Signed out of ${name}. Nothing more is sent.` })
  }
  return (
    <Dialog onClose={onClose} label={`Sign out of ${name}`}>
      <p>
        Sign out of {name}? {name} keeps what it was sent; nothing more is sent. Daylens keeps recording on this computer, for you.
      </p>
      <div className="dialog-actions">
        <Button kind="danger" loading={busy} onClick={() => void signOut()}>
          Sign out
        </Button>
        <Button onClick={onClose} autoFocus>
          Cancel
        </Button>
      </div>
    </Dialog>
  )
}

function Preview({ org, onOpenTimesheet }: { org: OrgView; onOpenTimesheet: () => void }) {
  const [date, setDate] = useState(() => dateKey(new Date()))
  const [blocks, setBlocks] = useState<PreviewBlock[] | null>(null)
  const today = dateKey(new Date())
  const load = useCallback(async () => {
    const r = await act({ a: 'org_preview', date })
    setBlocks(r.ok ? (r.result as PreviewBlock[]) : [])
  }, [date])
  useEffect(() => {
    setBlocks(null)
    void load()
  }, [load])
  const colors = useMemo(() => workColors((blocks ?? []).map((b) => ({ projectId: b.project_id, ms: b.end_ms - b.start_ms })), org.projects), [blocks, org.projects])
  const byId = useMemo(() => new Map(org.projects.map((p) => [p.id, p])), [org.projects])
  const unpicked = (blocks ?? []).some((b) => b.project_id === null)
  const short = org.org?.shortName ?? org.org?.name ?? 'your firm'
  return (
    <>
      <div className="org-preview-head">
        <div className="org-list-title">Your {date === today ? 'today' : longDay(date)}, as {short} sees it</div>
        <span className="grow" />
        <IconButton icon="chevron-left" label="Earlier day" onClick={() => setDate(addDays(date, -1))} />
        <IconButton icon="chevron-right" label="Later day" disabled={date >= today} onClick={() => setDate(addDays(date, 1))} />
      </div>
      <div className="preview">
        <div className="preview-bar">
          <Icon name="globe" size={12} />
          <span>
            {short} dashboard · People › {org.member?.name} · {longDay(date)}
          </span>
        </div>
        <div className="preview-body">
          {blocks === null ? null : blocks.length === 0 ? (
            <p className="muted">Nothing to show {date === today ? 'yet today' : 'on this day'}.</p>
          ) : (
            blocks.map((b) => (
              <div className="pv-row" key={b.start_ms}>
                <span className="pv-time">{span(b.start_ms, b.end_ms)}</span>
                <span className="pv-title">
                  {b.label}
                  <span className="pv-apps">{[b.app, b.title].filter(Boolean).join(' · ') || duration(b.end_ms - b.start_ms)}</span>
                </span>
                <ProjectTag project={b.project_id ? (byId.get(b.project_id) ?? null) : null} colors={colors} />
              </div>
            ))
          )}
        </div>
      </div>
      {unpicked && (
        <p className="org-preview-foot">
          Some time still needs a project.{' '}
          <button type="button" className="link" onClick={onOpenTimesheet}>
            Pick one on your timesheet
          </button>
        </p>
      )}
    </>
  )
}
