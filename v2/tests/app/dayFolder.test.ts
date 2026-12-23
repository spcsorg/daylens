// A day in the month is a folder of its pieces of work: the springs and card poses measured from the reference clip.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardPose, HEADROOM } from '../../app/renderer/src/screens/today/folderPose.ts'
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
  assert.deepEqual(rest.map((p) => p[3]), [0.7, -1.1, 0])
  assert.ok(rest.every((p, i) => lifted[i]![1] < p[1]), 'every card rises')
  assert.ok(lifted[2]![1] - lifted[0]![1] > rest[2]![1] - rest[0]![1], 'and they spread apart')
})

const open = (raised: number | null = null) => ({ active: true, open: true, raised })

test('open, the cards stand a band apart, back to front, and stay inside the folder and its headroom', () => {
  for (const count of [1, 2, 3]) {
    const poses = Array.from({ length: count }, (_, i) => cardPose(i, count, open()))
    assert.deepEqual(poses.map((p) => p[2]), Array.from({ length: count }, (_, i) => i))
    for (const raised of [null, ...poses.keys()])
      for (let i = 0; i < count; i++) {
        const [x, y, , deg, k] = cardPose(i, count, open(raised))
        // A card 305 by 202 units sits 31 units in, turned and scaled about its centre.
        const r = (Math.abs(deg!) * Math.PI) / 180
        const halfW = (152.5 * Math.cos(r) + 101 * Math.sin(r)) * k!
        const halfH = (101 * Math.cos(r) + 152.5 * Math.sin(r)) * k!
        assert.ok(31 + x! + 152.5 - halfW >= 0 && 31 + x! + 152.5 + halfW <= 367, `card ${i} of ${count} sideways`)
        assert.ok(y! + 101 - halfH >= -HEADROOM, `card ${i} of ${count}, raised ${raised}, rises past the headroom`)
      }
  }
})

test('where only two fit, the back card hides exactly behind the next', () => {
  assert.deepEqual(cardPose(0, 3, open(), 2), cardPose(1, 3, open(), 2))
  assert.deepEqual([1, 2].map((i) => cardPose(i, 3, open(), 2)[2]), [0, 1])
})

test('the raised card lifts 6 units, upright at full size, and only it moves', () => {
  const before = [0, 1, 2].map((i) => cardPose(i, 3, open()))
  const after = [0, 1, 2].map((i) => cardPose(i, 3, open(0)))
  assert.equal(before[0]![1] - after[0]![1], 6)
  assert.deepEqual(after[0]!.slice(2), [0, 0, 1])
  assert.deepEqual(after.slice(1), before.slice(1))
})
