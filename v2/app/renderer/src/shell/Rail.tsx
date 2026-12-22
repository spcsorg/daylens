// The Enterprise rail: Today and Week, and a profile row at the bottom whose popover holds the account and Settings.
// Its right edge drags to resize it; the titlebar's toggle collapses it to icons.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { workPages, type WorkMember, type WorkPage } from '../../../shared/onboarding.ts'
import { act, bridge } from '../lib/api.ts'
import type { SettingsTab } from '../screens/settings/EnterpriseSettings.tsx'
import { Fade } from '../ui/Fade.tsx'
import { EnterpriseIcon, Icon, type EnterpriseIconName } from '../ui/Icon.tsx'
import { Button } from '../ui/controls.tsx'
import { useToast } from '../ui/overlays.tsx'
import { PausedNotice } from '../ui/status.tsx'
import { RAIL_COLLAPSED } from './panes.ts'
import '../styles/enterprise.css'
import './rail.css'

export type Place = 'today' | 'week'

const SETTINGS_KEYS = bridge.platform === 'darwin' ? '⌘,' : 'Ctrl+,'
const labels = { directory: 'People & clients', timesheets: 'Approvals', reports: 'Reports' }

type ProfileProps = { member?: WorkMember | null; paused: boolean; onSettings: (tab: SettingsTab) => void }

type Edge = { width: number; dragging: boolean; onResize: (e: ReactPointerEvent<HTMLElement>) => void; onReset: () => void }

export function Rail({ place, onPlace, paused, member, accessDenied, onSettings, collapsed, edge }: ProfileProps & { place: Place | null; onPlace: (p: Place) => void; accessDenied: boolean; collapsed: boolean; edge: Edge }) {
  const toast = useToast()
  const pages = workPages(accessDenied ? undefined : member?.role)
  const links = pages.filter((page) => page !== 'my-week')
  const openPage = async (page: WorkPage) => {
    const result = await act({ a: 'work_open', page }).catch(() => null)
    if (!result?.ok) toast({ text: 'Daylens couldn’t open that page in your browser. Check your work account and try again.', error: true })
  }
  const item = (p: Place, icon: EnterpriseIconName, label: string) => (
    <button type="button" className="rail-nav" aria-current={place === p ? 'page' : undefined} title={collapsed ? label : undefined} onClick={() => onPlace(p)}>
      <EnterpriseIcon name={icon} />
      <span className="rail-label">{label}</span>
    </button>
  )
  return (
    <nav className={`rail${collapsed ? ' collapsed' : ''}`} style={{ width: collapsed ? RAIL_COLLAPSED : edge.width }} data-dragging={edge.dragging || undefined}>
      <div className="rail-items">
        {item('today', 'today', 'Today')}
        {item('week', 'week', 'Week')}
        {links.length > 0 && <hr />}
        {links.map((page) => (
          <button key={page} type="button" className="rail-nav" title={`${labels[page]} · Open in browser`} onClick={() => void openPage(page)}>
            <Icon name={page} />
            <span className="rail-label">{labels[page]}</span>
          </button>
        ))}
      </div>
      <div className="rail-spacer" />
      {paused && (
        <div className="rail-paused" title={collapsed ? 'Paused · Resume' : undefined}>
          <PausedNotice />
        </div>
      )}
      <Profile member={member} paused={paused} onSettings={onSettings} onTimesheet={pages.includes('my-week') ? () => void openPage('my-week') : undefined} />
      {!collapsed && <span className="pane-edge rail-edge" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" data-active={edge.dragging || undefined} onPointerDown={edge.onResize} onDoubleClick={edge.onReset} />}
    </nav>
  )
}

function Profile({ member, paused, onSettings, onTimesheet }: ProfileProps & { onTimesheet?: () => void }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const help = useRef<HTMLDialogElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const onOutside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
      row.current?.focus()
    }
    window.addEventListener('mousedown', onOutside, true)
    window.addEventListener('focusin', onOutside, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onOutside, true)
      window.removeEventListener('focusin', onOutside, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])
  const choose = (tab: SettingsTab | 'help' | 'my-week' | 'pause') => {
    setOpen(false)
    row.current?.focus()
    if (tab === 'pause')
      void act(paused ? { a: 'resume' } : { a: 'pause', until: 'until_resumed' })
        .catch(() => null)
        .then((r) => r?.ok || toast({ text: paused ? 'Daylens couldn’t resume recording. Try again.' : 'Daylens couldn’t pause recording. Try again.', error: true }))
    else if (tab === 'help') help.current?.showModal()
    else if (tab === 'my-week') onTimesheet?.()
    else onSettings(tab)
  }
  return (
    <div className="rail-profile" ref={root}>
      {open && (
        <div className="rail-menu" role="menu" aria-label="Profile">
          <div className="rail-menu-who">
            <span className="rail-avatar">{member ? initials(member.name) : <EnterpriseIcon name="user" small />}</span>
            <span className="rail-menu-id">
              <Fade className="rail-who-name">{member?.name ?? 'Not signed in'}</Fade>
              <Fade className="rail-who-sub">{member?.email ?? 'On this computer'}</Fade>
            </span>
          </div>
          <hr />
          <button type="button" role="menuitem" className="rail-menu-item" onClick={() => choose('pause')}>
            {paused ? <EnterpriseIcon name="record" /> : <Icon name="pause" />}
            <span className="grow">{paused ? 'Resume recording' : 'Pause recording'}</span>
          </button>
          <hr />
          {/* Focus lands on a neutral item, so Enter right after opening can't pause recording. */}
          <button type="button" role="menuitem" className="rail-menu-item" autoFocus onClick={() => choose('account')}>
            <EnterpriseIcon name="user" />
            <span className="grow">Profile</span>
          </button>
          {onTimesheet && (
            <button type="button" role="menuitem" className="rail-menu-item" title="Open in browser" onClick={() => choose('my-week')}>
              <EnterpriseIcon name="week" />
              <span className="grow">My timesheet</span>
              <Icon name="open" />
            </button>
          )}
          <button type="button" role="menuitem" className="rail-menu-item" onClick={() => choose('appearance')}>
            <Icon name="settings" />
            <span className="grow">Personalization</span>
          </button>
          <button type="button" role="menuitem" className="rail-menu-item" aria-keyshortcuts={bridge.platform === 'darwin' ? 'Meta+,' : 'Control+,'} onClick={() => choose('general')}>
            <EnterpriseIcon name="settings" />
            <span className="grow">Settings</span>
            <span className="rail-menu-keys">{SETTINGS_KEYS}</span>
          </button>
          <button type="button" role="menuitem" className="rail-menu-item" onClick={() => choose('help')}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <circle cx="8" cy="8" r="5.75" />
              <path d="M6.5 6.5a1.5 1.5 0 1 1 2.1 1.4c-.4.2-.6.5-.6.9v.2" />
              <circle cx="8" cy="11" r="0.4" fill="currentColor" />
            </svg>
            <span className="grow">Help</span>
          </button>
        </div>
      )}
      <dialog ref={help} className="dialog rail-help" aria-label="Daylens help" closedby="any" onClose={() => row.current?.focus()}>
        <h2>Daylens help</h2>
        <p>Open Today to see your timeline. Choose Week to compare days, then select a day to open it.</p>
        <p>To find something you worked on, open Ask Daylens or press {bridge.platform === 'darwin' ? '⌘K' : 'Ctrl+K'} to search.</p>
        <p>To pause or keep an app or site out of your history, open Settings ({SETTINGS_KEYS}) and choose Recording.</p>
        <div className="dialog-actions">
          <Button onClick={() => help.current?.close()}>Close</Button>
        </div>
      </dialog>
      <button ref={row} type="button" className="rail-profile-row" aria-label="Profile and settings" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="rail-avatar">{member ? initials(member.name) : <EnterpriseIcon name="user" small />}</span>
        <span className="rail-label rail-who">
          <Fade className="rail-who-name">{member?.name ?? 'Not signed in'}</Fade>
          {member ? (
            <span className="rail-who-sub rail-status" data-paused={paused || undefined}>
              {paused ? 'Paused' : 'Recording'}
            </span>
          ) : (
            <Fade className="rail-who-sub">On this computer</Fade>
          )}
        </span>
        <span className="rail-label rail-updown">
          <EnterpriseIcon name="chevron-up-down" small />
        </span>
      </button>
    </div>
  )
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')
}
