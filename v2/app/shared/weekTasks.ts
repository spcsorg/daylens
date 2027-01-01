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
