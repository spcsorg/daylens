import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mainColor } from '../../app/renderer/src/ui/ownColor.ts'

const icon = (...parts: [count: number, ...rgba: [number, number, number, number]][]) => new Uint8ClampedArray(parts.flatMap(([n, ...rgba]) => Array.from({ length: n }, () => rgba).flat()))

test('an icon’s colour is the hue there is most of, whatever white or black surrounds it', () => {
  assert.deepEqual(mainColor(icon([60, 255, 255, 255, 255], [30, 250, 10, 10, 255], [10, 20, 90, 240, 255])), [250, 10, 10])
  assert.deepEqual(mainColor(icon([50, 240, 20, 30, 255], [50, 250, 30, 20, 255])), [245, 25, 25], 'either side of red is red')
})

test('a black, white or empty icon has none', () => {
  assert.equal(mainColor(icon([50, 0, 0, 0, 255], [50, 255, 255, 255, 255])), null)
  assert.equal(mainColor(icon([100, 200, 20, 20, 0])), null)
  assert.equal(mainColor(icon([97, 255, 255, 255, 255], [3, 200, 20, 20, 255])), null, 'a speck is not its colour')
})
