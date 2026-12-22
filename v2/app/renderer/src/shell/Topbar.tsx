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
        <IconButton icon="sidebar" label={collapsed ? 'Show sidebar' : 'Hide sidebar'} onClick={onToggle} />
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
