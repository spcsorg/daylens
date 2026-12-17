// An app with no icon is drawn as its initial, never an empty square.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { monogram } from '../../app/renderer/src/ui/monogram.ts'

test('a name gives its first letter', () => {
  assert.equal(monogram('Google Chrome'), 'G')
  assert.equal(monogram('zoom.us'), 'Z')
  assert.equal(monogram('Microsoft Teams'), 'M')
})

test('a bundle id gives the app part, an address its first meaningful part', () => {
  assert.equal(monogram('com.google.Chrome'), 'C')
  assert.equal(monogram('com.microsoft.teams2'), 'T')
  assert.equal(monogram('docs.example.com'), 'D')
  assert.equal(monogram('www.notion.so'), 'N')
  assert.equal(monogram('app.example.com'), 'E')
})

test('nothing to go on gives no letter', () => {
  assert.equal(monogram(null), '')
  assert.equal(monogram('...'), '')
})
