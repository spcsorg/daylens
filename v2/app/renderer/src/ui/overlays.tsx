import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { act, bridge } from '../lib/api.ts'
import { Icon } from './Icon.tsx'
import { RISE, riseFrom } from './toastRise.ts'

let scrims = 0
/** Windows draws its own buttons over the title bar, so they are told to darken with the page. */
export function useDimmed(): void {
  useEffect(() => {
    if (bridge.platform !== 'win32') return
    if (scrims++ === 0) void act({ a: 'dim', on: true })
    return () => {
      if (--scrims === 0) void act({ a: 'dim', on: false })
    }
  }, [])
}

let dialogs = 0

export function Dialog({ children, onClose, label }: { children: ReactNode; onClose: () => void; label: string }) {
  // One opened from Search sits over it, and gives the focus back to it; one Search was opened over stays under.
  useDimmed()
  const box = useRef<HTMLDivElement>(null)
  const [over] = useState(() => !!document.querySelector('.search-scrim'))
  const [before] = useState(() => document.activeElement as HTMLElement | null)
  // Tab stays in the dialog, and whatever opened it has the focus again afterwards.
  useEffect(() => {
    const page = document.getElementById('root')!
    const search = document.querySelector<HTMLElement>('.search-scrim')
    dialogs++
    page.inert = true
    if (search) search.inert = true
    return () => {
      if (search) search.inert = false
      page.inert = --dialogs > 0
      if (!page.inert && before?.isConnected) before.focus()
    }
  }, [before])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // With Search or another dialog opened over it, the key is theirs.
      if (e.key === 'Escape' && [...document.querySelectorAll('[aria-modal="true"]')].at(-1) === box.current) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  // At the top level: inside a moved or animated card the scrim would cover only the card.
  return createPortal(
    <div className="scrim" data-over={over || undefined} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>,
    document.body,
  )
}

/** A popover anchored under its trigger, or where `at` puts it, closed by Escape or a click outside. Its parent holds only it and the trigger, whose own click closes it. */
export function Popover({ open, onClose, children, align = 'right', className = '', at }: { open: boolean; onClose: () => void; children: ReactNode; align?: 'left' | 'right'; className?: string; at?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.parentElement!.contains(e.target as Node)) onClose()
    }
    // Captured and stopped: Escape closes the popover alone, not a dialog it sits in. Pressed in a modal opened over the
    // popover (Search), it is that modal's.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const modal = e.target instanceof Element ? e.target.closest('[aria-modal="true"]') : null
      if (modal && !modal.contains(ref.current)) return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open, onClose])
  if (!open) return null
  return (
    <div ref={ref} className={`popover ${className}`} style={at ?? { top: 'calc(100% + 4px)', [align]: 0 }}>
      {children}
    </div>
  )
}

interface ToastMsg {
  text: string
  error?: boolean
  // One step back, such as Undo; the toast stays a little longer to give time for it.
  action?: { label: string; run: () => void }
  // The row that changed: the toast rises from it instead of from the bottom edge.
  from?: Element | null
}

const ToastContext = createContext<(t: ToastMsg) => void>(() => {})

export function ToastHost({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<(ToastMsg & { n: number; rises: boolean }) | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!toast?.rises || !toast.from || !box.current) return
    const { dx, dy, scale } = riseFrom(toast.from.getBoundingClientRect(), box.current.getBoundingClientRect())
    box.current.animate(
      [
        { transform: `translate(calc(-50% + ${dx}px), ${dy}px) scale(${scale})`, opacity: 0, filter: 'blur(4px)' },
        { opacity: 1, offset: 0.4 },
        { transform: 'translate(-50%, 0)', opacity: 1, filter: 'blur(0)' },
      ],
      { duration: RISE.ms, easing: RISE.easing },
    )
  }, [toast])
  const show = useCallback((t: ToastMsg) => {
    // With reduced motion, or once its row has gone, the toast keeps the ordinary entrance (a fade with reduced motion).
    const rises = !!t.from?.isConnected && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    setToast((prev) => ({ ...t, rises, n: (prev?.n ?? 0) + 1 }))
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setToast(null), t.error || t.action ? 6000 : 4000)
  }, [])
  return (
    <ToastContext.Provider value={show}>
      {children}
      {/* Beside the page, so its Undo still works while a dialog holds the page still. */}
      {toast && createPortal(
        <div key={toast.n} ref={box} className={`toast${toast.error ? ' error' : ''}${toast.rises ? ' risen' : ''}`} role="status">
          <Icon name={toast.error ? 'alert' : 'check'} />
          {toast.text}
          {toast.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                setToast(null)
                toast.action!.run()
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  )
}

export const useToast = () => useContext(ToastContext)
