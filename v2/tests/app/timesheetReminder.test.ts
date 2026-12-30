import assert from 'node:assert/strict'
import { test } from 'node:test'
import { daysOf, timesheetReminder } from '../../app/main/timesheetReminder.ts'
import { addDays, firmWeek } from '../../app/renderer/src/lib/format.ts'

const week = { weekStart: '2031-03-17' }

test('Previous week follows the firm when only one clock has reached Monday', () => {
  const now = Date.parse('2027-01-03T22:30:00Z')
  assert.equal(firmWeek('America/New_York', now), '2026-12-28')
  assert.equal(firmWeek('Africa/Kigali', now), '2027-01-04')
  assert.equal(addDays(firmWeek('Africa/Kigali', now), -7), '2026-12-28')
})

test('reminds once of a week that isn’t sent, from the Monday after it', () => {
  assert.equal(timesheetReminder(week, '2031-03-21', []), null)
  assert.equal(timesheetReminder(week, '2031-03-23', []), null)
  const note = timesheetReminder(week, '2031-03-24', [])
  assert.deepEqual(note, { key: '2031-03-17', title: 'Your timesheet isn’t sent yet', body: 'Open your week of 17–23 March to check and send it.' })
  assert.equal(timesheetReminder(week, '2031-03-26', [note!.key]), null)
  assert.equal(timesheetReminder(null, '2031-03-24', []), null)
})

test('the next week starts over, and a week reminded by an earlier version isn’t reminded again', () => {
  assert.equal(timesheetReminder({ weekStart: '2031-03-31' }, '2031-04-07', ['2031-03-17'])!.body, 'Open your week of 31 March – 6 April to check and send it.')
  assert.equal(timesheetReminder(week, '2031-03-24', ['2031-03-17:late']), null)
})

test('a week is its seven days, across a month’s end', () => {
  assert.deepEqual([daysOf('2031-03-31')[0], daysOf('2031-03-31')[1], daysOf('2031-03-31')[6]], ['2031-03-31', '2031-04-01', '2031-04-06'])
})
