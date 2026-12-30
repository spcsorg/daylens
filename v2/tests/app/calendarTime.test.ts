import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adjust, downtimeNotice, emptyDayText, lanes, replaceTime, STEP } from '../../app/renderer/src/screens/today/calendarTime.ts'
import type { SessionView } from '../../app/shared/sessions.ts'

const date = '2031-02-10'
const midnight = Date.parse(`${date}T00:00:00`)
const now = midnight + 180 * STEP

const downtime = { token: 'sample', uncertain: false, start_ms: Date.parse('2031-02-07T19:26:00'), end_ms: Date.parse('2031-02-11T20:48:00') }

test('the notice names both ends in local time and stays dismissed until another gap', () => {
  const today = '2031-02-11'
  assert.deepEqual(downtimeNotice(downtime, today, null, false), {
    text: 'Daylens wasn’t running from Friday 7:26 PM to today 8:48 PM.',
    action: 'Open at login', request: { a: 'login_item', on: true },
  })
  assert.equal(downtimeNotice(downtime, '2031-02-12', null, false)?.text, 'Daylens wasn’t running from Friday 7:26 PM to Tuesday 8:48 PM.')
  assert.equal(downtimeNotice(downtime, today, downtime.token, false), null)
  assert.ok(downtimeNotice(downtime, today, 'prior', false))
  assert.match(downtimeNotice({ ...downtime, uncertain: true }, today, null, false)!.text, /at least/)
})

test('every login setting gets the line, and the action names what it opens', () => {
  const at = (login: boolean | 'approval' | null) => downtimeNotice(downtime, '2031-02-11', null, login)
  const text = 'Daylens wasn’t running from Friday 7:26 PM to today 8:48 PM.'
  assert.deepEqual(at(true), { text })
  assert.deepEqual(at(false), { text, action: 'Open at login', request: { a: 'login_item', on: true } })
  assert.deepEqual(at('approval'), { text, action: 'Open Login Items', request: { a: 'open_login_items' } })
  assert.deepEqual(at(null), { text })
})

test('only an empty missed day replaces Nothing recorded', () => {
  const day = { date, today: '2031-02-11', sessions: [], total_ms: 0, downtime }
  assert.equal(emptyDayText(day), 'Daylens wasn’t running')
  assert.equal(emptyDayText({ ...day, downtime: null }), 'Nothing recorded')
  assert.equal(emptyDayText({ ...day, date: day.today }), 'Nothing recorded yet')
  assert.equal(emptyDayText({ ...day, total_ms: STEP }), 'No sessions on this day')
})

const s: SessionView = {
  start_ms: midnight + 96 * STEP,
  end_ms: midnight + 108 * STEP,
  current: false, ms: 9 * STEP, title: 'Reading', summary: null, edited: false, hour_ms: null, work: [], places: [],
}

test('a move preserves the elapsed interval, neither edge crosses the other, midnight or now', () => {
  assert.deepEqual(adjust(s, 'move', -130, date, now), { start_ms: midnight, end_ms: midnight + 12 * STEP })
  assert.deepEqual(adjust(s, 'move', 120, date, now), { start_ms: now - 12 * STEP, end_ms: now })
  assert.equal(adjust(s, 'move', 0, '2031-02-11', now), null)
  assert.equal(adjust(s, 'start', 100, date, now)?.start_ms, s.end_ms - STEP)
  assert.equal(adjust(s, 'end', -100, date, now)?.end_ms, s.start_ms + STEP)
})

test('a second adjustment still restores the original time', () => {
  const first = replaceTime([], s, adjust(s, 'move', 6, date, now)!)
  const moved = { ...s, ...first[0]! }
  const next = replaceTime(first, moved, adjust(moved, 'start', 1, date, now)!)
  assert.equal(next.length, 1)
  assert.equal(next[0]!.recorded.start_ms, s.start_ms)
  assert.deepEqual(replaceTime(next, { ...s, ...next[0]! }, moved.recorded), [])
})

test('overlapping sessions share the width until the last overlap ends', () => {
  const intervals = [[2, 8], [2, 6], [5, 9], [6, 7], [9, 11]] as const
  assert.deepEqual(lanes(intervals.map(([start_ms, end_ms]) => ({ start_ms, end_ms }))), [
    { index: 0, count: 3 }, { index: 1, count: 3 }, { index: 2, count: 3 }, { index: 1, count: 3 }, { index: 0, count: 1 },
  ])
})

test('a session shorter than one step never grows when an edge is held still or pushed inward', () => {
  const short = { start_ms: midnight + 96 * STEP, end_ms: midnight + 96 * STEP + 2 * 60_000 }
  assert.deepEqual(adjust(short, 'start', 0, date, now), short)
  assert.deepEqual(adjust(short, 'end', 0, date, now), short)
  assert.deepEqual(adjust(short, 'start', 1, date, now), short)
  assert.deepEqual(adjust(short, 'end', -1, date, now), short)
})
