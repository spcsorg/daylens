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
  assert.deepEqual(rest.map((p) => p[2]), [0.7, -1.1, 0])
  assert.ok(rest.every((p, i) => lifted[i]![1] < p[1]), 'every card rises')
  assert.ok(lifted[2]![1] - lifted[0]![1] > rest[2]![1] - rest[0]![1], 'and they spread apart')
})

// A card's corners on screen, in folder units: it sits 31 units in, 305 by 202, turned and scaled about its centre.
const corners = ([x, y, deg, k]: number[]) => {
  const r = (deg! * Math.PI) / 180
  const cx = 31 + x! + 152.5
  const cy = y! + 101
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]): [number, number] => {
    const dx = sx! * 152.5 * k!
    const dy = sy! * 101 * k!
    return [cx + dx * Math.cos(r) - dy * Math.sin(r), cy + dx * Math.sin(r) + dy * Math.cos(r)]
  })
}

test('open, every card stays inside its own folder and the headroom above it, raised or not', () => {
  for (const count of [1, 2, 3])
    for (const raised of [null, ...Array.from({ length: count }, (_, i) => i)])
      for (let i = 0; i < count; i++)
        for (const [cx, cy] of corners(cardPose(i, count, { active: true, open: true, raised })))
          assert.ok(cx >= 0 && cx <= 367 && cy >= -HEADROOM, `card ${i} of ${count}, raised ${raised}: corner at ${cx}, ${cy}`)
})

test('open, the cards stand one behind the other, each showing its title above the one in front', () => {
  for (const count of [2, 3]) {
    const ys = Array.from({ length: count }, (_, i) => cardPose(i, count, { active: true, open: true, raised: null })[1])
    for (let i = 1; i < count; i++) assert.ok(ys[i]! - ys[i - 1]! >= 50, `${count} cards: ${ys}`)
  }
})

test('the raised card lifts 8 units, upright at full size, and only it moves', () => {
  const before = [0, 1, 2].map((i) => cardPose(i, 3, { active: true, open: true, raised: null }))
  const after = [0, 1, 2].map((i) => cardPose(i, 3, { active: true, open: true, raised: 0 }))
  assert.equal(before[0]![1] - after[0]![1], 8)
  assert.deepEqual(after[0]!.slice(2), [0, 1])
  assert.deepEqual(after.slice(1), before.slice(1))
})
