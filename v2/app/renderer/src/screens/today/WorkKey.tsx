import type { Work } from '../../../../shared/sessions.ts'
import { useContext } from 'react'
import { CalendarContext } from './SessionGesture.tsx'
import { duration } from '../../lib/format.ts'

const SHOWN = 6

/** What the week's or month's colours stand for, most time first. */
export function WorkKey({ work }: { work: readonly Work[] }) {
  const { selected, select } = useContext(CalendarContext)!
  return (
    <div className="work-key">
      {work
        .filter((w) => w.color > 0)
        .slice(0, SHOWN)
        .map((w) => (
          <button type="button" key={w.key} data-project={w.color} aria-pressed={selected === w.key} onClick={() => select(selected === w.key ? null : w.key)}>
            <span className="project-dot" />
            {w.name}
            <b>{duration(w.ms)}</b>
          </button>
        ))}
    </div>
  )
}
