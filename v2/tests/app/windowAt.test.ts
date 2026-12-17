// DAYLENS_WINDOW_AT places the window for test runs; unset changes nothing.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowAt } from '../../app/main/windowAt.ts'

test('a point, including one on a display above or left of the main one', () => {
  assert.deepEqual(windowAt('0,-1050'), { x: 0, y: -1050 })
  assert.deepEqual(windowAt(' -200 , 40 '), { x: -200, y: 40 })
})

test('unset leaves the window where it opens', () => {
  assert.equal(windowAt(undefined), undefined)
})

test('anything else is refused rather than ignored', () => {
  for (const bad of ['', '0', '0,-1050,3', 'x,y', '1.5,2']) assert.throws(() => windowAt(bad), /DAYLENS_WINDOW_AT/)
})
