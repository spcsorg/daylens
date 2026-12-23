// The title bar: the window's own controls, the sidebar toggle above the sidebar, then the open screen's controls and
// Search. A screen puts its controls here with <TopbarControls>.
import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from '../ui/controls.tsx'

const Slot = createContext<HTMLElement | null>(null)

export function Topbar({ collapsed, onToggle, onSearch, slot }: { collapsed: boolean; onToggle: () => void; onSearch: () => void; slot: (el: HTMLElement | null) => void }) {
  return (
    <header className="topbar">
      <div className="topbar-lead">
        <button type="button" className="icon-btn sidebar-toggle" title={collapsed ? 'Show sidebar' : 'Hide sidebar'} aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'} aria-expanded={!collapsed} onClick={onToggle}>
          <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="2" y="2.75" width="12" height="10.5" rx="2" />
            <path d="M6.25 2.75V13.25" />
            <rect className="sidebar-toggle-pane" x="2.75" y="3.5" width="3.5" height="9" rx="1.25" fill="currentColor" stroke="none" />
          </svg>
        </button>
      </div>
      <div className="topbar-slot" ref={slot} />
      <IconButton icon="search" label="Search" onClick={onSearch} />
    </header>
  )
}

export const TopbarSlot = Slot.Provider

/** The open screen's title bar controls: what steps through it on the left, what changes the view on the right. */
export function TopbarControls({ left, right }: { left?: ReactNode; right?: ReactNode }) {
  const slot = useContext(Slot)
  return (
    slot &&
    createPortal(
      <>
        {left}
        <span className="grow" />
        {right}
      </>,
      slot,
    )
  )
}
