import { useEffect, useRef, useState } from 'react'
import type { ChatHarness } from '../../../../shared/chat.ts'
import type { FirmAi } from '../../../../shared/firm.ts'
import type { WorkAction } from '../../../../shared/onboarding.ts'
import type { ShellState } from '../../../../shared/types.ts'
import { act, bridge } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { errorText, noWindowsText, seesNoWindows, useAllowStep } from '../../ui/status.tsx'
import { AiRow } from '../chat/ChooseAi.tsx'
import { choose, firstOf, loadHarnesses, useChat } from '../chat/store.ts'
import { useOpenPrivacy } from '../settings/AiTab.tsx'
import { ImportHistory } from '../settings/ImportHistory.tsx'
import { useShareChoice, useShareLine } from '../settings/ShareUsage.tsx'
import { Folders } from './Folders.tsx'
import { FirstRun, Welcome, type WelcomeAuth } from './Welcome.tsx'
import './onboarding.css'

const ENTERPRISE = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1'
// Only the isolated test clock can receive Playwright's callbacks. Release builds discard the clock in testEnv.ts.
const testAuth = ENTERPRISE && bridge.testOffsetMs ? (window as Window & { daylensTestWelcomeAuth?: WelcomeAuth }).daylensTestWelcomeAuth : undefined

async function workAction(action: WorkAction) {
  const result = await act(action)
  if (!result.ok) throw new Error(result.error)
}

const workAuth: WelcomeAuth = {
  browser: () => workAction({ a: 'work_browser' }),
  cancelBrowser: () => workAction({ a: 'work_cancel_browser' }),
  send: (email) => workAction({ a: 'work_send', email }),
  verify: (code) => workAction({ a: 'work_verify', code }),
}

/**
 * Window-title permission, then an AI for Chat, then Today. Enterprise builds open on sign-in and the welcome
 * instead, which record nothing until Start Daylens, ask for the permission only while it is still missing, and go
 * straight to Today after it.
 */
export function Onboarding({ shell, onDone }: { shell: ShellState | null; onDone: () => void }) {
  const work = shell?.workAccount
  // Pressed before the app last closed: setup goes on from there, already recording.
  const started = !!work?.member && !!shell?.saw_firm
  const [step, setStep] = useState<'welcome' | 'waiting' | 'permission' | 'ai'>(started ? 'waiting' : ENTERPRISE ? 'welcome' : 'permission')
  const [folders, setFolders] = useState<{ ai?: FirmAi | null }>()
  const [visited, setVisited] = useState(false)
  const [openingSettings, setOpeningSettings] = useState(false)
  // From the press itself, before the list has opened: the permission can arrive in between, and they go on with Continue.
  const opening = useRef(false)
  const [saving, setSaving] = useState(false)
  const permission = shell?.helper.accessibility
  const allowed = permission === 'granted'
  const notApplicable = permission === 'not_applicable'
  const allow = useAllowStep(shell)
  // From macOS 27 the list takes no drag, only +.
  const drags = visited && (!allow.step || allow.step === 'switch')
  const toast = useToast()
  const choice = useShareChoice()
  const share = useShareLine(shell, choice)
  const finish = async () => {
    setSaving(true)
    const r = await act({ a: 'onboarded' })
    setSaving(false)
    if (r.ok) return onDone()
    if (ENTERPRISE) setStep('welcome')
    toast({ text: errorText(r.error), error: true })
  }
  const afterPermission = () => (ENTERPRISE ? void finish() : setStep('ai'))
  const goOn = async () => {
    if (await share.keep()) afterPermission()
  }
  const start = async () => {
    if (work) {
      setSaving(true)
      const r = await act({ a: 'work_start' })
      setSaving(false)
      if (!r.ok) return toast({ text: errorText(r.error), error: true })
    }
    setStep('waiting')
  }
  useEffect(() => {
    if (!started || saving || step !== 'welcome') return
    setStep('waiting')
  }, [started])
  useEffect(() => {
    // A recorder slow to say the permission is there leaves nothing to do on this page.
    if (step === 'permission' && (notApplicable || (ENTERPRISE && allowed && !opening.current))) return afterPermission()
    if (step !== 'waiting' || seesNoWindows(shell)) return
    if (allowed || notApplicable) return void finish()
    if (permission) return setStep('permission')
    // Only macOS asks for the permission. Elsewhere a recorder slow to answer holds nobody up.
    const timer = setTimeout(() => (bridge.platform === 'darwin' ? setStep('permission') : void finish()), 3000)
    return () => clearTimeout(timer)
  }, [permission, step])
  // The grant can arrive while System Settings is still opening.
  useEffect(() => {
    if (!ENTERPRISE && step === 'permission' && visited && allowed) setStep('ai')
  }, [allowed, visited, step])
  useEffect(() => {
    if (allowed) setVisited(false)
  }, [allowed])
  const signedOut = !!work && !work.member
  if (!signedOut && seesNoWindows(shell)) return <NoWindows shell={shell} choice={choice} text={noWindowsText(shell)} onDone={onDone} />
  if (signedOut || (ENTERPRISE && (step === 'welcome' || step === 'waiting'))) {
    const auth = signedOut ? { ...workAuth, error: work.error } : work ? undefined : testAuth
    return (
      <FirstRun>
        {work?.member && !started && !folders ? (
          <Folders onDone={setFolders} />
        ) : (
          <Welcome claude={folders?.ai === 'claude'} auth={auth} name={work?.member?.name} firm={work?.member?.orgName} started={started} starting={saving || step === 'waiting'} onStart={() => void start()} />
        )}
      </FirstRun>
    )
  }
  if (step === 'ai') return <FirstAi shell={shell} choice={choice} onDone={onDone} />
  const openSettings = async () => {
    setStep('permission')
    opening.current = true
    setOpeningSettings(true)
    const r = (await share.keep()) && (await act({ a: 'open_settings_privacy' }).catch(() => ({ ok: false as const, error: 'failed' })))
    setOpeningSettings(false)
    if (!r || !r.ok) {
      opening.current = false
      if (r) toast({ text: errorText(r.error), error: true })
      return
    }
    allow.opened(r.result ?? 'switch')
    setVisited(true)
  }
  const title = <h1>Let Daylens see your windows</h1>
  const rest = (
    <>
      <div className="chat-card">
        <img src="./app-icon.png" width={24} height={24} alt="" />
        <span className="chat-card-text">
          <span className="chat-card-title">{shell?.appProtection ? 'System & App Protection Override' : 'Accessibility'}</span>
          {!visited && <span className="chat-card-detail">Daylens uses window titles to tell tasks apart. It works without them.</span>}
          {visited && allow.step === 'add' && <span className="chat-card-detail">Choose Apps limits access to the apps you select.</span>}
          {visited && !allowed && <span className="chat-card-detail">{allow.text}</span>}
        </span>
        {allowed && (
          <span className="chat-choice-mark ob-ok" role="img" aria-label="Allowed">
            <Icon name="check" />
          </span>
        )}
      </div>
      {share.line}
      <div className={ENTERPRISE ? 'wl-actions' : 'ob-actions'}>
        {allowed ? (
          <Button kind="primary" size="large" enter={!ENTERPRISE} loading={saving} onClick={() => void goOn()}>
            Continue
          </Button>
        ) : (
          <>
            <Button kind="primary" size="large" enter={!ENTERPRISE} loading={openingSettings} onClick={() => void openSettings()}>
              Open System Settings
            </Button>
            <Button kind="quiet" size="large" disabled={openingSettings} onClick={() => void goOn()}>
              Continue without
            </Button>
          </>
        )}
      </div>
      {drags && !allowed && (
        <p className="ob-detail">Already on? Remove Daylens from the list, then add it again.</p>
      )}
    </>
  )
  const tile = drags && !allowed && (
    <div className="drag-tile" draggable onDragStart={(e) => (e.preventDefault(), void bridge.action({ a: 'drag_helper' }))}>
      <img src="./app-icon.png" width={36} height={36} alt="" draggable={false} />
      <div className="ob-row-text">
        <span className="ob-label">Drag Daylens into the list</span>
        <span className="ob-detail">This turns green by itself.</span>
      </div>
    </div>
  )
  if (ENTERPRISE)
    return (
      <FirstRun>
        <div className="wl-content">
          <div className="wl-heading">{title}</div>
          {rest}
        </div>
        {tile}
      </FirstRun>
    )
  return (
    <div className="onboarding">
      <div className="onboarding-col">
        {title}
        {rest}
      </div>
      {tile}
    </div>
  )
}

function NoWindows({ shell, choice, text, onDone }: { shell: ShellState | null; choice: ReturnType<typeof useShareChoice>; text: string; onDone: () => void }) {
  const share = useShareLine(shell, choice)
  return (
    <div className="onboarding">
      <div className="onboarding-col">
        <h1>Daylens can’t see your apps in this session</h1>
        <p className="lead">{text}</p>
        {share.line}
        <div className="ob-actions">
          <OpenToday keep={share.keep} onDone={onDone} />
        </div>
      </div>
    </div>
  )
}

const AIS = ['claude', 'codex'] as const

/** An AI for Chat, for whoever wants one. Hour summaries send activity by themselves, so they are chosen in Settings. */
function FirstAi({ shell, choice, onDone }: { shell: ShellState | null; choice: ReturnType<typeof useShareChoice>; onDone: () => void }) {
  const share = useShareLine(shell, choice)
  const { harnesses, pick } = useChat()
  const [lost, setLost] = useState(false)
  const next = useRef<HTMLDivElement>(null)
  const openPrivacy = useOpenPrivacy()
  useEffect(() => {
    const look = () => void loadHarnesses().then(() => setLost(false), () => setLost(true))
    look()
    // Back from installing one or signing in.
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [])
  const use = (h: ChatHarness) => {
    choose(firstOf(h))
    // The button pressed is gone, and Return is for going on.
    next.current?.querySelector('button')?.focus()
  }
  return (
    // A click leaves no button focused, so Return goes on rather than pressing Install or the policy again.
    <div className="onboarding" onMouseDown={(e) => e.preventDefault()}>
      <div className="onboarding-col">
        <h1>Choose an AI</h1>
        <div className="ob-rows">
          {AIS.map((id) => {
            const h = harnesses?.find((x) => x.id === id) ?? (lost ? { id, state: 'failed' as const, models: [] } : undefined)
            return <AiRow key={id} id={id} h={h} chosen={h?.state === 'ready' && pick?.harness === id} onUse={use} />
          })}
        </div>
        {share.line}
        <div className="ob-actions" ref={next}>
          <OpenToday keep={share.keep} onDone={onDone} />
        </div>
        {!ENTERPRISE && <ImportHistory setup />}
      </div>
      <button type="button" className="ob-privacy" onClick={openPrivacy}>
        Privacy policy
      </button>
    </div>
  )
}

function OpenToday({ keep, onDone }: { keep: () => Promise<boolean>; onDone: () => void }) {
  const toast = useToast()
  return (
    <Button
      kind="primary"
      size="large"
      enter
      onClick={async () => {
        if (!(await keep())) return
        const r = await act({ a: 'onboarded' })
        if (!r.ok) return toast({ text: errorText(r.error), error: true })
        onDone()
      }}
    >
      Open Today
    </Button>
  )
}
