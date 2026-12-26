// DAYLENS_WINDOW_AT hides or places the window for test runs; unset changes nothing.
import type { BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keepAside, windowAt, type WindowAt } from '../../app/main/windowAt.ts'
import { testWindow } from '../../app/tools/world.ts'

test('a point, including one on a display above or left of the main one', () => {
  assert.deepEqual(windowAt('0,-1050'), { x: 0, y: -1050 })
  assert.deepEqual(windowAt(' -200 , 40 '), { x: -200, y: 40 })
})

test('unset leaves the window where it opens', () => {
  assert.equal(windowAt(undefined), undefined)
})

test('anything else is refused rather than ignored', () => {
  for (const bad of ['', '0', '0,-1050,3', 'x,y', '1.5,2']) assert.throws(() => windowAt(bad), /DAYLENS_WINDOW_AT/)
})

// A window that notes what reached the screen, and opens at `lands` whatever it was asked.
function fakeWindow(at: WindowAt, lands: [number, number]) {
  const calls: string[] = []
  const misplaced: string[] = []
  const note = (name: string) => () => void calls.push(name)
  const w = { show: note('show'), showInactive: note('showInactive'), hide: note('hide'), focus: note('focus'), emit: (e: string) => !!calls.push(`emit ${e}`), isVisible: () => calls.includes('show'), getPosition: () => lands } as unknown as BrowserWindow
  keepAside(w, at, (where) => misplaced.push(where))
  return { w, calls, misplaced }
}

test('unset, showing and focusing reach the screen as usual', () => {
  const { w, calls } = fakeWindow(undefined, [340, 161])
  w.show()
  w.focus()
  assert.deepEqual(calls, ['show', 'focus'])
})

test('hidden, nothing reaches the screen and the app still sees its window shown and hidden', () => {
  const { w, calls } = fakeWindow('hidden', [340, 161])
  assert.equal(w.isVisible(), false)
  w.show()
  w.focus()
  assert.equal(w.isVisible(), true)
  w.hide()
  assert.equal(w.isVisible(), false)
  assert.deepEqual(calls, ['emit focus'])
})

test('placed, the window shows without the keyboard, and one that opens elsewhere is reported', () => {
  const there = fakeWindow({ x: 0, y: 39 }, [0, 39])
  there.w.show()
  there.w.focus()
  assert.deepEqual(there.calls, ['showInactive', 'emit focus'])
  assert.deepEqual(there.misplaced, [])
  const elsewhere = fakeWindow({ x: 0, y: -1050 }, [0, 39])
  elsewhere.w.show()
  assert.deepEqual(elsewhere.misplaced, ['0,39'])
})

test('a run shows no window unless one is asked for, except on GitHub', () => {
  assert.deepEqual(testWindow({}, 'darwin'), { DAYLENS_WINDOW_AT: 'hidden' })
  assert.deepEqual(testWindow({ GITHUB_ACTIONS: 'true' }, 'darwin'), {})
  assert.deepEqual(testWindow({ DAYLENS_WINDOW_AT: '0,39' }, 'linux'), { DAYLENS_WINDOW_AT: '0,39' })
})

test('on a Mac a window that was asked for waits on the check that the test desktop is in front', () => {
  const at = { DAYLENS_WINDOW_AT: '0,39' }
  assert.throws(() => testWindow(at, 'darwin'), /needs DAYLENS_WINDOW_CHECK/)
  assert.throws(() => testWindow({ ...at, DAYLENS_WINDOW_CHECK: 'exit 1' }, 'darwin'), /the test desktop is not in front/)
  assert.deepEqual(testWindow({ ...at, DAYLENS_WINDOW_CHECK: 'exit 0' }, 'darwin'), at)
})
