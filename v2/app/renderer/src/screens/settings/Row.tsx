import { useId, useState, type ReactNode } from 'react'
import { Icon } from '../../ui/Icon.tsx'

/** A setting: what it is, a line on what it does or its state, and its control on the right. */
export function Row({ label, detail, value, children }: { label: string; detail?: string; value?: string; children?: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-label">{label}</span>
        {detail && <span className="settings-row-detail">{detail}</span>}
      </div>
      {value && <span className="settings-row-value">{value}</span>}
      {children}
    </div>
  )
}

/** A card of settings that belong together, titled when the tab holds more than one kind. */
export function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section>
      {title && <h2 className="settings-heading">{title}</h2>}
      <div className="settings-group">{children}</div>
    </section>
  )
}

/** A quiet row that opens in place onto a log, so records stay a click away without filling the tab. */
export function Disclosure({ label, count, children }: { label: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const body = useId()
  return (
    <div className="settings-disclosure" data-open={open}>
      <button type="button" className="settings-row settings-disclosure-row" aria-expanded={open} aria-controls={body} onClick={() => setOpen((o) => !o)}>
        <span className="settings-row-label">{label}</span>
        {count !== undefined && <span className="settings-row-value">{count}</span>}
        <Icon name="chevron-right" className="settings-chevron" />
      </button>
      <div className="settings-disclosure-body" id={body} inert={!open}>
        <div>{children}</div>
      </div>
    </div>
  )
}
