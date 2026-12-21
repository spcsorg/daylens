// The hour card (Figma Kit "Hour card", 06g, 06j): what was in an hour, in a card beside its block on Today and the
// week. The block stays put and nothing else moves. Esc, a click outside, the close button or the block close it.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '../../lib/api.ts'
import { dateKey, duration, longDay, span } from '../../lib/format.ts'
import { placeBeside } from '../../ui/anchor.ts'
import { Button } from '../../ui/controls.tsx'
import { EnterpriseIcon } from '../../ui/Icon.tsx'
import { AppIcon, SourceRow } from '../../ui/records.tsx'
import { historyLines, hourTitle, kindOf } from './rows.ts'
import { HourEditor, useHourEdit } from './Today.tsx'
import './hour-card.css'

type Props = {
  // The hour whose block, a `[data-hour]` inside `root`, the card opens beside.
  root: RefObject<HTMLElement | null>
  onClose: () => void
  onAsk: (question: string) => void
  onMark: (name: string) => void
}

/** The open hour's card, kept on screen while it closes. */
export function HourCardLayer({ open, ...props }: Props & { open: number | null }) {
  const [shown, setShown] = useState(open)
  if (open !== null && open !== shown) setShown(open)
  if (shown === null) return null
  return <HourCard key={shown} start={shown} closing={open === null} onClosed={() => setShown(null)} {...props} />
}

function HourCard({ start, closing, onClosed, root, onClose, onAsk, onMark }: Props & { start: number; closing: boolean; onClosed: () => void }) {
  const date = dateKey(new Date(start))
  const { data: day } = useQuery({ q: 'day', date }, { live: true })
  const { data } = useQuery({ q: 'hour', start_ms: start }, { live: true })
  const h = day?.date === date ? day.hours.find((x) => x.start_ms === start) : undefined
  const detail = data?.start_ms === start ? data : null
  const card = useRef<HTMLDivElement>(null)
  const block = () => root.current?.querySelector<HTMLElement>(`[data-hour="${start}"]`) ?? null
  const editor = useHourEdit(start, block, () => card.current?.focus({ preventScroll: true }))
  const editing = useRef(false)
  editing.current = !!editor.edit

  useLayoutEffect(() => {
    const el = card.current
    const scope = root.current
    if (!el || !scope) return
    const place = () => {
      const b = block()?.getBoundingClientRect()
      const view = block()?.closest('.scroll')?.getBoundingClientRect()
      // Follows its block as the day scrolls, and hides while the block is scrolled out of sight.
      el.style.visibility = b && view && b.bottom > view.top && b.top < view.bottom ? '' : 'hidden'
      if (!b) return
      // The day's height, the window's width: the card may cover the Ask pane, never its own block.
      const area = (scope.closest('main') ?? scope).getBoundingClientRect()
      const bounds = { left: 0, top: area.top, width: innerWidth, height: area.height }
      const size = { width: el.offsetWidth, height: el.offsetHeight }
      const p = placeBeside(b, size, bounds)
      el.style.left = `${p.left}px`
      el.style.top = `${p.top}px`
      el.style.maxHeight = `${p.maxHeight}px`
      const y = Math.min(Math.max(b.top + b.height / 2 - p.top, 0), size.height)
      const x = Math.min(Math.max(b.left + b.width / 2 - p.left, 0), size.width)
      el.style.transformOrigin = p.from === 'left' ? `0 ${y}px` : p.from === 'right' ? `100% ${y}px` : p.from === 'top' ? `${x}px 0` : `${x}px 100%`
    }
    place()
    const resized = new ResizeObserver(place)
    resized.observe(el)
    resized.observe(scope)
    // The block appears when its day or week loads, and moves when the day redraws.
    const changed = new MutationObserver(place)
    changed.observe(scope, { childList: true, subtree: true })
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      resized.disconnect()
      changed.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [start, root])

  // The click that opened the card, from Ask or Search, is still on its way out when the card starts listening.
  const opened = useRef(0)
  useEffect(() => {
    opened.current = performance.now()
    card.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (closing) return
    // After the click has reached its target: closing first redraws the page under the pointer, and the target can lose it.
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element
      if (e.timeStamp < opened.current) return
      // The path, not contains(): a click on Edit or a menu item has already removed its target from the card.
      // A block opens or closes its own card; dialogs and toasts opened from the card keep it.
      if ((card.current && e.composedPath().includes(card.current)) || t.closest('[data-hour], [aria-modal="true"], .toast')) return
      onClose()
    }
    // A popover or modal on top takes Escape first; the editor is closed before the card.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target instanceof Element && e.target.closest('[aria-modal="true"]'))) return
      if (editing.current) return editor.close()
      onClose()
      block()?.focus()
    }
    window.addEventListener('click', onClick)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', onClick)
      window.removeEventListener('keydown', onKey)
    }
  })

  useLayoutEffect(() => {
    if (detail) onMark('hour_painted')
  }, [detail, onMark])

  const history = h && kindOf(h) === 'filled' ? historyLines(h) : null
  const title = h ? hourTitle(h) : ''
  const summary = h?.summary ?? ''
  const now = Date.now()
  const end = h ? (h.current ? Math.max(start, Math.min(h.end_ms, now, h.recorded_until_ms ?? now)) : h.end_ms) : start
  const ms = h?.facts.apps.reduce((s, a) => s + a.ms, 0) ?? 0
  const lede = detail?.detail ?? h?.summary ?? history?.summary
  const parts = detail?.sources.filter((s) => s.ms > 0) ?? []
  const app = h?.facts.apps[0]
  const ask = () => {
    onAsk(`What was I doing ${span(start, end)} ${date === dateKey(new Date(now)) ? 'today' : `on ${longDay(date)}`}?`)
    onClose()
  }
  return createPortal(
    <div
      ref={card}
      className="hour-card"
      role="dialog"
      aria-label={title || 'Hour'}
      tabIndex={-1}
      data-closing={closing || undefined}
      inert={closing}
      onAnimationEnd={(e) => closing && e.target === e.currentTarget && onClosed()}
    >
      <div className="hour-card-head">
        <AppIcon id={app?.id ?? null} name={app?.name} size={20} />
        <span className="hour-card-when">
          {span(start, end)}
          {ms > 0 && ` · ${duration(ms)}`}
        </span>
        <button
          type="button"
          className="hour-card-close"
          aria-label="Close"
          title="Close"
          onClick={() => {
            onClose()
            block()?.focus()
          }}
        >
          <EnterpriseIcon name="close" small />
        </button>
      </div>
      {editor.edit ? (
        <HourEditor e={editor} />
      ) : (
        <>
          <h2 className="hour-card-title">{title}</h2>
          {lede && <p className="hour-card-lede">{lede}</p>}
        </>
      )}
      {h?.from_history && <p className="hour-card-note">The times are when each page was opened; how long it stayed open isn’t known.</p>}
      {parts.length > 1 && (
        <div className="hour-card-split" aria-hidden="true">
          {parts.map((s, i) => (
            <span key={`${s.app.id}|${s.url ?? ''}|${s.title}`} data-part={Math.min(i, 2)} style={{ flexGrow: s.ms }} />
          ))}
        </div>
      )}
      {detail && (detail.sources.length > 0 ? (
        <div className="hour-card-parts">
          {detail.sources.map((s) => (
            <SourceRow key={`${s.app.id}|${s.url ?? ''}|${s.title}`} s={s} date={date} />
          ))}
        </div>
      ) : (
        <p className="hour-card-note">Nothing left in this hour.</p>
      ))}
      {!editor.edit && (
        <div className="hour-card-actions">
          <Button onClick={() => editor.open(title, summary)} disabled={!h}>Edit</Button>
          {detail?.edit_id != null && <Button kind="quiet" loading={editor.busy} onClick={() => void editor.undo(detail.edit_id!)}>Undo edit</Button>}
          <Button kind="quiet" onClick={ask}>Ask about this</Button>
        </div>
      )}
    </div>,
    document.body,
  )
}
