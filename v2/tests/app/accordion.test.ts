// An hour opens and closes as an accordion: what each step animates, and that it stays under 400ms.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ACCORDION, accordionFrames } from '../../app/renderer/src/ui/accordion.ts'

test('opening grows from nothing to the full height, padding included, while the text blurs in', () => {
  const [from, , to] = accordionFrames(240, 20, true, false)
  assert.deepEqual(from, { height: '0px', paddingBottom: '0px', opacity: 0, filter: 'blur(4px)' })
  assert.deepEqual(to, { height: '240px', paddingBottom: '20px', opacity: 1, filter: 'blur(0)' })
})

test('closing loses its text in the first quarter, then folds to nothing', () => {
  const frames = accordionFrames(240, 20, false, false)
  assert.deepEqual(frames[1], { opacity: 0, filter: 'blur(4px)', offset: 0.25 })
  assert.equal(frames.at(-1)!.height, '0px')
})

test('with reduced motion nothing changes size; it only fades, and every step is under 400ms', () => {
  assert.deepEqual(accordionFrames(240, 20, true, true), [{ opacity: 0 }, { opacity: 1 }])
  assert.ok(ACCORDION.ms < 400)
})
