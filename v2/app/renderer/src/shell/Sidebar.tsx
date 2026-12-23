import { useChatBadge } from '../screens/chat/badge.ts'
import { Icon, type IconName } from '../ui/Icon.tsx'
import { PausedNotice } from '../ui/status.tsx'

export type Screen = 'today' | 'apps' | 'chat' | 'settings'

function Item({ icon, label, current, badge = 0, onClick }: { icon: IconName; label: string; current: boolean; badge?: number; onClick: () => void }) {
  return (
    <button type="button" className="nav" title={label} aria-label={badge ? `${label}, ${badge} waiting on you` : label} aria-current={current ? 'page' : undefined} onClick={onClick}>
      <span className="icon-swap">
        <Icon name={icon} data-on={!current} />
        <Icon name={icon} filled data-on={current} />
      </span>
      <span className="nav-label">{label}</span>
      {badge > 0 && (
        <>
          <span className="nav-badge">{badge}</span>
          <span className="nav-dot" />
        </>
      )}
    </button>
  )
}

export function Sidebar({ screen, onScreen, paused, collapsed }: { screen: Screen; onScreen: (s: Screen) => void; paused: boolean; collapsed: boolean }) {
  const waiting = useChatBadge()
  const place = (s: Screen, icon: IconName, label: string, badge?: number) => <Item icon={icon} label={label} current={screen === s} badge={badge} onClick={() => onScreen(s)} />
  return (
    <nav className="sidebar">
      {place('today', 'today', 'Today')}
      {place('apps', 'apps', 'Apps')}
      {place('chat', 'ask', 'Chat', waiting)}
      <div className="spacer" />
      {paused && (
        <div title={collapsed ? 'Paused · Resume' : undefined}>
          <PausedNotice />
        </div>
      )}
      {place('settings', 'settings', 'Settings')}
    </nav>
  )
}
