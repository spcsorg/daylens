// Changes to the person's own weeks, kept while Daylens is open: another page never loses them, and a save goes on.
import { useEffect, useSyncExternalStore } from 'react'
import { matchesWeek, type MyWeek, type WeekLine } from '../../../../shared/firm.ts'
import { change } from '../../lib/firm.ts'

interface Draft {
  // The week's version the changes were made to.
  version: number
  lines: WeekLine[]
}

const drafts = new Map<string, Draft>()
const saving = new Map<string, 'save' | 'send'>()
const watching = new Set<() => void>()
let seen = 0

const say = () => {
  seen++
  watching.forEach((fn) => fn())
}
const watch = (fn: () => void) => (watching.add(fn), () => void watching.delete(fn))

/** A week's unsaved changes, and whether they are on their way. */
export const stateOf = (weekStart: string): { draft?: Draft; busy: 'save' | 'send' | null } => ({ draft: drafts.get(weekStart), busy: saving.get(weekStart) ?? null })

export function useDraft(week: MyWeek) {
  useSyncExternalStore(watch, () => seen)
  const { draft, busy } = stateOf(week.weekStart)
  // The first confirmation may have been lost too. Only clear edits the firm now has.
  const confirmed = draft && !busy && matchesWeek({ weekStart: week.weekStart, ...draft }, week)
  useEffect(() => {
    if (confirmed && draft === drafts.get(week.weekStart)) edit(week, null)
  }, [confirmed, draft, week])
  return { draft: confirmed ? undefined : draft, busy }
}

/** `lines` null discards the changes. A week being saved can't be changed until the server has answered. */
export function edit(week: Pick<MyWeek, 'weekStart' | 'version'>, lines: WeekLine[] | null): void {
  if (saving.has(week.weekStart)) return
  if (lines) drafts.set(week.weekStart, { version: drafts.get(week.weekStart)?.version ?? week.version, lines })
  else drafts.delete(week.weekStart)
  say()
}

/** Says what went wrong, or null once the saved week is the one shown. */
export async function save(week: Pick<MyWeek, 'weekStart' | 'version' | 'lines'>, submit: boolean): Promise<string | null> {
  const { weekStart } = week
  if (saving.has(weekStart)) return 'Wait for the firm to confirm your changes.'
  const { version, lines } = drafts.get(weekStart) ?? week
  saving.set(weekStart, submit ? 'send' : 'save')
  say()
  const failed = await change({ change: 'my-week', body: { weekStart, version, submit, lines } })
  saving.delete(weekStart)
  if (!failed) drafts.delete(weekStart)
  say()
  return failed
}
