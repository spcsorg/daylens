// Daylens's logo is a white app window on a deep blue tile, wherever the app draws it.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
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

test('the app icon is the white window on a deep blue tile', () => {
  const icon = new URL('../../../build/icon.png', import.meta.url)
  const { width, at } = pixels(icon)
  assert.equal(width, 1024)
  const blue = [90, 160, 240, 255]
  assert.deepEqual(at(512, 150), [26, 58, 94, 255], 'the tile above the window')
  assert.deepEqual(at(512, 880), [14, 35, 64, 255], 'the tile below it, darker')
  assert.deepEqual(at(620, 352), [255, 255, 255, 255], "the window's top bar")
  assert.deepEqual(at(512, 600), blue, 'the pane inside it')
})

test('the small sizes have a light edge, so the tile is not lost on a dark background', () => {
  const small = new URL('../../../build/icon-small.png', import.meta.url)
  const extension = (size: number) => new URL(`../../browser/extension/icons/icon-${size}.png`, import.meta.url)
  // How far the blue goes from its lightest to its darkest between the tile's left side and the window, halfway down.
  const lighter = (file: URL) => {
    const { width, at } = pixels(file)
    const blues = Array.from({ length: Math.floor(width * 0.19) }, (_, x) => at(x, width / 2)).filter((p) => p[3]! > 100).map((p) => p[2]!)
    return Math.max(...blues) - Math.min(...blues)
  }
  for (const file of [small, extension(16), extension(32), extension(48)]) assert.ok(lighter(file) > 40, file.pathname)
  assert.ok(lighter(extension(128)) < 40)
  assert.ok(readFileSync(small).equals(readFileSync(new URL('../../app/renderer/public/app-icon.png', import.meta.url))))
})

test('the flat logo in the app has the same blues', () => {
  const logo = readFileSync(new URL('../../app/renderer/src/screens/onboarding/welcome/logo.svg', import.meta.url), 'utf8')
  for (const blue of ['#1B3A5E', '#0E2440', '#5AA0F0']) assert.ok(logo.includes(blue), blue)
})

test('the dashboard’s browser tab has the icon at the sizes tabs use', () => {
  const ico = readFileSync(new URL('../../web/app/favicon.ico', import.meta.url))
  assert.deepEqual(Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + 16 * i]).sort((a, b) => a! - b!), [16, 32, 48])
})

test('the compiled Mac icon was made from the icon.icon beside it', () => {
  const build = new URL('../../../build/', import.meta.url)
  const layered = new URL('icon.icon/', build)
  const source = createHash('sha256')
  const files = readdirSync(layered, { recursive: true, encoding: 'utf8' }).filter((f) => statSync(new URL(f.replaceAll('\\', '/'), layered)).isFile())
  // Git may check the text files out with Windows line endings.
  for (const file of files.map((f) => f.replaceAll('\\', '/')).sort()) source.update(`${file}\n${readFileSync(new URL(file, layered), 'utf8').replaceAll('\r\n', '\n')}`)
  const compiled = createHash('sha256').update(readFileSync(new URL('Assets.car', build)))
  const recorded = readFileSync(new URL('Assets.car.sha256', build), 'utf8').split(/\r?\n/)
  assert.deepEqual(recorded.slice(0, 2), [`${source.digest('hex')}  icon.icon`, `${compiled.digest('hex')}  Assets.car`], 'run app/package/mac_icon.py after changing icon.icon')
})
