import type { OrgView } from '../../../shared/org.ts'
import { Icon, type IconName } from '../ui/Icon.tsx'
import './shell.css'

export type Screen = 'today' | 'apps' | 'timesheet' | 'ask' | 'settings'

function Item({ icon, label, current, count, onClick }: { icon: IconName; label: string; current: boolean; count?: number; onClick: () => void }) {
  return (
    <button type="button" className="nav" aria-current={current ? 'page' : undefined} onClick={onClick}>
      <Icon name={icon} filled={current} />
      {label}
      {count !== undefined && count > 0 && <span className="count">{count}</span>}
    </button>
  )
}

export function Sidebar({ screen, org, onScreen, onShared }: { screen: Screen; org: OrgView | null; onScreen: (s: Screen) => void; onShared: () => void }) {
  const connected = org?.state === 'connected'
  const place = (s: Screen, icon: IconName, label: string, count?: number) => <Item icon={icon} label={label} current={screen === s} count={count} onClick={() => onScreen(s)} />
  return (
    <nav className="sidebar">
      {connected && <span className="org-name">{org!.org!.shortName}</span>}
      {place('today', 'today', 'Today')}
      {place('apps', 'apps', 'Apps')}
      {connected && place('timesheet', 'timesheet', 'Timesheet', org!.to_confirm)}
      {place('ask', 'ask', 'Ask')}
      <div className="spacer" />
      {connected && <Item icon="eye" label="What’s shared" current={false} onClick={onShared} />}
      {place('settings', 'settings', 'Settings')}
    </nav>
  )
}
