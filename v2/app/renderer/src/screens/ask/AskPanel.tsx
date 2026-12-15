// Ask Daylens as a panel beside the screen you are on (Figma 07 and 12b), sharing the screen's thread, so closing it
// and opening it again carries on the same conversation.
import { Conversation } from './Ask.tsx'
import './askPanel.css'

// The approved icon set's 16px line icons, drawn in the current colour so the send arrow can turn white when it is live.
const SIDEBAR = (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3.33333 2H12.6667C13.403 2 14 2.59695 14 3.33333V12.6667C14 13.403 13.403 14 12.6667 14H3.33333C2.59695 14 2 13.403 2 12.6667V3.33333C2 2.59695 2.59695 2 3.33333 2Z" />
    <path d="M6 2V14" />
  </svg>
)
const ARROW_UP = (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 12.6667V3.33333M12.6667 8L8 3.33333L3.33333 8" />
  </svg>
)

export function AskPanel({ date, onOpenHour, onClose }: { date: string | null; onOpenHour: (start: number) => void; onClose: () => void }) {
  return (
    <aside
      className="ask-panel"
      aria-label="Ask Daylens"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        onClose()
      }}
    >
      <header className="ask-panel-head">
        <h2 className="ask-panel-title">Ask Daylens</h2>
        <button type="button" className="ask-panel-close" aria-label="Close Ask Daylens" title="Close Ask Daylens" onClick={onClose}>
          {SIDEBAR}
        </button>
      </header>
      <Conversation editDate={date} onOpenHour={onOpenHour} suggestionCount={2} sendIcon={ARROW_UP} />
    </aside>
  )
}
