import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readAssignment } from '../../app/shared/workEdit.ts'

test('only the first line of a saved summary, written exactly, assigns work', () => {
  assert.deepEqual(readAssignment('Client: Nyungwe · Project: Audit\nReviewed a draft.'), { client: 'Nyungwe', project: 'Audit' })
  assert.deepEqual(readAssignment('Client: Pine Works\nReviewed a draft.'), { client: 'Pine Works' })
  for (const text of ['Worked with Nyungwe', 'Notes\nProject: Audit', 'Client: Nyungwe · Project:', 'Client: Nyungwe · Project: Audit · Project: Fees']) {
    assert.equal(readAssignment(text), null)
  }
})
