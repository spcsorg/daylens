import { useEffect, useState } from 'react'
import type { AiStatus } from '../../../../shared/ai.ts'
import type { WorkAction } from '../../../../shared/onboarding.ts'
import type { ShellState } from '../../../../shared/types.ts'
import { act, bridge, useQuery } from '../../lib/api.ts'
import { dateKey, factsTitle, hourLabel, longDay } from '../../lib/format.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { AppIcon } from '../../ui/records.tsx'
import { errorText, noWindowsText, seesNoWindows } from '../../ui/status.tsx'
import { KeyForm, useOpenPrivacy } from '../settings/AiTab.tsx'
import { Welcome, type WelcomeAuth } from './Welcome.tsx'
import './onboarding.css'

function StatusIcon({ state }: { state: 'waiting' | 'allowed' | 'off' }) {
  if (state === 'allowed')
    return (
      <svg className="status-icon" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="9" fill="var(--ok)" />
        <path d="M6 10.2l2.6 2.6L14 7.4" stroke="#fff" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  if (state === 'off')
    return (
      <svg className="status-icon" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8.25" stroke="var(--text-2)" strokeWidth="1.5" fill="none" />
        <path d="M6.5 10h7" stroke="var(--text-2)" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  return (
    <svg className="status-icon" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8.25" stroke="var(--text-3)" strokeWidth="1.5" strokeDasharray="2.5 2.5" fill="none" />
    </svg>
  )
}

const ENTERPRISE = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1'
// Only the isolated test clock can receive Playwright's callbacks. Release builds discard the clock in testEnv.ts.
const testAuth = ENTERPRISE && bridge.testOffsetMs ? (window as Window & { daylensTestWelcomeAuth?: WelcomeAuth }).daylensTestWelcomeAuth : undefined

async function workAction(action: WorkAction) {
  const result = await act(action)
  if (!result.ok) throw new Error(result.error)
}

const workAuth: WelcomeAuth = {
  send: (email) => workAction({ a: 'work_send', email }),
  verify: (code) => workAction({ a: 'work_verify', code }),
}

/**
 * Window-title permission, then the user's own hours so far, then Today. Enterprise builds open on the welcome steps
 * instead, ask for the permission only while it is still missing, and go straight to Today after it.
 */
export function Onboarding({ shell, onDone }: { shell: ShellState | null; onDone: () => void }) {
  const [step, setStep] = useState<'welcome' | 'waiting' | 'permission' | 'morning'>(ENTERPRISE ? 'welcome' : 'permission')
  const [visited, setVisited] = useState(false)
  const [saving, setSaving] = useState(false)
  const permission = shell?.helper.accessibility
  const allowed = permission === 'granted'
  const notApplicable = permission === 'not_applicable'
  const toast = useToast()
  const finish = async () => {
    setSaving(true)
    const r = await act({ a: 'onboarded' })
    setSaving(false)
    if (!r.ok) return toast({ text: errorText(r.error), error: true })
    onDone()
  }
  const afterPermission = () => (ENTERPRISE ? void finish() : setStep('morning'))
  useEffect(() => {
    if (step === 'waiting' && permission) {
      setStep('permission')
      if (allowed) void finish()
    } else if (notApplicable && step === 'permission') afterPermission()
  }, [permission, step])
  // The drag tile closes once access arrives; it turns green by itself.
  useEffect(() => {
    if (allowed) setVisited(false)
  }, [allowed])
  const work = shell?.workAccount
  const signedOut = !!work && !work.member
  if (!signedOut && seesNoWindows(shell)) return <NoWindows text={noWindowsText(shell)} onDone={onDone} />
  if (signedOut || (ENTERPRISE && step === 'welcome')) {
    const auth = signedOut ? { ...workAuth, error: work.error } : work ? undefined : testAuth
    return <Welcome auth={auth} onDone={() => (allowed || notApplicable ? finish() : setStep(permission ? 'permission' : 'waiting'))} />
  }
  if (ENTERPRISE && notApplicable)
    return (
      <div className="onboarding">
        <div className="onboarding-col">
          <h1>You’re ready to go</h1>
          <Button kind="primary" size="large" enter loading={saving} onClick={() => void finish()}>
            Continue
          </Button>
        </div>
      </div>
    )
  if (step === 'morning') return <Morning onBack={notApplicable ? undefined : () => setStep('permission')} onDone={onDone} />
  const openSettings = async () => {
    setStep('permission')
    const r = await act({ a: 'open_settings_privacy' })
    if (!r.ok) return toast({ text: errorText(r.error), error: true })
    setVisited(true)
  }
  const rowState = allowed ? 'allowed' : visited || shell?.helper.accessibility !== 'denied' ? 'waiting' : 'off'
  return (
    <div className="onboarding">
      <div className="onboarding-col">
        <h1>Let Daylens see your windows</h1>
        <p className="lead">Daylens is noting which app is in front. Allow window titles so it can note what you had open in it, too.</p>
        <div className="ob-card">
          <div className="ob-row">
            <StatusIcon state={rowState} />
            <div className="ob-row-text">
              <span className="ob-label">Windows and their titles</span>
              <span className="ob-detail">{allowed ? 'Allowed' : visited ? 'Turn on Daylens in the list' : shell?.helper.running ? 'Waiting for you' : 'Starting'}</span>
            </div>
          </div>
        </div>
        <p className="ob-detail">Pause or delete any time from the menu bar.</p>
        <div className="ob-actions">
          {allowed ? (
            <Button kind="primary" size="large" enter loading={saving} onClick={afterPermission}>
              Continue
            </Button>
          ) : (
            <>
              <Button kind="primary" size="large" enter onClick={() => void openSettings()}>
                Open System Settings
              </Button>
              {visited && (
                <Button size="large" onClick={afterPermission}>
                  Continue without
                </Button>
              )}
            </>
          )}
        </div>
        {visited && !allowed && (
          <>
            <p className="ob-detail">Without it, Daylens still sees which app is in front, but not its windows.</p>
            <p className="ob-detail">Already on? Remove Daylens from the list, then add it again.</p>
          </>
        )}
      </div>
      {visited && !allowed && (
        <div className="drag-tile" draggable onDragStart={(e) => (e.preventDefault(), void bridge.action({ a: 'drag_helper' }))}>
          <img src="./app-icon.png" width={36} height={36} alt="" draggable={false} />
          <div className="ob-row-text">
            <span className="ob-label">Drag Daylens into the list</span>
            <span className="ob-detail">This turns green by itself.</span>
          </div>
        </div>
      )}
    </div>
  )
}

function NoWindows({ text, onDone }: { text: string; onDone: () => void }) {
  const toast = useToast()
  return (
    <div className="onboarding">
      <div className="onboarding-col">
        <h1>Daylens can’t see your apps in this session</h1>
        <p className="lead">{text}</p>
        <div className="ob-actions">
          <Button
            kind="primary"
            size="large"
            enter
            onClick={async () => {
              const r = await act({ a: 'onboarded' })
              if (!r.ok) return toast({ text: errorText(r.error), error: true })
              onDone()
            }}
          >
            Open Today
          </Button>
        </div>
      </div>
    </div>
  )
}

function Morning({ onBack, onDone }: { onBack?: () => void; onDone: () => void }) {
  const toast = useToast()
  const today = dateKey(new Date())
  const { data } = useQuery({ q: 'day', date: today }, { live: true })
  const hours = data?.hours ?? []
  const [keySaved, setKeySaved] = useState(false)
  const openPrivacy = useOpenPrivacy()
  useEffect(() => void act({ a: 'ai_status' }).then((r) => r.ok && setKeySaved((r.result as AiStatus).saved)), [])
  return (
    <div className="onboarding">
      <div className="onboarding-col">
        {onBack && (
          <Button kind="quiet" className="ob-back" onClick={onBack}>
            <Icon name="chevron-left" /> Back
          </Button>
        )}
        <div>
          <h1>Your day so far</h1>
          <div className="ob-date">{longDay(today)}</div>
        </div>
        <div>
          {hours.map((h) => (
            <div className="morning-row" key={h.start_ms}>
              <span className="time">{hourLabel(h.start_ms)}</span>
              <span className="names">{h.gap ? 'Nothing recorded' : factsTitle(h) || 'No apps recorded'}</span>
              {h.from_history && <span className="ob-detail">From browser history</span>}
              <span className="ob-icons">
                {h.facts.apps.slice(0, 4).map((a) => (
                  <AppIcon key={a.id} id={a.id} size={16} />
                ))}
              </span>
            </div>
          ))}
        </div>
        <p className="ob-detail">
          {hours.some((h) => h.from_history)
            ? 'Earlier hours come from your browser history: the pages you opened, with less detail.'
            : hours.length > 1
              ? 'From what Daylens recorded since you opened it.'
              : 'Hours appear here from now on.'}
        </p>
        <div className="ob-card">
          <div className="ob-row ob-stack">
            <span className="ob-label">Hourly summaries and Ask Daylens</span>
            {keySaved ? (
              <span className="ob-detail">Key saved. Ask Daylens is ready. Each hour’s summary appears a few minutes after it ends.</span>
            ) : (
              <>
                <span className="ob-detail">Add your Anthropic API key to send relevant activity and your conversation to Anthropic. Skip this to keep everything on this computer.</span>
                <KeyForm onSaved={() => setKeySaved(true)} />
              </>
            )}
          </div>
        </div>
        <p className="ob-detail">
          <button type="button" className="link" onClick={openPrivacy}>
            Read the privacy policy
          </button>
        </p>
        <div>
          <Button
            kind="primary"
            size="large"
            enter
            onClick={async () => {
              const r = await act({ a: 'onboarded' })
              if (!r.ok) return toast({ text: errorText(r.error), error: true })
              onDone()
            }}
          >
            Open Today
          </Button>
        </div>
      </div>
    </div>
  )
}
