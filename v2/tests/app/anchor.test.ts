// The hour card sits beside the block it opened from and never covers it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { placeBeside, type Box } from '../../app/renderer/src/ui/anchor.ts'

const bounds: Box = { left: 0, top: 0, width: 1280, height: 800 }
const card = { width: 360, height: 320 }
const overlaps = (a: Box, b: Box) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height

test('right of the block, top aligned, 12 px away', () => {
  const block = { left: 320, top: 392, width: 560, height: 56 }
  assert.deepEqual(placeBeside(block, card, bounds), { left: 892, top: 392, from: 'left', maxHeight: 784 })
})

test('slides up to stay inside the bounds instead of running off the bottom', () => {
  const block = { left: 320, top: 700, width: 560, height: 56 }
  assert.equal(placeBeside(block, card, bounds).top, 800 - 8 - 320)
})

test('goes left of a block with no room on its right', () => {
  const block = { left: 900, top: 200, width: 280, height: 48 }
  assert.deepEqual(placeBeside(block, card, bounds), { left: 900 - 12 - 360, top: 200, from: 'right', maxHeight: 784 })
})

test('with no room on either side, goes under or over the block, wherever there is more room, and never covers it', () => {
  const narrow: Box = { left: 0, top: 0, width: 700, height: 640 }
  for (const [top, from] of [[60, 'top'], [300, 'bottom'], [500, 'bottom']] as const) {
    const block = { left: 64, top, width: 560, height: 56 }
    const p = placeBeside(block, card, narrow)
    assert.equal(p.from, from)
    assert.equal(overlaps(block, { ...p, width: card.width, height: Math.min(card.height, p.maxHeight) }), false)
  }
})
