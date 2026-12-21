// Enterprise Settings (Figma 09 and 09b): a window over the app with General, Recording and Account.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { RecordingView, ShellState, WorkSyncStatus } from '../../../../shared/types.ts'
import { act, useQuery } from '../../lib/api.ts'
import { clock, dateKey, dayMonth } from '../../lib/format.ts'
import { Button, Toggle } from '../../ui/controls.tsx'
import { EnterpriseIcon, type EnterpriseIconName } from '../../ui/Icon.tsx'
import { Popover, useToast } from '../../ui/overlays.tsx'
import { errorText, pauseText } from '../../ui/status.tsx'
import { AiTab, SentToAi, TERMS_URL, useOpenPage, WORK_PRIVACY_URL } from './AiTab.tsx'
import { SETTINGS_COPY as COPY, WHAT_GOES_TO_AI } from './copy.ts'
import { KeepHistory, NeverRecord } from './RecordingTab.tsx'
import '../../styles/enterprise.css'
import './settings.css'
import './enterprise-settings.css'

export type SettingsTab = 'general' | 'recording' | 'account' | 'appearance'

const TABS: { value: SettingsTab; label: string; icon: EnterpriseIconName }[] = [
  { value: 'general', label: 'General', icon: 'settings' },
  { value: 'recording', label: 'Recording', icon: 'record' },
  { value: 'account', label: 'Account', icon: 'user' },
]

export function EnterpriseSettings({ tab: target, closing, onTab, onClose, shell, rec }: { tab: SettingsTab; closing: boolean; onTab: (t: SettingsTab) => void; onClose: () => void; shell: ShellState | null; rec: RecordingView | null }) {
  const tab = target === 'appearance' ? 'general' : target
  const self = useRef<HTMLDivElement>(null)
  const before = useRef<Element | null>(null)
  useEffect(() => {
    if (closing) return
    before.current ??= document.activeElement
    self.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
    // A confirmation opened over Settings gets Escape and the tab order until it closes.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return
      const top = [...document.querySelectorAll('[aria-modal="true"]')].at(-1)
      if (!top) return
      if (e.key === 'Escape') {
        if (top === self.current) onClose()
        return
      }
      const stops = [...top.querySelectorAll<HTMLElement>('button:enabled:not([tabindex="-1"]), input:enabled, [tabindex="0"]')]
      const first = stops[0]
      const last = stops.at(-1)
      if (!first || !last) return
      if (!top.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault()
        const next = e.shiftKey ? last : first
        next.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, closing])
  // Focus goes back as Settings starts to leave, unless what replaced it (Search) already took it.
  useEffect(() => {
    const now = document.activeElement
    if (closing && (!now || now === document.body || self.current?.contains(now))) (before.current as HTMLElement | null)?.focus()
  }, [closing])
  const label = TABS.find((t) => t.value === tab)!.label
  return createPortal(
    <div className="ent-dim" data-closing={closing || undefined} inert={closing} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ent-settings" role="dialog" aria-modal={!closing} aria-label="Settings" ref={self}>
        <div className="ent-tabs" role="tablist" aria-label="Settings" aria-orientation="vertical" onKeyDown={(e) => {
          const i = TABS.findIndex((t) => t.value === tab)
          let next: number
          if (e.key === 'ArrowDown') next = (i + 1) % TABS.length
          else if (e.key === 'ArrowUp') next = (i + TABS.length - 1) % TABS.length
          else if (e.key === 'Home') next = 0
          else if (e.key === 'End') next = TABS.length - 1
          else return
          e.preventDefault()
          onTab(TABS[next]!.value)
          e.currentTarget.querySelectorAll('button')[next]?.focus()
        }}>
          {TABS.map((t) => (
            <button type="button" key={t.value} role="tab" id={`ent-tab-${t.value}`} aria-controls="ent-settings-panel"
              aria-selected={t.value === tab} tabIndex={t.value === tab ? 0 : -1} className="ent-tab" onClick={() => onTab(t.value)}>
              <EnterpriseIcon name={t.icon} />
              {t.label}
            </button>
          ))}
        </div>
        <div className="ent-panel" id="ent-settings-panel" role="tabpanel" aria-labelledby={`ent-tab-${tab}`} onPointerDown={(e) => {
          // Skip Popover's outside mousedown when the trigger's own click will close it.
          const open = (e.target as Element).closest<HTMLButtonElement>('.settings-anchor > .ent-select[aria-expanded="true"]')
          if (open && e.button === 0) {
            e.preventDefault()
            open.focus()
          }
        }}>
          <h2 className="ent-panel-title">{label}</h2>
          {tab === 'general' && <General shell={shell} rec={rec} appearanceOpen={target === 'appearance'} />}
          {tab === 'recording' && <Recording shell={shell} rec={rec} />}
          {tab === 'account' && <Account work={shell?.workAccount} />}
        </div>
        <button type="button" className="ent-close" aria-label="Close settings" onClick={onClose}>
          <EnterpriseIcon name="close" />
        </button>
      </div>
    </div>,
    document.body,
  )
}

function Line({ label, detail, children }: { label: string; detail?: string; children?: ReactNode }) {
  return (
    <div className="ent-row">
      <div className="ent-row-text">
        <span className="ent-row-label">{label}</span>
        {detail && <span className="ent-row-detail">{detail}</span>}
      </div>
      {children}
    </div>
  )
}

/** A value with a menu of choices under it, drawn as Figma's plain select. */
function Select<T>({ value, options, onPick, disabled, initiallyOpen = false }: { value: string; options: { value: T; label: string; current?: boolean }[]; onPick: (v: T) => void; disabled?: boolean; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <div className="settings-anchor">
      <button type="button" className="ent-select" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        {value}
        <EnterpriseIcon name="chevron-down" small />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} className="ent-menu">
        {options.map((o) => (
          <button
            type="button"
            key={o.label}
            className="menu-item"
            aria-current={o.current}
            onClick={() => {
              setOpen(false)
              onPick(o.value)
            }}
          >
            {o.label}
          </button>
        ))}
      </Popover>
    </div>
  )
}

const APPEARANCE: { value: ShellState['appearance']; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

function General({ shell, rec, appearanceOpen }: { shell: ShellState | null; rec: RecordingView | null; appearanceOpen: boolean }) {
  const { data: privacy, error } = useQuery({ q: 'privacy' })
  const [week, setWeek] = useState<string>(() => localStorage.getItem('daylens.weekStart') === 'sunday' ? 'Sunday' : 'Monday')
  const toast = useToast()
  const run = async (a: Parameters<typeof act>[0]) => {
    const r = await act(a)
    if (!r.ok) toast({ text: errorText(r.error), error: true })
  }
  const startOn = (day: string) => {
    try {
      localStorage.setItem('daylens.weekStart', day.toLowerCase())
      setWeek(day)
      window.dispatchEvent(new Event('daylens:week-start'))
    } catch {
      toast({ text: 'Daylens couldn’t save the start of your week. Try again.', error: true })
    }
  }
  if (!shell) return null
  return (
    <>
      <Line label="Appearance">
        <Select initiallyOpen={appearanceOpen} value={APPEARANCE.find((o) => o.value === shell.appearance)!.label} options={APPEARANCE.map((o) => ({ ...o, current: o.value === shell.appearance }))} onPick={(mode) => void run({ a: 'appearance', mode })} />
      </Line>
      <Line label="Language">
        <span className="ent-value">English</span>
      </Line>
      {shell.login_item === null ? (
        <Line label={COPY.login} detail="Windows decides this for the Store version.">
          <Button onClick={() => void run({ a: 'open_startup_settings' })}>Open Windows Settings</Button>
        </Line>
      ) : (
        <Line label={COPY.login}>
          <Toggle label={COPY.login} on={shell.login_item} onChange={(on) => void run({ a: 'login_item', on })} />
        </Line>
      )}
      <Line label="Week starts on">
        <Select value={week} options={['Monday', 'Sunday'].map((day) => ({ value: day, label: day, current: day === week }))} onPick={startOn} />
      </Line>
      <Line label={COPY.keep} detail={COPY.keepDetail}>
        <KeepHistory rec={rec} privacy={privacy} select />
      </Line>
      {error && <p className="settings-problem">Daylens couldn’t read how long to keep your data. Close Settings and open it again.</p>}
    </>
  )
}

const PAUSE: { value: 'hour' | 'tomorrow' | 'until_resumed'; label: string }[] = [
  { value: 'hour', label: 'For an hour' },
  { value: 'tomorrow', label: 'Until tomorrow' },
  { value: 'until_resumed', label: 'Until you resume' },
]

function Recording({ shell, rec }: { shell: ShellState | null; rec: RecordingView | null }) {
  const { data: privacy, error } = useQuery({ q: 'privacy' })
  const [never, setNever] = useState(false)
  const toast = useToast()
  const run = async (a: Parameters<typeof act>[0]) => {
    const r = await act(a)
    if (!r.ok) toast({ text: errorText(r.error), error: true })
  }
  const platform = shell?.platform ?? ''
  const kept = privacy?.exclusions.filter((e) => platform === 'win32' || e.match !== 'exe') ?? []
  const apps = new Set(kept.filter((e) => e.match !== 'site').map((e) => e.label)).size
  const sites = kept.filter((e) => e.match === 'site').length
  const count = [apps ? `${apps} ${apps === 1 ? 'app' : 'apps'}` : '', sites ? `${sites} ${sites === 1 ? 'site' : 'sites'}` : ''].filter(Boolean).join(', ') || 'Nothing'
  return (
    <>
      {rec?.pause ? (
        <Line label="Pause recording" detail={pauseText(rec.pause)}>
          <Button onClick={() => void run({ a: 'resume' })}>Resume</Button>
        </Line>
      ) : (
        <Line label="Pause recording">
          <Select value="Not paused" options={PAUSE} disabled={!rec} onPick={(until) => void run({ a: 'pause', until })} />
        </Line>
      )}
      <Line label="Never record" detail={COPY.never}>
        <button type="button" className="ent-select" aria-expanded={never} disabled={!privacy} onClick={() => setNever((n) => !n)}>
          {count}
          <EnterpriseIcon name="chevron-down" small />
        </button>
      </Line>
      {error && <p className="settings-problem">Daylens couldn’t read what it keeps out. Close Settings and open it again.</p>}
      {never && privacy && (
        <div className="ent-never">
          <NeverRecord exclusions={privacy.exclusions} defaults={privacy.defaults} seen={privacy.seen_apps} platform={platform} />
        </div>
      )}
    </>
  )
}

function syncText({ state, lastSyncMs }: WorkSyncStatus) {
  const last = lastSyncMs === null ? '' : `Last synced on ${dayMonth(dateKey(new Date(lastSyncMs)))} at ${clock(lastSyncMs)}.`
  if (state === 'synced') return last || 'Up to date.'
  const message = {
    syncing: 'Syncing…',
    offline: 'Offline. Daylens will retry automatically.',
    denied: 'Sync stopped. Ask your admin to check your access.',
  }
  return [message[state], last].filter(Boolean).join(' ')
}

function Account({ work }: { work: ShellState['workAccount'] }) {
  const member = work?.member
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const openPrivacy = useOpenPage(WORK_PRIVACY_URL, 'the privacy policy')
  const openTerms = useOpenPage(TERMS_URL, 'the terms')
  const signOut = async () => {
    setBusy(true)
    const result = await act({ a: 'work_sign_out' }).catch(() => null)
    if (!result?.ok) {
      setBusy(false)
      toast({ text: 'Daylens couldn’t sign you out. Try again.', error: true })
    }
  }
  return (
    <>
      <AiTab />
      <Line label="What goes to AI" detail={WHAT_GOES_TO_AI} />
      <Line label={member?.name ?? 'Work account'} detail={member?.email ?? 'Not signed in on this computer.'}>
        {member && <Button kind="quiet" loading={busy} onClick={() => void signOut()}>Sign out</Button>}
      </Line>
      <Line label="Your activity" detail={work ? COPY.activitySynced : COPY.activityLocal} />
      {work?.sync && <Line label="Sync" detail={syncText(work.sync)} />}
      <Line label="Privacy policy" detail="What Daylens records on this computer, what your firm’s server holds and who can see it.">
        <Button onClick={openPrivacy}>Read</Button>
      </Line>
      <Line label="Terms">
        <Button onClick={openTerms}>Read</Button>
      </Line>
      <div className="ent-sent">
        <SentToAi />
      </div>
    </>
  )
}
