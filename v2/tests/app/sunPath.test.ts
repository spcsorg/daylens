// The onboarding sun rides one arc across the steps: it lands on each step's spot, and between steps it moves forward
// and rises above the straight line rather than cutting a corner.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LOOK, sunAt } from '../../app/renderer/src/screens/onboarding/sunPath.ts'

test('the sun lands on each step and stays in the frame past either end', () => {
  LOOK.forEach((look, i) => assert.deepEqual(sunAt(i).map(n => +n.toFixed(6)), [look.x, look.y]))
  assert.deepEqual(sunAt(-1), sunAt(0))
  assert.deepEqual(sunAt(LOOK.length + 2), sunAt(LOOK.length - 1))
})

test('between steps the sun keeps moving one way and arcs above the straight line', () => {
  let x = -Infinity
  for (let t = 0; t <= LOOK.length - 1; t += 0.05) {
    const [nx, ny] = sunAt(t)
    assert.ok(nx >= x, `sun moved back at ${t}`)
    assert.ok(ny > 0 && ny < 1)
    x = nx
  }
  const chord = (LOOK[1]!.y + LOOK[2]!.y) / 2
  assert.ok(sunAt(1.5)[1] < chord)
})
