// The side panes' widths: a drag gives a little past each limit and settles inside it, dragging the rail far enough
// collapses it, and only a usable stored width is kept.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ASK, RAIL, dragWidth, releaseWidth, storedWidth } from '../../app/renderer/src/shell/panes.ts'

test('inside its limits a pane follows the pointer exactly', () => {
  assert.equal(dragWidth(260, RAIL), 260)
  assert.equal(dragWidth(400, ASK), 400)
})

test('past a limit a pane gives a fifth of the overshoot, never more than 24px, then settles back on release', () => {
  assert.equal(dragWidth(RAIL.max + 50, RAIL), RAIL.max + 10)
  assert.equal(dragWidth(RAIL.max + 1000, RAIL), RAIL.max + 24)
  assert.equal(dragWidth(ASK.min - 50, ASK), ASK.min - 10)
  assert.deepEqual(releaseWidth(RAIL.max + 1000, RAIL), { width: RAIL.max, collapsed: false })
  assert.deepEqual(releaseWidth(ASK.min - 80, ASK), { width: ASK.min, collapsed: false })
})

test('dragging the rail well under its narrowest collapses it; Ask never collapses by dragging', () => {
  assert.deepEqual(releaseWidth(RAIL.collapseBelow! - 1, RAIL), { width: RAIL.min, collapsed: true })
  assert.deepEqual(releaseWidth(RAIL.collapseBelow! + 1, RAIL), { width: RAIL.min, collapsed: false })
  assert.equal(releaseWidth(0, ASK).collapsed, false)
})

test('a stored width is used only when it is a number inside the limits', () => {
  assert.equal(storedWidth('280', RAIL), 280)
  assert.equal(storedWidth(null, RAIL), RAIL.initial)
  assert.equal(storedWidth('wide', ASK), ASK.initial)
  assert.equal(storedWidth('9999', ASK), ASK.initial)
})
