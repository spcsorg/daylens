// A day in the month is a folder of its pieces of work: the springs and card poses measured from the reference clip.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardPose } from '../../app/renderer/src/screens/today/folderPose.ts'
import { FAN, LIFT } from '../../app/renderer/src/ui/spring.ts'

const peak = (ease: (t: number) => number) => {
  let best = 0
  for (let ms = 0; ms <= 1000; ms++) if (ease(ms / 1000) > ease(best / 1000)) best = ms
  return { ms: best, overshoot: ease(best / 1000) - 1 }
}

test('the fan peaks at 292 ms about 4% past its pose and has settled by 620 ms', () => {
  const { ms, overshoot } = peak(FAN)
  assert.equal(ms, 292)
  assert.ok(overshoot > 0.035 && overshoot < 0.045, `overshoot ${overshoot}`)
  assert.ok(Math.abs(FAN(0.62) - 1) < 0.002)
})

test('a raised card peaks at 276 ms', () => {
  assert.equal(peak(LIFT).ms, 276)
})

test('shut, the cards stack in the pocket; with the pointer on the folder they part and rise', () => {
  const rest = [0, 1, 2].map((i) => cardPose(i, 3, { active: false, open: false, raised: null }))
  const lifted = [0, 1, 2].map((i) => cardPose(i, 3, { active: true, open: false, raised: null }))
  assert.deepEqual(rest.map((p) => p[2]), [0.7, -1.1, 0])
  assert.ok(rest.every((p, i) => lifted[i]![1] < p[1]), 'every card rises')
  assert.ok(lifted[2]![1] - lifted[0]![1] > rest[2]![1] - rest[0]![1], 'and they spread apart')
})

test('three cards fan 71 units apart at 11° steps, the middle one highest', () => {
  const open = [0, 1, 2].map((i) => cardPose(i, 3, { active: true, open: true, raised: null }))
  assert.deepEqual(open.map((p) => [p[0], p[2]]), [[-71, -11], [0, 0], [71, 11]])
  assert.ok(open[1]![1] < open[0]![1] && open[1]![1] < open[2]![1])
})

test('one or two cards fan around the middle of the folder', () => {
  assert.deepEqual(cardPose(0, 1, { active: true, open: true, raised: null }).slice(0, 3), [0, -79, 0])
  assert.deepEqual([0, 1].map((i) => cardPose(i, 2, { active: true, open: true, raised: null })[0]), [-35.5, 35.5])
})

test('the raised card lifts 33 units at full size, and only it moves', () => {
  const before = [0, 1, 2].map((i) => cardPose(i, 3, { active: true, open: true, raised: null }))
  const after = [0, 1, 2].map((i) => cardPose(i, 3, { active: true, open: true, raised: 0 }))
  assert.equal(before[0]![1] - after[0]![1], 33)
  assert.equal(after[0]![3], 1)
  assert.deepEqual(after.slice(1), before.slice(1))
})
