import { Icon, type IconName } from '../ui/Icon.tsx'
import { PausedNotice } from '../ui/status.tsx'
import './shell.css'

export type Screen = 'today' | 'apps' | 'agents' | 'ask' | 'settings'

function Item({ icon, label, current, onClick }: { icon: IconName; label: string; current: boolean; onClick: () => void }) {
  return (
    <button type="button" className="nav" aria-current={current ? 'page' : undefined} onClick={onClick}>
      <Icon name={icon} filled={current} />
      {label}
    </button>
  )
}

export function Sidebar({ screen, onScreen, paused }: { screen: Screen; onScreen: (s: Screen) => void; paused: boolean }) {
  const place = (s: Screen, icon: IconName, label: string) => <Item icon={icon} label={label} current={screen === s} onClick={() => onScreen(s)} />
  return (
    <nav className="sidebar">
      {place('today', 'today', 'Today')}
      {place('apps', 'apps', 'Apps')}
      {place('agents', 'agents', 'Agents')}
      {place('ask', 'ask', 'Ask Daylens')}
      <div className="spacer" />
      {paused && <PausedNotice />}
      {place('settings', 'settings', 'Settings')}
    </nav>
  )
}
