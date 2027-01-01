// The week in a sentence or two, counted from what was recorded. No AI writes it.
import type { MyWeek, WeekLine } from '../../../../shared/firm.ts'
import { withoutProject } from '../../../../shared/weekTasks.ts'
import { duration } from '../../lib/format.ts'

const LEAST = 15 * 60
const NOTABLE = 90 * 60
const time = (seconds: number) => duration(Math.round(seconds / 60) * 60_000)

/** `current`: the week isn't over. Null until there is a quarter of an hour to talk about. */
export function weekSummary(week: Pick<MyWeek, 'projects' | 'tracked'>, current: boolean, lines: WeekLine[] = []): string | null {
  const total = week.tracked.reduce((n, d) => n + d.seconds, 0)
  if (total < LEAST) return null
  const without = week.tracked.reduce((n, d) => n + withoutProject(d.seconds, d.unassignedSeconds, lines.reduce((h, l) => l.date === d.date && l.projectId ? h + l.hours * 3600 : h, 0)), 0)
  // What they've put on projects themselves says more about who it was for than what was recorded.
  const placed = without < week.tracked.reduce((n, d) => n + d.unassignedSeconds, 0)
  const clients = new Map<string, number>()
  for (const { projectId, seconds } of placed ? lines.map((l) => ({ ...l, seconds: l.hours * 3600 })) : week.tracked.flatMap((d) => d.projects ?? [])) {
    const name = week.projects.find((p) => p.id === projectId)?.clientName
    if (name) clients.set(name, (clients.get(name) ?? 0) + seconds)
  }
  const [first, second] = [...clients].filter(([, seconds]) => seconds >= LEAST).sort((a, b) => b[1] - a[1])
  const said = [current ? `Your firm has ${time(total)} from you so far this week.` : `Your firm has ${time(total)} from you for that week.`]
  if (first && first[1] >= total * 0.95) said.push(`${total - first[1] < 60 ? 'All' : 'Nearly all'} of it was for ${first[0]}.`)
  else if (first && first[1] * 2 > total) said.push(`Most of it was for ${first[0]}, ${time(first[1])}${second ? `, then ${second[0]}, ${time(second[1])}` : ''}.`)
  else if (first) said.push(`${first[0]} took the most, ${time(first[1])}${second ? `, then ${second[0]}, ${time(second[1])}` : ''}.`)
  if (without >= NOTABLE) said.push(`${time(without)} has no project yet.`)
  return said.join(' ')
}
