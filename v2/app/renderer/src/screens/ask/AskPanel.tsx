// Ask Daylens as a panel beside the screen you are on (Figma 07 and 12b), sharing the screen's thread, so closing it
// and opening it again carries on the same conversation. It grows out of the window's right edge, drags wider or
// narrower by its left edge, and on a narrow window floats over the screen, which dims behind it.
import type { PointerEvent as ReactPointerEvent } from 'react'
import { Conversation } from './Ask.tsx'
import './askPanel.css'

const ARROW_UP = (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 12.6667V3.33333M12.6667 8L8 3.33333L3.33333 8" />
  </svg>
)
const CLOSE = (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5" />
  </svg>
)

type Edge = { width: number; dragging: boolean; onResize: (e: ReactPointerEvent<HTMLElement>) => void; onReset: () => void }

export function AskPanel({ date, onOpenHour, draft, onClose, closing, overlay, edge }: { date: string | null; onOpenHour: (start: number) => void; draft: { text: string; n: number } | null; onClose: () => void; closing: boolean; overlay: boolean; edge: Edge }) {
  return (
    <>
      {overlay && <div className="ask-scrim" data-closing={closing || undefined} onClick={onClose} />}
      <div className="ask-dock" data-closing={closing || undefined} data-overlay={overlay || undefined} data-dragging={edge.dragging || undefined} style={{ width: edge.width }}>
        <aside
          className="ask-panel"
          aria-label="Ask Daylens"
          inert={closing}
          style={{ width: edge.width }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.stopPropagation()
            onClose()
          }}
        >
          <span className="pane-edge ask-edge" role="separator" aria-orientation="vertical" aria-label="Resize Ask Daylens" data-active={edge.dragging || undefined} onPointerDown={edge.onResize} onDoubleClick={edge.onReset} />
          <header className="ask-panel-head">
            <h2 className="ask-panel-title">Ask Daylens</h2>
            <button type="button" className="ask-panel-close" aria-label="Close Ask Daylens" title="Close Ask Daylens" onClick={onClose}>
              {CLOSE}
            </button>
          </header>
          <Conversation editDate={date} onOpenHour={onOpenHour} draft={draft} suggestionCount={2} sendIcon={ARROW_UP} placeholder="Ask about any day" />
        </aside>
      </div>
    </>
  )
}
