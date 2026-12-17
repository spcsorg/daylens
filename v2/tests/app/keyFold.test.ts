// A saved key folds into four dots: which dots stay, and the order the others leave in.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FOLD, foldDelays } from '../../app/renderer/src/ui/keyFold.ts'

test('the first two and last two dots stay; the ones between leave from the centre out', () => {
  const d = foldDelays(10)
  assert.deepEqual([d[0], d[1], d[8], d[9]], [null, null, null, null])
  const leaving = d.slice(2, 8) as number[]
  assert.deepEqual(leaving, [160, 96, 32, 32, 96, 160])
})

test('a key that already shows four dots or fewer has nothing to fold', () => {
  for (const n of [1, 2, 3, 4]) assert.ok(foldDelays(n).every((x) => x === null))
  assert.deepEqual(foldDelays(5), [null, null, 0, null, null])
})

test('the whole fold, the closing line included, is over within 400ms, so what the key was for never waits long', () => {
  const fold = Math.max(Math.max(...(foldDelays(60).filter((x) => x !== null) as number[])) + FOLD.fade, FOLD.slideAt + FOLD.slide)
  assert.ok(Math.max(fold, FOLD.closeAt + FOLD.close) <= 400)
  assert.ok(FOLD.glide < 400)
})
