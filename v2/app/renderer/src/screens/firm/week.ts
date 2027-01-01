// Changes to the person's own weeks, encrypted in the member’s own folder until saved or discarded.
import { useEffect, useSyncExternalStore } from 'react'
import type { MyWeek, WeekDraft as Draft, WeekLine } from '../../../../shared/firm.ts'
import { act } from '../../lib/api.ts'
import { weekTasks } from '../../../../shared/weekTasks.ts'
import { change, confirmed, latestWeek } from '../../lib/firm.ts'

const opened = new Set<string>()
const trouble = new Set<string>()
const unreadable = new Set<string>()
let serial = 0
const writing = new Map<string, number>()

async function persist(weekStart: string) {
  if (!opened.has(weekStart) || unreadable.has(weekStart)) return
  const revision = ++serial
  writing.set(weekStart, revision)
  const reply = await act({ a: 'firm_draft', weekStart, draft: drafts.get(weekStart) ?? null }).catch(() => null)
  if (writing.get(weekStart) !== revision) return
  writing.delete(weekStart)
  if (reply?.ok) trouble.delete(weekStart)
  else trouble.add(weekStart)
  say()
}

const drafts = new Map<string, Draft>()
const saving = new Map<string, 'save' | 'send'>()
export const sending = () => saving.size > 0 || writing.size > 0 || trouble.size > 0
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
  const { weekStart } = week
  useSyncExternalStore(watch, () => seen)
  useEffect(() => {
    if (opened.has(weekStart)) return
    let active = true
    void act({ a: 'firm_draft', weekStart }).catch(() => null).then((reply) => {
      if (!active || opened.has(weekStart)) return
      if (!reply?.ok) {
        trouble.add(weekStart)
        unreadable.add(weekStart)
      }
      else if (reply.result && !drafts.has(weekStart)) drafts.set(weekStart, reply.result as Draft)
      opened.add(weekStart)
      say()
    })
    return () => { active = false }
  }, [weekStart])
  const { draft, busy } = stateOf(weekStart)
  useEffect(() => {
    if (!busy && draft && drafts.get(weekStart) === draft && confirmed(week, draft)) edit(week, null)
  }, [draft, busy, week, weekStart])
  return { draft, busy, writing: writing.has(weekStart), ready: opened.has(weekStart), storageError: trouble.has(weekStart) }
}

/** `lines` null discards the changes. A week being saved can't be changed until the server has answered. */
export function edit(week: Pick<MyWeek, 'weekStart' | 'version'>, lines: WeekLine[] | null, rebase = false): void {
  if (saving.has(week.weekStart)) return
  if (lines) drafts.set(week.weekStart, { version: rebase ? week.version : drafts.get(week.weekStart)?.version ?? week.version, lines })
  else drafts.delete(week.weekStart)
  void persist(week.weekStart)
  say()
}

/** A day's entries with what the firm has just been given of it. An entry already there stays as it is. */
function withDay(lines: WeekLine[], week: MyWeek, date: string): WeekLine[] {
  const own = lines.filter((l) => l.date === date)
  const more = week.tracked.find((d) => d.date === date)?.projects?.flatMap(({ projectId, seconds }): WeekLine[] => {
    const project = week.projects.find((p) => p.id === projectId && p.dates.includes(date))
    const quarters = Math.min(96, Math.round(seconds / 900))
    if (!project || !quarters || own.some((l) => l.projectId === projectId)) return []
    return [{ date, projectId, taskId: weekTasks(project, own).auto, hours: quarters / 4, description: project.name }]
  }) ?? []
  return [...lines, ...more]
}

/** Says what went wrong, or null once the saved week is the one shown. `waits` is a day whose work the firm hasn't been given yet: it goes first. */
export async function save(week: MyWeek, submit: boolean, waits?: string): Promise<string | null> {
  const { weekStart } = week
  if (saving.has(weekStart)) return null
  saving.set(weekStart, submit ? 'send' : 'save')
  say()
  let { version, lines } = drafts.get(weekStart) ?? week
  if (waits) {
    const r = await act({ a: 'firm_release', date: waits }).catch(() => null)
    const fresh = r?.ok ? await latestWeek(weekStart) : null
    if (!fresh) {
      saving.delete(weekStart)
      say()
      return 'Daylens couldn’t reach your firm. Check your connection and try again.'
    }
    // A week never saved is still filled in by the firm.
    if (drafts.has(weekStart) || week.version) lines = withDay(lines, fresh, waits)
    else ({ version, lines } = fresh)
  }
  const failed = await change({ change: 'my-week', body: { weekStart, version, submit, lines } })
  saving.delete(weekStart)
  if (!failed) {
    drafts.delete(weekStart)
    void persist(weekStart)
  }
  say()
  return failed
}
