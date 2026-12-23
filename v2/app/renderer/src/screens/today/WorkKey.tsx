import type { Work } from '../../../../shared/sessions.ts'
import { duration } from '../../lib/format.ts'

const SHOWN = 6

/** What the week's or month's colours stand for, most time first. */
export function WorkKey({ work }: { work: readonly Work[] }) {
  return (
    <div className="work-key">
      {work
        .filter((w) => w.color > 0)
        .slice(0, SHOWN)
        .map((w) => (
          <span key={w.key} data-project={w.color}>
            <span className="project-dot" />
            {w.name}
            <b>{duration(w.ms)}</b>
          </span>
        ))}
    </div>
  )
}
