// The employee's week in plain words: what it adds up to, who it was for, and what still needs a project.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workWeek } from '../../app/renderer/src/lib/format.ts'
import { weekSummary } from '../../app/renderer/src/screens/firm/summary.ts'
import { withoutProject } from '../../app/shared/weekTasks.ts'

const H = 3600
const project = (id: string, clientName: string) => ({ id, name: 'Books', clientName, billable: true, dates: [] })
const projects = [project('tea', 'Akagera Tea'), project('tea2', 'Akagera Tea'), project('hotel', 'Umucyo Hotels'), project('tours', 'Virunga Tours')]
const day = (date: string, times: Record<string, number>, unassigned = 0) => ({
  date, seconds: (Object.values(times).reduce((a, b) => a + b, 0) + unassigned) * H, unassignedSeconds: unassigned * H,
  projects: Object.entries(times).map(([projectId, hours]) => ({ projectId, seconds: hours * H })),
})

test('a week says how long, who for, and what still has no project', () => {
  const say = (tracked: ReturnType<typeof day>[], current = false) => weekSummary({ projects, tracked }, current)
  assert.equal(say([day('2031-03-03', { tea: 5, hotel: 1 }), day('2031-03-04', { tea2: 4.5, tours: 0.1 })], true),
    'Your firm has 10h 36m from you so far this week. Most of it was for Akagera Tea, 9h 30m, then Umucyo Hotels, 1h.')
  assert.equal(say([day('2031-03-03', { tea: 3, hotel: 2.5, tours: 2 })]), 'Your firm has 7h 30m from you for that week. Akagera Tea took the most, 3h, then Umucyo Hotels, 2h 30m.')
  assert.equal(say([day('2031-03-03', { tea: 8 })]), 'Your firm has 8h from you for that week. All of it was for Akagera Tea.')
  assert.equal(say([day('2031-03-03', { tea: 38 }, 2)]), 'Your firm has 40h from you for that week. Nearly all of it was for Akagera Tea. 2h has no project yet.')
  assert.equal(say([day('2031-03-03', { tea: 4 }, 2)]), 'Your firm has 6h from you for that week. Most of it was for Akagera Tea, 4h. 2h has no project yet.')
  assert.equal(say([day('2031-03-03', {}, 3)]), 'Your firm has 3h from you for that week. 3h has no project yet.')
  assert.equal(say([day('2031-03-03', { gone: 3 })]), 'Your firm has 3h from you for that week.', 'a project they no longer have isn’t named')
  assert.equal(say([day('2031-03-03', { tea: 0.1 })]), null)
  assert.equal(say([{ date: '2031-03-03', seconds: 2 * H, unassignedSeconds: 0 } as ReturnType<typeof day>]), 'Your firm has 2h from you for that week.', 'an older server says nothing of projects')
})

test('time stops counting as without a project once they enter it', () => {
  const line = (date: string, projectId: string, hours: number) => ({ date, projectId, hours, description: '' })
  const week = { projects, tracked: [day('2031-03-03', { tea: 3.5 }, 4.5), day('2031-03-04', {}, 7.67)] }
  const filled = line('2031-03-03', 'tea', 3.5)
  assert.match(weekSummary(week, false, [filled])!, /12h 10m has no project yet\.$/)
  assert.match(weekSummary(week, false, [filled, line('2031-03-03', 'hotel', 4.5)])!, /7h 40m has no project yet\.$/)
  assert.doesNotMatch(weekSummary(week, false, [filled, line('2031-03-03', 'hotel', 4.5), line('2031-03-04', 'hotel', 7.75)])!, /no project/)

  assert.equal(weekSummary(week, false, [filled, line('2031-03-03', 'hotel', 4.5), line('2031-03-04', 'hotel', 7.75)]),
    'Your firm has 15h 40m from you for that week. Most of it was for Umucyo Hotels, 12h 15m, then Akagera Tea, 3h 30m.', 'the client they entered most for is named')

  assert.equal(withoutProject(8 * H, 300, 7.75 * H), 300, 'five minutes nobody has entered still show')
  assert.equal(withoutProject(8 * H, 4.5 * H, 6 * H), 2 * H)
  assert.equal(withoutProject(2 * H, 0, 5 * H), 0)
})

test("the firm's latest week ends at yesterday, so a Monday shows last week", () => {
  const at = (day: string) => Date.parse(`${day}T09:00:00+02:00`)
  assert.equal(workWeek('Africa/Kigali', at('2027-01-01')), '2026-12-28')
  assert.equal(workWeek('Africa/Kigali', at('2027-01-04')), '2026-12-28')
  assert.equal(workWeek('Africa/Kigali', at('2027-01-05')), '2027-01-04')
})
