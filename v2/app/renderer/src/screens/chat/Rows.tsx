import { useState, type ReactNode } from 'react'
import { Icon } from '../../ui/Icon.tsx'
import { folded } from './words.ts'

/** A boxed list that shows its first `most` rows and folds the rest behind a button at its foot. */
export function Rows({ label, most, rows }: { label: string; most: number; rows: ReactNode[] }) {
  const [open, setOpen] = useState(false)
  const hidden = folded(rows.length, most)
  return (
    <div className="chat-rows">
      <ul aria-label={label}>
        {rows.map((row, i) => (
          <li key={i} data-folded={(!open && i >= rows.length - hidden) || undefined}>
            {row}
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <button type="button" className="chat-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevron-down" size={14} />
          {open ? 'Show less' : `Show ${hidden} more`}
        </button>
      )}
    </div>
  )
}
