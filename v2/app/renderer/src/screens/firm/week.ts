// Changes to the person's own weeks, encrypted in the member’s own folder until saved or discarded.
import { useEffect, useSyncExternalStore } from 'react'
import type { KeptWeek, MyWeek, WeekDraft as Draft, WeekLine } from '../../../../shared/firm.ts'
import { act } from '../../lib/api.ts'
import { allSeen, bringIn, leftOut, quarters as share, sawEdit, sawLine, sawProjects, weekTasks, type Seen } from '../../../../shared/weekTasks.ts'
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
  const reply = await act({ a: 'firm_draft', weekStart, draft: drafts.has(weekStart) || seen.has(weekStart) ? { ...drafts.get(weekStart), seen: seen.get(weekStart) } : null }).catch(() => null)
  if (writing.get(weekStart) !== revision) return
  writing.delete(weekStart)
  if (reply?.ok) trouble.delete(weekStart)
  else trouble.add(weekStart)
  say()
}

const drafts = new Map<string, Draft>()
// What they have already seen of each week's recorded work, so nothing they took off comes back.
const seen = new Map<string, Seen>()
// The same from before the unsaved changes to a saved week, for when those are discarded.
const kept = new Map<string, Seen | undefined>()
const began = (weekStart: string) => {
  if (!drafts.has(weekStart) && !kept.has(weekStart)) kept.set(weekStart, seen.get(weekStart))
}
const saving = new Map<string, 'save' | 'send'>()
export const sending = () => saving.size > 0 || writing.size > 0 || trouble.size > 0
const watching = new Set<() => void>()
let told = 0

const say = () => {
  told++
  watching.forEach((fn) => fn())
}
const watch = (fn: () => void) => (watching.add(fn), () => void watching.delete(fn))

/** A week's unsaved changes, and whether they are on their way. */
export const stateOf = (weekStart: string): { draft?: Draft; busy: 'save' | 'send' | null } => ({ draft: drafts.get(weekStart), busy: saving.get(weekStart) ?? null })

export function useDraft(week: MyWeek) {
  const { weekStart } = week
  useSyncExternalStore(watch, () => told)
  useEffect(() => {
    if (opened.has(weekStart)) return
    let active = true
    void act({ a: 'firm_draft', weekStart }).catch(() => null).then((reply) => {
      if (!active || opened.has(weekStart)) return
      if (!reply?.ok) {
        trouble.add(weekStart)
        unreadable.add(weekStart)
      }
      else if (reply.result && !drafts.has(weekStart)) {
        const { seen: before, version, lines } = reply.result as KeptWeek
        if (version !== undefined && lines) drafts.set(weekStart, { version, lines })
        if (before) seen.set(weekStart, before)
      }
      opened.add(weekStart)
      say()
    })
    return () => { active = false }
  }, [weekStart])
  const { draft, busy } = stateOf(weekStart)
  useEffect(() => {
    if (!busy && draft && drafts.get(weekStart) === draft && confirmed(week, draft)) {
      drafts.delete(weekStart)
      kept.delete(weekStart)
      void persist(weekStart)
      say()
    }
  }, [draft, busy, week, weekStart])
  return { draft, busy, writing: writing.has(weekStart), ready: opened.has(weekStart), storageError: trouble.has(weekStart) }
}

/** `lines` null discards the changes. A week being saved can't be changed until the server has answered. */
export function edit(week: MyWeek, lines: WeekLine[] | null, rebase = false): void {
  if (saving.has(week.weekStart)) return
  began(week.weekStart)
  if (lines && week.tracked) {
    seen.set(week.weekStart, sawEdit(week, drafts.get(week.weekStart)?.lines ?? week.lines, lines, seen.get(week.weekStart) ?? {}))
  }
  if (lines) drafts.set(week.weekStart, { version: rebase ? week.version : drafts.get(week.weekStart)?.version ?? week.version, lines })
  else {
    drafts.delete(week.weekStart)
    const was = week.version ? kept.get(week.weekStart) : undefined
    if (was) seen.set(week.weekStart, was)
    else seen.delete(week.weekStart)
    kept.delete(week.weekStart)
  }
  void persist(week.weekStart)
  say()
}

const recorded = (week: MyWeek, date: string) => week.tracked.find((d) => d.date === date)?.projects ?? []

/** A day's recorded work in quarter hours. */
const quarters = (week: MyWeek, date: string) => share(recorded(week, date).map((p) => ({ id: p.projectId, seconds: p.seconds })))

/** Takes an entry off the week for good: what was recorded for it isn't asked about again. */
export function remove(week: MyWeek, lines: WeekLine[], line: WeekLine): void {
  if (saving.has(week.weekStart)) return
  began(week.weekStart)
  const off = { ...seen.get(week.weekStart), ...sawLine(week, line) }
  const next = lines.filter((l) => l !== line)
  seen.set(week.weekStart, off)
  edit(week, next.length || week.lines.length ? next : null)
  // Taking off the only entry leaves no draft, but what they took off still stays off.
  if (drafts.has(week.weekStart)) return
  seen.set(week.weekStart, off)
  void persist(week.weekStart)
}

/** Puts recorded work the sheet doesn't hold onto it, once, and returns those entries: a week never goes without it unseen. */
export function bringOut(week: MyWeek, lines: WeekLine[]): WeekLine[] {
  const { lines: next, more } = bringIn(week, lines, seen.get(week.weekStart) ?? {})
  began(week.weekStart)
  seen.set(week.weekStart, allSeen(week, lines))
  if (more.length) edit(week, next)
  return more
}

/** Whether the week has recorded work to send, on an entry or still to go on one. */
export const sendable = (week: MyWeek, lines: WeekLine[]): boolean => lines.length > 0 || leftOut(week, lines, seen.get(week.weekStart)).length > 0

/** A day's recorded work as the entries it makes. */
const entries = (week: MyWeek, date: string) => [...quarters(week, date)].flatMap(([projectId, n]): WeekLine[] => {
  const project = week.projects.find((p) => p.id === projectId && p.dates.includes(date))
  return project ? [{ date, projectId, taskId: weekTasks(project, []).auto, hours: n / 4, description: project.name }] : []
})

/** Whether the person has left a day's hours as they were recorded, one entry for each project: theirs are never written over. */
function asRecorded(lines: WeekLine[], week: MyWeek, date: string): boolean {
  const own = lines.filter((l) => l.date === date)
  const was = quarters(week, date)
  return own.length === was.size && new Set(own.map((l) => l.projectId)).size === was.size && own.every((l) => l.hours * 4 === was.get(l.projectId))
}

/** A day's entries with the hours the firm has now. What the person chose and wrote on each stays. */
function topUp(lines: WeekLine[], week: MyWeek, date: string): WeekLine[] {
  const now = quarters(week, date)
  const own = lines.map((l) => (l.date === date ? { ...l, hours: (now.get(l.projectId) ?? l.hours * 4) / 4 } : l))
  const fresh = week.version ? entries(week, date) : week.lines.filter((l) => l.date === date)
  return [...own, ...fresh.filter((l) => !own.some((x) => x.date === date && x.projectId === l.projectId))]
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
  if (!draft && !week.version) {
    seen.set(weekStart, { ...seen.get(weekStart), ...sawProjects(fresh, fresh.lines) })
    return { week: fresh, lines: fresh.lines }
  }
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
    lines = topUp(lines, fresh, date)
    added = true
  }
  if (added) edit(fresh, lines)
  // Told about it here, so it isn't said again.
  if (changed) seen.set(weekStart, { ...seen.get(weekStart), ...sawProjects(fresh, lines.filter((l) => dates.includes(l.date))) })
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
    kept.delete(weekStart)
    // If the week comes back, they're asked about all but the hours that went with it.
    if (submit && week.tracked) seen.set(weekStart, sawProjects(week, lines))
    void persist(weekStart)
  }
  say()
  return failed
}
