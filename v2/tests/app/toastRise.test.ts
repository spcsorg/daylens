// An Undo toast rises from the row that changed: where it starts, relative to where it settles.
import assert from 'node:assert/strict'
import { test } from 'node:test'

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height }) as DOMRect

test('the toast starts centred on the row that changed and settles at its own place', async () => {
  const { RISE, riseFrom } = await import('../../app/renderer/src/ui/toastRise.ts')
  const start = riseFrom(rect(100, 200, 600, 60), rect(300, 640, 200, 36))
  assert.deepEqual(start, { dx: 0, dy: 230 - 658, scale: 0.92 })
  assert.ok(RISE.ms < 400)
})
