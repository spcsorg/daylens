import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { upTo9 } from './words.ts'

/** An icon in the title bar that opens a list under itself. The icon again, Escape, a click elsewhere or tabbing out closes it. */
export function Menu({ label, icon, count = 0, open, onOpen, children }: { label: string; icon: ReactNode; count?: number; open: boolean; onOpen: (open: boolean) => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // The foot of the list fades while there is more below it.
  const fade = () => list.current?.toggleAttribute('data-more', list.current.scrollHeight - list.current.clientHeight - list.current.scrollTop > 1)
  useLayoutEffect(() => void fade())
  const show = useRef(onOpen)
  show.current = onOpen
  useEffect(() => {
    if (!open) return
    const rows = root.current!.querySelectorAll<HTMLElement>(ROWS)
    ;([...rows].find((r) => r.ariaCurrent) ?? rows[0])?.focus()
    const onDown = (e: MouseEvent) => !root.current!.contains(e.target as Node) && show.current(false)
    const onKey = (e: KeyboardEvent) => {
      // A row being renamed or deleted takes Escape itself, as do a word still being composed and anything opened over the list.
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !document.querySelector('[aria-modal="true"]')) show.current(false)
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey)
      // The list took the focus with it, and nothing else has it.
      if (document.activeElement === document.body) button.current?.focus()
    }
  }, [open])
  return (
    <div className="chat-menu-at" ref={root} onKeyDown={onArrow} onBlur={(e) => open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && onOpen(false)}>
      <button ref={button} type="button" className="icon-btn" title={label} aria-label={count ? `${label}, ${count} waiting on you` : label} aria-expanded={open} onClick={() => onOpen(!open)}>
        {icon}
        {count > 0 && <span className="chat-count">{upTo9(count)}</span>}
      </button>
      {open && (
        <div className="chat-menu" role="region" aria-label={label}>
          <div ref={list} className="chat-menu-list" onScroll={fade}>
            {children}
          </div>
        </div>
      )}
    </div>
  )
}

const ROWS = '.chat-row-open, .chat-agent'

function onArrow(e: ReactKeyboardEvent<HTMLElement>) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
  const from = e.target as HTMLElement
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(ROWS)]
  if (!step || !rows.length || from.matches('input')) return
  e.preventDefault()
  // The icon keeps the focus when the list opens before its rows are read.
  if (step === 1 && from.matches('.icon-btn')) return rows[0]!.focus()
  const at = rows.indexOf(from.closest('.chat-row')?.querySelector<HTMLElement>(ROWS) ?? from)
  if (at >= 0) rows[at + step]?.focus()
}
