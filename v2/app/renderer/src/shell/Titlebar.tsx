// The Enterprise titlebar: one 38px row across the window that drags it, with the sidebar toggle by the window
// controls, the screen's date controls (portalled in by the screen) and two quiet icons on the right.
import { bridge } from '../lib/api.ts'
import { EnterpriseIcon, Icon } from '../ui/Icon.tsx'
import './titlebar.css'

const MOD = bridge.platform === 'darwin' ? '⌘' : 'Ctrl+'

export function Titlebar({ collapsed, onToggleRail, askOpen, onToggleAsk, onSearch, navSlot }: { collapsed: boolean; onToggleRail: () => void; askOpen: boolean; onToggleAsk: () => void; onSearch: () => void; navSlot: (el: HTMLDivElement | null) => void }) {
  return (
    <header className="titlebar">
      <div className="tb-lead">
        <button type="button" className="tb-icon" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={onToggleRail}>
          <EnterpriseIcon name="sidebar" />
        </button>
      </div>
      <div className="tb-nav" ref={navSlot} />
      <div className="tb-actions">
        <button type="button" className="tb-icon" aria-label="Search" title={`Search (${MOD}K)`} onClick={onSearch}>
          <Icon name="search" />
        </button>
        <button type="button" className="tb-icon tb-ask" aria-label="Ask Daylens" aria-pressed={askOpen} aria-keyshortcuts={bridge.platform === 'darwin' ? 'Meta+J' : 'Control+J'} title={`Ask Daylens (${MOD}J)`} onClick={onToggleAsk}>
          <span className="tb-swap" data-on={!askOpen}>
            <Icon name="ask" />
          </span>
          <span className="tb-swap" data-on={askOpen}>
            <Icon name="ask" filled />
          </span>
        </button>
      </div>
    </header>
  )
}
