// Windows draws its caption buttons itself, so behind a dialog they are painted as dark as the page around them.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const nativeTheme = { shouldUseDarkColors: false }
;(globalThis as { theme?: typeof nativeTheme }).theme = nativeTheme
registerHooks({
  resolve: (s, ctx, next) => (s === 'electron' ? { url: 'fake:electron', shortCircuit: true } : next(s, ctx)),
  load: (url, ctx, next) => (url === 'fake:electron' ? { format: 'module', source: 'export const nativeTheme = globalThis.theme', shortCircuit: true } : next(url, ctx)),
})
Object.defineProperty(process, 'platform', { value: 'win32' })
const { paintChrome } = await import('../../app/main/chrome.ts')

test('the caption buttons darken with the page behind a dialog, and come back after it', () => {
  const painted: { color: string; symbolColor: string }[] = []
  const win = { setBackgroundColor() {}, setTitleBarOverlay: (o: typeof painted[number]) => painted.push(o) }
  for (const dark of [false, true]) {
    nativeTheme.shouldUseDarkColors = dark
    for (const dimmed of [true, false]) paintChrome(win as never, false, true, dimmed)
  }
  assert.deepEqual(painted.map((p) => [p.color, p.symbolColor]), [['#bebfc2', '#3e4349'], ['#f4f5f7', '#4b5158'], ['#0d0e10', '#515356'], ['#1c1f23', '#b4b9bf']])
})
