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

const recorded = (week: MyWeek, date: string) => week.tracked.find((d) => d.date === date)?.projects ?? []

/** A day's recorded work as the entries it makes. */
const entries = (week: MyWeek, date: string) => recorded(week, date).flatMap(({ projectId, seconds }): WeekLine[] => {
  const project = week.projects.find((p) => p.id === projectId && p.dates.includes(date))
  const hours = Math.min(96, Math.round(seconds / 900)) / 4
  return project && hours ? [{ date, projectId, taskId: weekTasks(project, []).auto, hours, description: project.name }] : []
})

/** Whether the person has left a day's entries exactly as they were recorded: any change of theirs is never written over. */
function asRecorded(lines: WeekLine[], week: MyWeek, date: string): boolean {
  const own = lines.filter((l) => l.date === date)
  const was = entries(week, date)
  const named = (l: WeekLine) => week.projects.find((p) => p.id === l.projectId)?.tasks?.find((t) => t.id === l.taskId)?.name
  return own.length === was.length && was.every((w) => own.some((l) => l.projectId === w.projectId && l.hours === w.hours && (l.taskId ?? null) === (w.taskId ?? null) && [w.description, named(l)].includes(l.description.trim())))
}

// Days the firm has been given that the week on screen hasn't taken in, with that week as it was: the answer never came.
const owed = new Map<string, { week: MyWeek; dates: string[] }>()

/** Gives the firm the days still waiting, and adds their work to the week about to be sent.
 *  Says what stops it: the firm can't be reached, or the person changed one of those days and has to look at what is new. */
export async function bring(week: MyWeek, waiting: string[]): Promise<{ week: MyWeek; lines: WeekLine[] } | string> {
  const { weekStart } = week
  const before = owed.get(weekStart) ?? { week, dates: [] }
  const dates = [...new Set([...before.dates, ...waiting])]
  if (!dates.length) return { week, lines: drafts.get(weekStart)?.lines ?? week.lines }
  saving.set(weekStart, 'send')
  say()
  let sent = true
  for (const date of waiting) {
    const r = await act({ a: 'firm_release', date }).catch(() => null)
    if (!r?.ok) {
      sent = false
      break
    }
    before.dates = [...new Set([...before.dates, date])]
    owed.set(weekStart, before)
  }
  const fresh = sent ? await latestWeek(weekStart) : null
  saving.delete(weekStart)
  say()
  if (!fresh) return 'Daylens couldn’t reach your firm. Check your connection and try again.'
  owed.delete(weekStart)
  const draft = drafts.get(weekStart)
  // A week never saved or changed is filled in by the firm.
  if (!draft && !week.version) return { week: fresh, lines: fresh.lines }
  let lines = draft?.lines ?? week.lines
  let changed = false
  let added = false
  for (const date of dates) {
    const [was, now] = [before.week, fresh].map((w) => recorded(w, date).reduce((n, p) => n + p.seconds, 0)) as [number, number]
    if (now - was < 450) continue
    if (!asRecorded(lines, before.week, date)) {
      changed = true
      continue
    }
    lines = [...lines.filter((l) => l.date !== date), ...(week.version ? entries(fresh, date) : fresh.lines.filter((l) => l.date === date))]
    added = true
  }
  if (added) edit(fresh, lines)
  return changed ? 'There’s more work for today. Check it, then send.' : { week: fresh, lines }
}

/** Says what went wrong, or null once the saved week is the one shown. */
export async function save(week: MyWeek, submit: boolean): Promise<string | null> {
  const { weekStart } = week
  if (saving.has(weekStart)) return null
  saving.set(weekStart, submit ? 'send' : 'save')
  say()
  const { version, lines } = drafts.get(weekStart) ?? week
  const failed = await change({ change: 'my-week', body: { weekStart, version, submit, lines } })
  saving.delete(weekStart)
  if (!failed) {
    drafts.delete(weekStart)
    void persist(weekStart)
  }
  say()
  return failed
}
