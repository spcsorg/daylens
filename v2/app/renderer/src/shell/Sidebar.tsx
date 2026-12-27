import { useChatBadge } from '../screens/chat/badge.ts'
import { useAnswerReady } from '../screens/chat/store.ts'
import { upTo9 } from '../screens/chat/words.ts'
import type { ReactNode } from 'react'
import { Icon, type IconName } from '../ui/Icon.tsx'
import { PausedNotice } from '../ui/status.tsx'

export type Screen = 'today' | 'apps' | 'chat' | 'settings'

function Item({ icon, label, current, badge = 0, ready = false, onClick }: { icon: IconName; label: string; current: boolean; badge?: number; ready?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="nav" title={label} aria-label={[label, ready && 'answer ready', badge > 0 && `${badge} waiting on you`].filter(Boolean).join(', ')} data-ready={ready || undefined} aria-current={current ? 'page' : undefined} onClick={onClick}>
      <span className="icon-swap">
        <Icon name={icon} data-on={!current} />
        <Icon name={icon} filled data-on={current} />
      </span>
      <span className="nav-label">{label}</span>
      {badge > 0 && <span className="nav-badge">{upTo9(badge)}</span>}
      {(ready || badge > 0) && <span className="nav-dot" />}
    </button>
  )
}

/** `account`: the signed-in person's button, whose menu holds Settings. */
export function Sidebar({ screen, onScreen, paused, collapsed, account }: { screen: Screen; onScreen: (s: Screen) => void; paused: boolean; collapsed: boolean; account?: ReactNode }) {
  // Open, Chat says it on its own Agents icon.
  const waiting = useChatBadge()
  const ready = useAnswerReady() && screen !== 'chat'
  const place = (s: Screen, icon: IconName, label: string, badge?: number, ready?: boolean) => <Item icon={icon} label={label} current={screen === s} badge={badge} ready={ready} onClick={() => onScreen(s)} />
  return (
    <nav className="sidebar">
      {place('today', 'today', 'Today')}
      {place('apps', 'apps', 'Apps')}
      {place('chat', 'ask', 'Chat', screen === 'chat' ? 0 : waiting, ready)}
      <div className="spacer" />
      {paused && (
        <div title={collapsed ? 'Paused · Resume' : undefined}>
          <PausedNotice />
        </div>
      )}
      {account || place('settings', 'settings', 'Settings')}
    </nav>
  )
}
