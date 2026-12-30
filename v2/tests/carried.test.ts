import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { addCarried } from '../capture/carried.ts'
import type { ExclusionRule } from '../capture/defaults.ts'

function carried(content: string | null) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'carried-test-'))
  const file = path.join(dir, 'carry.json')
  if (content !== null) writeFileSync(file, content)
  const added: ExclusionRule[] = []
  let paused = false
  const result = addCarried(file, { addExclusion: (r) => added.push(r), pause: () => (paused = true) })
  const left = existsSync(file)
  rmSync(dir, { recursive: true, force: true })
  return { result, added, paused, left }
}

test('the apps and sites kept private are added, once', () => {
  const rule = { match: 'site', value: 'example.com', label: 'Example', extra: true }
  assert.deepEqual(carried(JSON.stringify({ excluded: [rule] })), { result: 'added', added: [{ match: 'site', value: 'example.com', label: 'Example' }], paused: false, left: false })
  assert.deepEqual(carried(null), { result: 'none', added: [], paused: false, left: false })
})

test('a list that can’t be read pauses recording and adds nothing', () => {
  for (const content of ['{', '{}', JSON.stringify({ excluded: [{ match: 'anything', value: 'x', label: 'x' }] }), JSON.stringify({ excluded: [{ match: 'site', value: '', label: 'x' }] })])
    assert.deepEqual(carried(content), { result: 'unreadable', added: [], paused: true, left: false }, content)
})
