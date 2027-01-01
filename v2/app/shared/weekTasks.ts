import type { MyWeek, WeekLine } from './firm.ts'

type Project = MyWeek['projects'][number]

/** A second entry for the same project on the same day needs a distinct task. */
export function weekTasks(project: Project | undefined, day: WeekLine[], current?: WeekLine) {
  const used = day.filter((line) => line !== current && line.projectId === project?.id)
  const tasks = project?.tasks ?? []
  const selected = tasks.find((task) => task.id === current?.taskId)
  const active = tasks.filter((task) => !task.archived)
  const choices = active.filter((task) => !used.some((line) => line.taskId === task.id))
  return {
    canAdd: !used.length || (used.every((line) => line.taskId) && !!choices.length),
    auto: choices.length === 1 ? choices[0]!.id : undefined,
    required: active.length > 0,
    unavailable: !!current?.taskId && (!selected || selected.archived),
    choices,
    selected,
  }
}

/** Seconds recorded for a client and still on no project, once the hours someone entered themselves are taken off. Under half
 * a quarter hour either way is only an entry's rounding. */
export function withoutProject(recorded: number, unassigned: number, entered: number): number {
  const byHand = entered - (recorded - unassigned)
  if (byHand < 450) return unassigned
  return unassigned - byHand < 450 ? 0 : unassigned - byHand
}

const QUARTER = 900

/** A day's recorded time in quarter hours, shared out as the firm does: rounded once, the last quarters to the largest remainders. */
export function quarters(work: { id: string; seconds: number }[]): Map<string, number> {
  const parts = work.map((p) => ({ id: p.id, ms: Math.round(p.seconds * 1000) }))
  const all = parts.reduce((n, p) => n + p.ms, 0)
  const unit = Math.max(QUARTER * 1000, all / 96)
  const shares = parts.map((p) => ({ ...p, whole: Math.floor(p.ms / unit) }))
  let left = Math.min(96, Math.round(all / (QUARTER * 1000))) - shares.reduce((n, p) => n + p.whole, 0)
  shares.sort((a, b) => b.ms - b.whole * unit - (a.ms - a.whole * unit) || a.id.localeCompare(b.id))
  return new Map(shares.map((p) => [p.id, p.whole + (left-- > 0 ? 1 : 0)] as const).filter(([, n]) => n > 0))
}

type Week = Pick<MyWeek, 'projects' | 'tracked' | 'clientTime'>
/** What had been recorded, by day and project or client, when someone last saw all of it on their sheet or took it off. */
export type Seen = Record<string, number>
const key = (date: string, id: string) => `${date} ${id}`
const entered = (lines: WeekLine[]) => lines.reduce((n, l) => n + l.hours * 3600, 0)

/** A day's time on no project, by the client it was for, and how much of each they have since entered themselves. */
function waiting(week: Week, date: string, lines: WeekLine[]) {
  const own = lines.filter((l) => l.date === date && l.projectId)
  const day = week.tracked.find((d) => d.date === date)
  const unassigned = day?.unassignedSeconds ?? 0
  const over = entered(own) - ((day?.seconds ?? 0) - unassigned)
  const clients = (week.clientTime ?? []).filter((c) => c.date === date).map((c) => {
    const theirs = new Set(week.projects.filter((p) => p.clientId === c.clientId).map((p) => p.id))
    const recorded = (day?.projects ?? []).reduce((n, p) => (theirs.has(p.projectId) ? n + p.seconds : n), 0)
    return { id: c.clientId, seconds: c.seconds, entered: Math.min(c.seconds, Math.max(0, entered(own.filter((l) => theirs.has(l.projectId))) - recorded)) }
  })
  const placed = clients.reduce((n, c) => n + c.entered, 0)
  const rest = Math.max(0, unassigned - clients.reduce((n, c) => n + c.seconds, 0))
  return { over, placed, parts: [...clients, { id: '', seconds: rest, entered: Math.min(rest, Math.max(0, over - placed)) }] }
}

/** The seconds they entered past everything the firm has for that day, once what they gave its clients is taken off. */
export function beyondRecorded(week: Week, date: string, lines: WeekLine[]): number {
  const { over, placed } = waiting(week, date, lines)
  return over - placed
}

/** Everything the firm has for the week, to compare a later look with. */
export const allSeen = (week: Week): Seen => Object.fromEntries(week.tracked.flatMap(({ date, projects }) =>
  [...(projects ?? []).map((p) => ({ id: p.projectId, seconds: p.seconds })), ...waiting(week, date, []).parts].map((p) => [key(date, p.id), p.seconds])))

/** Marks one entry's time as seen, so taking the entry off the sheet is the last word on it. */
export const sawLine = (week: Week, line: WeekLine): Seen => {
  const at = key(line.date, line.projectId || line.clientId || '')
  return line.projectId || line.clientId !== undefined ? { [at]: allSeen(week)[at] ?? 0 } : {}
}

/** Recorded work that is on no entry and that they haven't seen, as entries. Time without a project keeps its client and leaves the project to choose. */
export function leftOut(week: Week, lines: WeekLine[], seen: Seen = {}): WeekLine[] {
  return week.tracked.flatMap(({ date, projects = [] }) => {
    const before = (id: string) => seen[key(date, id)] ?? 0
    const own = lines.filter((l) => l.date === date)
    const rounded = quarters(projects.map((p) => ({ id: p.projectId, seconds: p.seconds })))
    const known = projects.flatMap(({ projectId, seconds }): WeekLine[] => {
      const project = week.projects.find((p) => p.id === projectId && p.dates.includes(date))
      const fresh = seconds - before(projectId)
      if (!project || !rounded.has(projectId) || fresh < QUARTER / 2 || own.some((l) => l.projectId === projectId)) return []
      const taskId = weekTasks(project, []).auto
      return [{ date, projectId, ...(taskId && { taskId }), hours: (before(projectId) ? Math.round(fresh / QUARTER) : rounded.get(projectId)!) / 4, description: project.name }]
    })
    const open = waiting(week, date, lines).parts.flatMap((p) => {
      const fresh = p.seconds - Math.max(p.entered, before(p.id))
      return fresh > 0 && (fresh >= QUARTER / 2 || !(p.entered || before(p.id))) ? [{ id: p.id, seconds: fresh }] : []
    })
    const shared = quarters(open)
    return [...known, ...open.filter((p) => shared.has(p.id)).map((p): WeekLine => ({ date, projectId: '', clientId: p.id, hours: shared.get(p.id)! / 4, description: '' }))]
  })
}

/** An entry with its project chosen. Recorded time joins the entry that project already has that day, if it can't have another. */
export function choose(week: Week, lines: WeekLine[], line: WeekLine, projectId: string): WeekLine[] {
  const own = lines.filter((l) => l.date === line.date && l !== line)
  const tasks = weekTasks(week.projects.find((p) => p.id === projectId), own)
  const there = own.find((l) => l.projectId === projectId)
  if (line.clientId !== undefined && there && !tasks.canAdd) return lines.flatMap((l) => (l === line ? [] : l === there ? [{ ...l, hours: l.hours + line.hours }] : [l]))
  const { date, hours, description } = line
  return lines.map((l) => (l === line ? { date, projectId, ...(tasks.auto && { taskId: tasks.auto }), hours, description } : l))
}

/** The line's own client first, and the rest as they were. */
export const clientFirst = <P extends Project>(projects: P[], clientId: string | undefined): P[] =>
  clientId ? [...projects].sort((a, b) => Number(b.clientId === clientId) - Number(a.clientId === clientId)) : projects
