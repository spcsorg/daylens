import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { Edition } from '../app/shared/edition.ts'
import { takeTurn, TURN_FILE } from '../capture/turn.ts'
import { tempDir } from './support/tmp.ts'

function computer() {
  const dir = path.join(tempDir('daylens-turn-'), 'shared')
  // Whether the recorder had to refuse everything before now.
  const take = (me: Edition) => {
    let refused = false
    const end = takeTurn(dir, me, () => void (refused = true))
    return { refused, end }
  }
  return { dir, take, use: (me: Edition) => { const { refused, end } = take(me); end(); return refused } }
}

test('only one records, until it stops', () => {
  const { take, use } = computer()
  const personal = take('personal')
  assert.throws(() => take('enterprise'), /another capture service/)
  personal.end()
  assert.equal(use('enterprise'), true)
})

test('a record refuses what came before its turn only when the other may have recorded last', () => {
  const { dir, use } = computer()
  assert.equal(use('personal'), false, 'alone on the computer')
  assert.equal(use('personal'), false)
  assert.equal(use('enterprise'), true)
  assert.equal(use('enterprise'), false)
  assert.equal(use('personal'), true)

  writeFileSync(path.join(dir, TURN_FILE), 'not a database, and long enough to be read as one'.repeat(20))
  assert.equal(use('personal'), true, 'nobody knows who recorded last')
  assert.equal(use('personal'), false)

  const before = computer()
  before.use('personal')
  writeFileSync(path.join(before.dir, 'enterprise.json'), '{}')
  assert.equal(before.use('personal'), false, 'it was the last, whoever else is here')
})

test('with the other already on the computer, a first turn refuses what came before it', () => {
  const { dir, take, use } = computer()
  take('personal').end()
  const fresh = path.join(dir, 'fresh')
  let refused = 0
  takeTurn(fresh, 'personal', () => refused++)()
  assert.equal(refused, 0)
  const second = path.join(dir, 'second')
  takeTurn(second, 'enterprise', () => refused++)()
  writeFileSync(path.join(second, 'enterprise.json'), '{}')
  takeTurn(second, 'personal', () => refused++)()
  assert.equal(refused, 1)
  assert.equal(use('personal'), false)
})

test('a turn is claimed only after the record has saved that nothing earlier joins it', () => {
  const { dir, take, use } = computer()
  use('personal')
  assert.throws(() => takeTurn(dir, 'enterprise', () => { throw new Error('disk full') }), /disk full/)
  assert.equal(use('enterprise'), true, 'the next start does it again, and nothing still holds the computer')
  take('enterprise').end()
})
