import assert from 'node:assert/strict'
import { test } from 'node:test'
import { axisMarks, splitTiles, TILE_GAP } from '../../app/renderer/src/screens/today/appTiles.ts'

const HOUR = 3_600_000
const apps = (...hours: number[]) => hours.map((h, i) => ({ id: `app${i}`, name: `App ${i}`, ms: h * HOUR }))
const counts = (hours: number[], width: number) => {
  const { own, rest } = splitTiles(apps(...hours), width)
  return [own.length, rest.length]
}

test('apps too small for an icon and a press share one last tile', () => {
  const month = [54, 30, 18, 12, 10, 8, 6, 3, 2, 2, 1, 1]
  assert.deepEqual(counts(month, 1000), [6, 6])
  assert.deepEqual(counts(month, 600), [4, 8])
  for (const width of [600, 1000, 1700]) {
    const { own, rest } = splitTiles(apps(...month), width)
    assert.ok((own.at(-1)!.ms / (147 * HOUR)) * (width - own.length * TILE_GAP) >= 40)
    assert.equal(own.length + rest.length, month.length)
  }
})

test('one app left over takes the last tile itself, and one app takes the row', () => {
  assert.deepEqual(counts([50, 40, 1], 1000), [3, 0])
  assert.deepEqual(counts([2], 1000), [1, 0])
  assert.deepEqual(counts([2, 1], 0), [2, 0])
})

test('the chart is marked at a few round times for its tallest day', () => {
  const marks = (hours: number) => axisMarks(hours * HOUR).map((ms) => ms / HOUR)
  assert.deepEqual(marks(8.1), [4, 8])
  assert.deepEqual(marks(6.4), [2, 4, 6])
  assert.deepEqual(marks(2), [1, 2])
  assert.deepEqual(marks(24), [8, 16, 24])
  assert.deepEqual(marks(0.05), [0.25])
})
