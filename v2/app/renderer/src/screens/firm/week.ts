// Changes to the person's own weeks, kept on this computer until they are saved or discarded: neither another page nor
// closing Daylens loses them, and a save goes on.
import { useSyncExternalStore } from 'react'
import type { MyWeek, WeekLine } from '../../../../shared/firm.ts'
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

let file = ''
/** Brings back what this person hadn't saved when Daylens closed. Signing out reopens it, so one person is all there is. */
function open(memberId: string): void {
  const name = `daylens.timesheets.${memberId}`
  if (!memberId || file === name) return
  file = name
  try {
    for (const [weekStart, draft] of Object.entries(JSON.parse(localStorage.getItem(file) ?? '{}') as Record<string, Draft>)) if (Array.isArray(draft?.lines)) drafts.set(weekStart, draft)
  } catch {}
}

const store = () => {
  if (!file) return
  if (drafts.size) localStorage.setItem(file, JSON.stringify(Object.fromEntries(drafts)))
  else localStorage.removeItem(file)
}

const say = () => {
  seen++
  watching.forEach((fn) => fn())
}
const watch = (fn: () => void) => (watching.add(fn), () => void watching.delete(fn))

/** A week's unsaved changes, and whether they are on their way. */
export const stateOf = (weekStart: string): { draft?: Draft; busy: 'save' | 'send' | null } => ({ draft: drafts.get(weekStart), busy: saving.get(weekStart) ?? null })

/** Whether a week is on its way to the firm. */
export const sending = () => saving.size > 0

export function useDraft(memberId: string, weekStart: string) {
  open(memberId)
  useSyncExternalStore(watch, () => seen)
  return stateOf(weekStart)
}

/** `lines` null discards the changes. A week being saved can't be changed until the server has answered. */
export function edit(week: Pick<MyWeek, 'weekStart' | 'version'>, lines: WeekLine[] | null): void {
  if (saving.has(week.weekStart)) return
  if (lines) drafts.set(week.weekStart, { version: drafts.get(week.weekStart)?.version ?? week.version, lines })
  else drafts.delete(week.weekStart)
  store()
  say()
}

/** Says what went wrong, or null once the saved week is the one shown. */
export async function save(week: Pick<MyWeek, 'weekStart' | 'version' | 'lines'>, submit: boolean): Promise<string | null> {
  const { weekStart } = week
  if (saving.has(weekStart)) return null
  const { version, lines } = drafts.get(weekStart) ?? week
  saving.set(weekStart, submit ? 'send' : 'save')
  say()
  const failed = await change({ change: 'my-week', body: { weekStart, version, submit, lines } })
  saving.delete(weekStart)
  if (!failed) drafts.delete(weekStart)
  store()
  say()
  return failed
}
