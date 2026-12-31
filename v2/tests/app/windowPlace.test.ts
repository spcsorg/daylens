import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowPlace } from '../../app/main/windowPlace.ts'

const desk = { x: 0, y: 0, width: 1920, height: 1032 }
const beside = { x: 1920, y: 0, width: 1920, height: 1032 }
// 1366x768 at 125% and 150%, less the taskbar.
const laptop = { x: 0, y: 0, width: 1093, height: 576 }
const small = { x: 0, y: 0, width: 911, height: 480 }
const least = { minWidth: 880, minHeight: 560 }
const on = (a: typeof desk, p: ReturnType<typeof windowPlace>) => assert.ok(
  p.x >= a.x && p.y >= a.y && p.x + p.width <= a.x + a.width && p.y + p.height <= a.y + a.height && p.minWidth <= p.width && p.minHeight <= p.height, JSON.stringify(p))

test('the first window is whole and centred on any screen', () => {
  assert.deepEqual(windowPlace(desk, [desk]), { x: 400, y: 156, width: 1120, height: 720, ...least })
  for (const area of [laptop, small]) on(area, windowPlace(area, [area]))
})

test('it opens again where it was, maximised or not, on one screen or across two', () => {
  const last = { x: 60, y: 40, width: 1300, height: 800 }
  assert.deepEqual(windowPlace(desk, [desk], last), { ...last, ...least })
  assert.equal(windowPlace(desk, [desk], { ...last, maximized: true }).maximized, true)
  const across = { ...last, x: 1400 }
  assert.deepEqual(windowPlace(desk, [desk, beside], across), { ...across, ...least })
})

test('a window from a screen that has gone, or from a bigger or smaller one, comes back whole', () => {
  for (const last of [{ x: 2200, y: 300, width: 1300, height: 900 }, { x: -1800, y: -400, width: 1200, height: 700 }, { x: 700, y: 400, width: 1000, height: 560 }]) on(laptop, windowPlace(laptop, [laptop], last))
  on(desk, windowPlace(desk, [desk], { x: 1500, y: 600, width: 860, height: 470 }))
})
