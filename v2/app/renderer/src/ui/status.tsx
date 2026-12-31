import { useEffect, useState, type ReactNode } from 'react'
import type { AllowStep } from '../../../shared/onboarding.ts'
import type { RecordingView, ShellState } from '../../../shared/types.ts'
import { act } from '../lib/api.ts'
import { clock, dateKey } from '../lib/format.ts'
import { IconButton } from './controls.tsx'
import { Icon } from './Icon.tsx'
import { useToast } from './overlays.tsx'

export function errorText(code: string): string {
  switch (code) {
    case 'Check Claude Code again.':
      return 'Your Claude sign-in changed or couldn’t be checked. Open Chat again to check it.'
    case 'Start a new chat to change accounts.':
    case 'Your firm changed the AI for Chat. Ask again.':
      return code
    case 'capture_stopped':
      return 'Daylens isn’t recording right now, so that couldn’t be saved. Restart recording and try again.'
    case 'no_helper':
      return 'Daylens can’t record on this computer, so that couldn’t be saved.'
    case 'timeout':
      return 'Daylens didn’t answer in time. Try again.'
    case 'no_hour':
    case 'no_edit':
      return 'This hour has changed. Open it again and try.'
    case 'app_not_found':
      return 'That app isn’t on this computer anymore.'
    case 'not_an_app':
      return 'That isn’t an app Daylens can keep out. Choose one from Applications.'
    case 'wayland_addon_failed':
      return 'Daylens couldn’t change that on this desktop. Try again.'
    case 'login_item_refused':
      return 'Daylens couldn’t change that. Try again.'
    case 'login_items_unopened':
      return 'Daylens couldn’t open Settings. Try again.'
    default:
      return 'That didn’t work. Try again.'
  }
}

export function Notice({ kind, text, action, request, onDone, onDismiss }: { kind: 'paused' | 'problem' | 'history'; text: string; action?: string; request?: Parameters<typeof act>[0]; onDone?: (result: unknown) => void; onDismiss?: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const run = async (a: Parameters<typeof act>[0]) => {
    setBusy(true)
    const r = await act(a).finally(() => setBusy(false))
    if (r.ok) onDone?.(r.result)
    else toast({ text: errorText(r.error), error: true })
  }
  return (
    <div className={`notice ${kind}`} role="status">
      <Icon name={kind === 'problem' ? 'alert' : kind === 'paused' ? 'pause' : 'history'} />
      <span className="grow">{text}</span>
      {request && (
        <button type="button" className="notice-action" disabled={busy} onClick={() => void run(request)}>
          {action}
        </button>
      )}
      {onDismiss && <IconButton icon="x" label="Dismiss" onClick={onDismiss} />}
    </div>
  )
}

export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <p>{children}</p>
      {action}
    </div>
  )
}

export function pauseText(p: { until_ms: number | null }): string {
  if (p.until_ms === null) return 'Paused until you resume.'
  const d = new Date(p.until_ms)
  if (d.getHours() === 0 && d.getMinutes() === 0 && dateKey(d) !== dateKey(new Date())) return 'Paused until tomorrow.'
  return `Paused until ${clock(p.until_ms)}.`
}

type RecordingState = 'stopped' | 'paused' | 'no_titles' | 'ok'

/** A Wayland session, where the helper records idle, the lock and sleep but can't see which window is in front. */
export function seesNoWindows(shell: ShellState | null): boolean {
  return shell?.platform === 'linux' && shell.helper.windows === false
}

const NO_WINDOWS = 'Daylens can’t see which app is in front in this session, so your days stay empty. Wayland sessions keep it hidden. If your desktop offers an Xorg session when you sign in, Daylens records your apps there.'

export const ADDON_LABEL = 'See the app in front'
export const ADDON = { gnome: 'GNOME extension', kde: 'KWin script' } as const

/** Why no app is seen, and on GNOME or KDE how to change that. inSettings: shown just above the switch. */
export function noWindowsText(shell: ShellState | null, inSettings = false): string {
  const addon = shell?.wayland_addon
  if (!addon) return NO_WINDOWS
  if (!addon.on) return `Daylens can’t see which app is in front in this session, so your days stay empty. Wayland hides it from apps. Turn on “${ADDON_LABEL}” ${inSettings ? 'below' : 'in Settings › Recording & privacy'} to add a small ${ADDON[addon.desktop]} that shows it to Daylens.`
  return addon.desktop === 'gnome' ? 'Waiting for GNOME to load the Daylens extension, so your days stay empty for now. If you turned it on since you signed in, sign out and back in.' : 'Waiting for KWin to show Daylens which app is in front. Until then your days stay empty.'
}

export function recordingState(shell: ShellState | null, rec: RecordingView | null): RecordingState {
  if (shell && (shell.capture === 'failed' || shell.capture_error === 'another_writer')) return 'stopped'
  if (rec?.stopped_since_ms) return 'stopped'
  if (rec?.pause) return 'paused'
  if (shell?.helper.accessibility === 'denied' || rec?.titles === 'no_permission') return 'no_titles'
  return 'ok'
}

// The name of the recorder in macOS's list.
const LISTED = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1' ? 'Daylens Enterprise' : 'Daylens'

const ALLOW_STEPS: Record<AllowStep, string> = {
  switch: `Turn on ${LISTED} in the list.`,
  add: 'In the list, press +, then ⇧⌘G. Paste, and choose Open.',
  replace: `In the list, remove ${LISTED} if it’s there. Then press +, ⇧⌘G, and paste.`,
}

/** What is left to do in macOS's list since Allow was pressed, until access arrives. */
export function useAllowStep(shell: ShellState | null) {
  const [step, setStep] = useState<AllowStep | null>(null)
  const allowed = shell?.helper.accessibility === 'granted'
  useEffect(() => {
    if (allowed) setStep(null)
  }, [allowed, step])
  return { step, text: step && ALLOW_STEPS[step], opened: (result: unknown) => setStep(result as AllowStep | null) }
}

export function PausedNotice() {
  return <Notice kind="paused" text="Paused" action="Resume" request={{ a: 'resume' }} />
}

export function StatusNotice({ shell, rec }: { shell: ShellState | null; rec: RecordingView | null }) {
  const state = recordingState(shell, rec)
  const allow = useAllowStep(shell)
  if (state === 'stopped') {
    const since = rec?.stopped_since_ms
    const text = shell?.capture_error === 'another_writer' ? 'Another copy of Daylens is recording, so this one isn’t.' : since ? `Daylens stopped recording at ${clock(since)}.` : 'Daylens stopped recording.'
    return <Notice kind="problem" text={text} action="Restart" request={{ a: 'restart_capture' }} />
  }
  if (shell?.not_saving) return <Notice kind="problem" text="Daylens can’t save what it records. If this computer’s disk is full, free up some space." />
  if (seesNoWindows(shell))
    return shell?.wayland_addon?.on === false ? <Notice kind="problem" text={noWindowsText(shell)} action="Turn on" request={{ a: 'wayland_addon', on: true }} /> : <Notice kind="problem" text={noWindowsText(shell)} />
  // Allow starts the recorder again, and what is left to do stays up meanwhile.
  if (state === 'no_titles' || (allow.text && state === 'ok')) return <Notice kind="problem" text={allow.text ?? 'Daylens can’t see window titles.'} action={allow.text ? 'Open list' : 'Allow'} request={{ a: 'open_settings_privacy' }} onDone={allow.opened} />
  return null
}
