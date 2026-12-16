// The Enterprise rail: Today and Week, and a profile row at the bottom whose menu holds Settings.
import { useEffect, useRef, useState } from 'react'
import { workPages, type WorkMember, type WorkPage } from '../../../shared/onboarding.ts'
import { act, bridge } from '../lib/api.ts'
import type { SettingsTab } from '../screens/settings/EnterpriseSettings.tsx'
import { EnterpriseIcon, Icon, type EnterpriseIconName } from '../ui/Icon.tsx'
import { Button } from '../ui/controls.tsx'
import { useToast } from '../ui/overlays.tsx'
import { PausedNotice } from '../ui/status.tsx'
import '../styles/enterprise.css'
import './rail.css'

export type Place = 'today' | 'week'

const SETTINGS_KEYS = bridge.platform === 'darwin' ? '⌘,' : 'Ctrl+,'
const labels = { directory: 'People & clients', timesheets: 'Approvals', reports: 'Reports' }

type ProfileProps = { member?: WorkMember | null; onSettings: (tab: SettingsTab) => void }

export function Rail({ place, onPlace, paused, member, accessDenied, onSettings }: ProfileProps & { place: Place | null; onPlace: (p: Place) => void; paused: boolean; accessDenied: boolean }) {
  const [collapsed, setCollapsed] = useState(false)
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
    <nav className={`rail${collapsed ? ' collapsed' : ''}`}>
      <div className="rail-brand">
        <span className="ent-logo" />
        <span className="rail-label rail-name">Daylens</span>
        <button type="button" className="rail-collapse" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} onClick={() => setCollapsed((c) => !c)}>
          <EnterpriseIcon name="sidebar" />
        </button>
      </div>
      <div className="rail-items">
        {item('today', 'today', 'Today')}
        {item('week', 'week', 'Week')}
        {links.length > 0 && <hr />}
        {links.map((page) => (
          <button key={page} type="button" className="rail-nav" title={`${labels[page]} · Open in browser`} onClick={() => void openPage(page)}>
            <Icon name={page} strokeWidth={1.75} />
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
      <Profile member={member} onSettings={onSettings} onTimesheet={pages.includes('my-week') ? () => void openPage('my-week') : undefined} />
    </nav>
  )
}

function Profile({ member, onSettings, onTimesheet }: ProfileProps & { onTimesheet?: () => void }) {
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
  const choose = (tab: SettingsTab | 'help' | 'my-week') => {
    setOpen(false)
    row.current?.focus()
    if (tab === 'help') help.current?.showModal()
    else if (tab === 'my-week') onTimesheet?.()
    else onSettings(tab)
  }
  return (
    <div className="rail-profile" ref={root}>
      {open && (
        <div className="rail-menu" role="menu" aria-label="Profile">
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
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="8" cy="8" r="5.75" />
              <path d="M8 2.25a5.75 5.75 0 0 0 0 11.5Z" fill="currentColor" />
            </svg>
            <span className="grow">Personalization</span>
          </button>
          <button type="button" role="menuitem" className="rail-menu-item" aria-keyshortcuts={bridge.platform === 'darwin' ? 'Meta+,' : 'Control+,'} onClick={() => choose('general')}>
            <EnterpriseIcon name="settings" />
            <span className="grow">Settings</span>
            <span className="rail-menu-keys">{SETTINGS_KEYS}</span>
          </button>
          <button type="button" role="menuitem" className="rail-menu-item" onClick={() => choose('help')}>
            <EnterpriseIcon name="doc" />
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
        <span className="rail-avatar">
          <EnterpriseIcon name="user" small />
        </span>
        <span className="rail-label rail-who">
          <span className="rail-who-name">{member?.name ?? 'Not signed in'}</span>
          <span className="rail-who-sub">{member?.orgName ?? 'On this computer'}</span>
        </span>
        <span className="rail-label rail-updown">
          <EnterpriseIcon name="chevron-up-down" small />
        </span>
      </button>
    </div>
  )
}
