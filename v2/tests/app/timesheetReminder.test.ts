import assert from 'node:assert/strict'
import { test } from 'node:test'
import { timesheetReminder } from '../../app/main/timesheetReminder.ts'

const zone = 'Africa/Kigali'
const week = { weekStart: '2031-03-17', dueMs: Date.parse('2031-03-21T16:00:00Z') } // Friday 6:00 PM in Kigali.
const HOUR = 3_600_000

test('reminds once as the deadline nears and once when it passes, never twice for the same week', () => {
  const soon = timesheetReminder(week, week.dueMs - 20 * HOUR, [], zone)
  assert.deepEqual(soon, { key: '2031-03-17:soon', title: 'Your timesheet is due tomorrow at 6:00 PM', body: 'Your week of 17–23 March isn’t sent yet.' })
  assert.equal(timesheetReminder(week, week.dueMs - HOUR, [soon!.key], zone), null)
  assert.equal(timesheetReminder(week, week.dueMs - HOUR, [], zone)!.title, 'Your timesheet is due today at 6:00 PM')

  const late = timesheetReminder(week, week.dueMs + HOUR, [soon!.key], zone)
  assert.deepEqual(late, { key: '2031-03-17:late', title: 'Your timesheet is late', body: 'Your week of 17–23 March was due Friday at 6:00 PM.' })
  assert.equal(timesheetReminder(week, week.dueMs + 30 * HOUR, [soon!.key, late!.key], zone), null)
  assert.equal(timesheetReminder(null, week.dueMs + HOUR, [], zone), null)
})

test('a week first seen after its deadline gets only the late reminder, and the next week starts over', () => {
  assert.equal(timesheetReminder(week, week.dueMs + HOUR, [], zone)!.key, '2031-03-17:late')
  const next = { weekStart: '2031-03-31', dueMs: Date.parse('2031-04-04T16:00:00Z') }
  assert.deepEqual(timesheetReminder(next, next.dueMs - 2 * HOUR, ['2031-03-17:late'], zone), {
    key: '2031-03-31:soon', title: 'Your timesheet is due today at 6:00 PM', body: 'Your week of 31 March – 6 April isn’t sent yet.',
  })
})

test('a week reminded before another week came up is still not reminded again', () => {
  const shown = ['2031-03-24:soon', '2031-03-17:late']
  assert.equal(timesheetReminder({ weekStart: '2031-03-24', dueMs: Date.parse('2031-03-28T16:00:00Z') }, Date.parse('2031-03-28T15:00:00Z'), shown, zone), null)
})
