import assert from 'node:assert/strict'
import { test } from 'node:test'
import { beginTurn, corrected, earlierOf } from '../../app/renderer/src/screens/ask/thread.ts'
import type { DayView, HourRow } from '../../app/shared/types.ts'
import { isWorkEdit, proposeWorkEdit, readAssignment } from '../../app/shared/workEdit.ts'

const start = new Date(2031, 4, 7, 10).getTime()
const call: HourRow = {
  start_ms: start, end_ms: start + 3_600_000, current: false, gap: null, from_history: false, recorded_until_ms: null,
  title: 'Design call', summary: 'Reviewed a draft.', edited: false,
  facts: { apps: [{ id: 'meet', name: 'Google Meet', ms: 900_000 }], titles: [] },
}
const day: DayView = { date: '2031-05-07', today: '2031-05-08', hours: [call], total_ms: 900_000, first_day: null }
const add = 'Add Aline from Nyungwe to the 10:00 call'
const assign = 'Assign the 10:00 block to client Nyungwe and project Audit'

test('a participant is added to exactly the displayed call without inventing a surname or changing the hour', () => {
  assert.equal(isWorkEdit(add), true)
  assert.deepEqual(proposeWorkEdit(add, day), {
    start_ms: start, title: call.title, before: call.summary, summary: 'Reviewed a draft.\nAline from Nyungwe joined the call.',
  })
  const generated = proposeWorkEdit(add, { ...day, hours: [{ ...call, summary: 'Client: Pine Works' }] })
  assert.notEqual(typeof generated, 'string')
  if (typeof generated !== 'string') assert.equal(readAssignment(generated.summary), null)
})

test('an explicit assignment replaces the saved first line only and preserves notes', () => {
  const edited = { ...day, hours: [{ ...call, edited: true, summary: 'Client: Pine Works\nReviewed a draft.' }] }
  for (const [question, line] of [
    [assign, 'Client: Nyungwe · Project: Audit'],
    ['Move the 10:00 block to Nyungwe', 'Client: Nyungwe'],
    ['Move the 10 AM hour to project Annual review', 'Project: Annual review'],
    ['Assign 10:00 block to Nyungwe / Audit', 'Client: Nyungwe · Project: Audit'],
  ] as const) {
    assert.equal(isWorkEdit(question), true)
    assert.deepEqual(proposeWorkEdit(question, edited), {
      start_ms: start, title: call.title, before: edited.hours[0]!.summary, summary: line + '\nReviewed a draft.',
    })
  }
  assert.deepEqual(readAssignment('Client: Nyungwe · Project: Audit\nReviewed a draft.'), { client: 'Nyungwe', project: 'Audit' })
  for (const text of ['Worked with Nyungwe', 'Notes\nProject: Audit', 'Client: Nyungwe · Project:', 'Client: Nyungwe · Project: Audit · Project: Fees']) {
    assert.equal(readAssignment(text), null)
  }
})

test('missing, repeated and non-call records or ambiguous requests never produce an edit', () => {
  for (const hours of [[], [call, call], [{ ...call, gap: 'paused' as const }], [{ ...call, from_history: true }],
    [{ ...call, title: 'A draft', facts: { apps: [{ id: 'doc', name: 'Docs', ms: 500 }], titles: [] } }],
    [{ ...call, summary: 'x'.repeat(512) }]]) {
    assert.equal(typeof proposeWorkEdit(add, { ...day, hours }), 'string')
  }
  for (const question of ['Add Aline to the call', 'Add Aline to the 10:30 call', 'Add Aline to the 10:00 or 11:00 call',
    'Move the 11:00 block to Nyungwe', 'Move the 10:00 block to Nyungwe or Pine Works', 'Move the 10:00 block to project']) {
    assert.equal(isWorkEdit(question), true)
    assert.equal(typeof proposeWorkEdit(question, day), 'string')
  }
})

test('local edits keep Undo through correction events and stay out of later questions', () => {
  for (const q of ['What did I do at 10:00?', 'Add up my meeting hours', 'Who joined the call?']) assert.equal(isWorkEdit(q), false)
  const turn = beginTurn([], 1, add)!.next[0]!
  turn.edit = { editId: 23, message: 'Hour updated' }
  const thread = corrected([turn])
  assert.deepEqual(thread, [turn])
  assert.deepEqual(earlierOf(thread), [])
})
