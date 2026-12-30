// Who is signed in to a firm's Daylens, at the foot of the sidebar: their name, and a menu with Settings and Sign out.
import { useEffect, useRef, useState } from 'react'
import type { WorkMember } from '../../../shared/onboarding.ts'
import { act } from '../lib/api.ts'
import { firmSees } from '../screens/onboarding/copy.ts'
import type { SettingsTab } from '../screens/settings/Settings.tsx'
import { Fade } from '../ui/Fade.tsx'
import { Icon, type IconName } from '../ui/Icon.tsx'
import { Popover, useToast } from '../ui/overlays.tsx'

/** Signs out, which closes Daylens and opens it again on the sign-in page. */
export function useSignOut(): [busy: boolean, signOut: () => void] {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const signOut = async () => {
    setBusy(true)
    const r = await act({ a: 'work_sign_out' }).catch(() => null)
    if (r?.ok) return
    setBusy(false)
    toast({ text: 'Daylens couldn’t sign you out. Try again.', error: true })
  }
  return [busy, () => void signOut()]
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')

export function Account({ member, current, onSettings, onSwitch }: { member: WorkMember; current: boolean; onSettings: (tab?: SettingsTab) => void; onSwitch?: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, signOut] = useSignOut()
  const button = useRef<HTMLButtonElement>(null)
  // Settings also opens from the menu bar and the keyboard.
  useEffect(() => setOpen(false), [current])
  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  const item = (icon: IconName, label: string, run: () => void, autoFocus = false) => (
    <button
      type="button"
      role="menuitem"
      className="menu-item"
      autoFocus={autoFocus}
      onClick={() => {
        close()
        run()
      }}
    >
      <Icon name={icon} />
      {label}
    </button>
  )
  return (
    <div className="account" onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button ref={button} type="button" className="nav" title={member.name} aria-label={`${member.name}, account`} aria-haspopup="menu" aria-expanded={open} aria-current={current ? 'page' : undefined} disabled={busy} onClick={() => setOpen(!open)}>
        <span className="account-initials" aria-hidden="true">{initials(member.name)}</span>
        <Fade className="nav-label">{member.name}</Fade>
      </button>
      {/* Fixed, so the sidebar doesn't cut it off, folded or open. */}
      <Popover open={open} onClose={close} className="account-menu" at={{ position: 'fixed', left: 12, bottom: 56 }}>
        <div className="account-who">
          {member.email && <Fade>{member.email}</Fade>}
          <Fade>{member.orgName}</Fade>
        </div>
        <div className="menu-sep" />
        <div role="menu" aria-label="Account">
          {item('settings', 'Settings', () => onSettings(), true)}
          {item('directory', firmSees(member.orgName), () => onSettings('account'))}
          {onSwitch && item('today', 'Open personal Daylens', onSwitch)}
          <div className="menu-sep" />
          {item('arrow-right', 'Sign out', signOut)}
        </div>
      </Popover>
    </div>
  )
}
