// Icons keep one optical weight, as SF Symbols does: a single 1.5 stroke, with solid only for details too small to
// stroke.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { svgs } from '../../app/renderer/src/ui/icons.ts'

// Pause has no outline form, in SF Symbols either.
const GLYPHS = new Set(['pause'])

test('every outline icon is drawn in the one stroke, with nothing solid bigger than a dot', () => {
  for (const [name, svg] of Object.entries(svgs)) {
    assert.doesNotMatch(svg, /stroke-width/, `${name} changes the stroke`)
    if (GLYPHS.has(name)) continue
    for (const [piece] of svg.matchAll(/<(?:path|circle)[^>]*fill="currentColor"[^>]*\/>/g)) {
      const radii = [...piece.matchAll(/\br="([\d.]+)"|a([\d.]+) [\d.]+ 0 1 0/g)].map((m) => Number(m[1] ?? m[2]))
      const other = piece.replace(/M[-\d. ]+a[^MZ]*Z/g, '').match(/d="\s*[^"\s]/)
      assert.ok(!other && radii.length > 0 && radii.every((r) => r <= 1.1), `${name} has a solid piece: ${piece}`)
    }
  }
})
