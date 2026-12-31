// The employee's week in plain words: what it adds up to, who it was for, and what still needs a project.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { weekSummary } from '../../app/renderer/src/screens/firm/summary.ts'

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
    'You’ve worked 10h 36m so far this week. Most of it was for Akagera Tea, 9h 30m, then Umucyo Hotels, 1h.')
  assert.equal(say([day('2031-03-03', { tea: 3, hotel: 2.5, tours: 2 })]), 'You worked 7h 30m that week. Akagera Tea took the most, 3h, then Umucyo Hotels, 2h 30m.')
  assert.equal(say([day('2031-03-03', { tea: 8 })]), 'You worked 8h that week. All of it was for Akagera Tea.')
  assert.equal(say([day('2031-03-03', { tea: 38 }, 2)]), 'You worked 40h that week. Nearly all of it was for Akagera Tea. 2h has no project yet.')
  assert.equal(say([day('2031-03-03', { tea: 4 }, 2)]), 'You worked 6h that week. Most of it was for Akagera Tea, 4h. 2h has no project yet.')
  assert.equal(say([day('2031-03-03', {}, 3)]), 'You worked 3h that week. 3h has no project yet.')
  assert.equal(say([day('2031-03-03', { gone: 3 })]), 'You worked 3h that week.', 'a project they no longer have isn’t named')
  assert.equal(say([day('2031-03-03', { tea: 0.1 })]), null)
  assert.equal(say([{ date: '2031-03-03', seconds: 2 * H, unassignedSeconds: 0 } as ReturnType<typeof day>]), 'You worked 2h that week.', 'an older server says nothing of projects')
})
