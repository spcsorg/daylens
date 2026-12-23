// Daylens's logo is a white app window on a blue tile, wherever it is drawn.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inflateSync } from 'node:zlib'

/** An 8-bit RGBA PNG's pixels. */
function pixels(file: URL): { width: number; at: (x: number, y: number) => number[] } {
  const png = readFileSync(file)
  const width = png.readUInt32BE(16)
  assert.deepEqual([png[24], png[25]], [8, 6])
  const chunks: Buffer[] = []
  for (let o = 8; o < png.length; ) {
    const len = png.readUInt32BE(o)
    if (png.toString('latin1', o + 4, o + 8) === 'IDAT') chunks.push(png.subarray(o + 8, o + 8 + len))
    o += 12 + len
  }
  const raw = inflateSync(Buffer.concat(chunks))
  const row = width * 4
  const out = Buffer.alloc(row * width)
  for (let y = 0; y < width; y++) {
    const filter = raw[y * (row + 1)]!
    for (let i = 0; i < row; i++) {
      const v = raw[y * (row + 1) + 1 + i]!
      const a = i >= 4 ? out[y * row + i - 4]! : 0
      const b = y > 0 ? out[(y - 1) * row + i]! : 0
      const c = i >= 4 && y > 0 ? out[(y - 1) * row + i - 4]! : 0
      const p = a + b - c
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c
      out[y * row + i] = (v + [0, a, b, (a + b) >> 1, paeth][filter]!) & 255
    }
  }
  return { width, at: (x, y) => [...out.subarray(y * row + x * 4, y * row + x * 4 + 4)] }
}

test('the app icon is the white window on a blue tile, and the window shows the same file', () => {
  const icon = new URL('../../../build/icon.png', import.meta.url)
  const { width, at } = pixels(icon)
  assert.equal(width, 1024)
  const blue = [104, 174, 255, 255]
  assert.deepEqual(at(512, 150), blue, 'the tile above the window')
  assert.deepEqual(at(512, 880), blue, 'the tile below it')
  assert.deepEqual(at(420, 318), [255, 255, 255, 255], "the window's top bar")
  assert.deepEqual(at(512, 600), blue, 'the pane inside it')
  assert.ok(readFileSync(icon).equals(readFileSync(new URL('../../app/renderer/public/app-icon.png', import.meta.url))))
})

test('the flat logos are the same blue window', () => {
  for (const file of ['v2/app/renderer/src/screens/onboarding/welcome/logo.svg', 'v2/app/renderer/src/styles/enterprise/logo.svg', 'apps/site/public/icons/daylens.svg'])
    assert.ok(/#6aa7f5/i.test(readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8')), `${file} isn't the blue window`)
})
