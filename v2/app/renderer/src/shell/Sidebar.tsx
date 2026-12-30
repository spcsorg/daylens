import { useChatBadge } from '../screens/chat/badge.ts'
import { useAnswerReady } from '../screens/chat/store.ts'
import { upTo9 } from '../screens/chat/words.ts'
import type { ReactNode } from 'react'
import type { FirmPage } from '../../../shared/firm.ts'
import { Icon, type IconName } from '../ui/Icon.tsx'
import { PausedNotice } from '../ui/status.tsx'

const SCREENS = ['today', 'apps', 'chat', 'settings', 'my-week', 'approvals', 'clients', 'people', 'reports'] as const
export type Screen = (typeof SCREENS)[number]
export const isScreen = (s: string): s is Screen => (SCREENS as readonly string[]).includes(s)

const FIRM = { 'my-week': ['calendar', 'My timesheet'], approvals: ['timesheets', 'Approvals'], clients: ['clients', 'Clients'], people: ['directory', 'People'], reports: ['reports', 'Reports'] } as const
type FirmScreen = keyof typeof FIRM
export const isFirmScreen = (s: Screen): s is FirmScreen => s in FIRM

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

/** `account`: the signed-in person's button, whose menu holds Settings. `firm`: the firm's pages they have. `chat`: a firm can have it off. */
export function Sidebar({ screen, onScreen, paused, collapsed, account, chat = true, firm = [], approvals = 0 }: { screen: Screen; onScreen: (s: Screen) => void; paused: boolean; collapsed: boolean; account?: ReactNode; chat?: boolean; firm?: FirmPage[]; approvals?: number }) {
  // Open, Chat says it on its own Agents icon.
  const waiting = useChatBadge()
  const ready = useAnswerReady() && screen !== 'chat'
  const place = (s: Screen, icon: IconName, label: string, badge?: number, ready?: boolean) => <Item icon={icon} label={label} current={screen === s} badge={badge} ready={ready} onClick={() => onScreen(s)} />
  return (
    <nav className="sidebar">
      {place('today', 'today', 'Today')}
      {place('apps', 'apps', 'Apps')}
      {chat && place('chat', 'ask', 'Chat', screen === 'chat' ? 0 : waiting, ready)}
      {firm.length > 0 && <div className="nav-sep" />}
      {(Object.keys(FIRM) as FirmScreen[]).filter((p) => firm.includes(p)).map((p) => (
        <Item key={p} icon={FIRM[p][0]} label={FIRM[p][1]} current={screen === p} badge={p === 'approvals' ? approvals : 0} onClick={() => onScreen(p)} />
      ))}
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
