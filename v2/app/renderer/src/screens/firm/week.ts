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

/** Whether a day's entries are still only what was recorded on it. */
function asRecorded(lines: WeekLine[], week: MyWeek, date: string): boolean {
  const own = lines.filter((l) => l.date === date)
  const was = recorded(week, date).filter((p) => p.seconds >= 450)
  return own.length === was.length && was.every((p) => own.some((l) => l.projectId === p.projectId && Math.abs(l.hours - p.seconds / 3600) <= 0.25))
}

/** Gives the firm a day that is still waiting, and adds its work to the week about to be sent.
 *  Says what stops it: the firm can't be reached, or the person changed that day and has to look at what is new. */
export async function bring(week: MyWeek, date: string): Promise<{ week: MyWeek; lines: WeekLine[] } | string> {
  const { weekStart } = week
  saving.set(weekStart, 'send')
  say()
  const r = await act({ a: 'firm_release', date }).catch(() => null)
  const fresh = r?.ok ? await latestWeek(weekStart) : null
  saving.delete(weekStart)
  say()
  if (!fresh) return 'Daylens couldn’t reach your firm. Check your connection and try again.'
  const draft = drafts.get(weekStart)
  // A week never saved or changed is filled in by the firm.
  if (!draft && !week.version) return { week: fresh, lines: fresh.lines }
  const lines = draft?.lines ?? week.lines
  const [before, now] = [week, fresh].map((w) => recorded(w, date).reduce((n, p) => n + p.seconds, 0)) as [number, number]
  if (now - before < 450) return { week: fresh, lines }
  if (!asRecorded(lines, week, date)) return 'There’s more work for today. Check it, then send.'
  const day = week.version ? recorded(fresh, date).flatMap(({ projectId, seconds }): WeekLine[] => {
    const project = fresh.projects.find((p) => p.id === projectId && p.dates.includes(date))
    const hours = Math.min(96, Math.round(seconds / 900)) / 4
    return project && hours ? [{ date, projectId, taskId: weekTasks(project, []).auto, hours, description: project.name }] : []
  }) : fresh.lines.filter((l) => l.date === date)
  const next = [...lines.filter((l) => l.date !== date), ...day]
  edit(fresh, next)
  return { week: fresh, lines: next }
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
