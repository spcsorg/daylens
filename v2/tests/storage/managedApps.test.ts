import { test } from 'node:test'
import assert from 'node:assert/strict'
import { app, focus, resetSeq } from '../support/lines.ts'
import { MIN, rig, T0 } from './support.ts'

test('firm rules stop capture even after removing a personal exclusion or restarting offline', () => {
  resetSeq()
  const editor = app('sample.editor', { name: 'Sample Editor' })
  const own = { match: 'app_id' as const, value: 'sample.editor', label: 'Editor' }
  let r = rig()
  try {
    r.feed(focus(editor, 'Before', T0))
    r.clock.t += MIN
    r.storage.setFirmApps([{ name: 'Sample editor', from: T0 + MIN }])
    r.storage.addExclusion(own)
    r.storage.removeExclusion(own.match, own.value)
    r.feed(focus(editor, 'Excluded', T0 + 2 * MIN))
    r.close()
    r = rig(r.dir)
    r.feed(focus(editor, 'Still hidden', T0 + 3 * MIN))
    r.storage.setFirmApps([])
    r.feed(focus(editor, 'After', T0 + 4 * MIN))
    r.store.flush()
    assert.equal(r.storage.search('excluded').length, 0)
    assert.equal(r.storage.search('hidden').length, 0)
    assert.equal(r.storage.search('before').length, 1)
    assert.equal(r.storage.search('after').length, 1)
    r.storage.addExclusion(own)
    r.storage.setFirmApps([{ name: 'Sample editor', from: T0 + 5 * MIN }])
    r.storage.setFirmApps([])
    r.feed(focus(editor, 'Private', T0 + 6 * MIN))
    r.store.flush()
    assert.equal(r.storage.search('private').length, 0)
  } finally {
    r.close()
  }
})

test('an offline first start applies sign-in rules without undoing later policy changes', () => {
  const r = rig()
  const host = { app_id: 'sample.editor', app_path: null }
  const cached = [{ name: host.app_id, from: T0 }]
  try {
    r.storage.setFirmApps(cached, true)
    r.storage.setFirmApps([], true)
    assert.equal(r.storage.excludesAgentHost(host), true)
    r.clock.t += MIN
    r.storage.setFirmApps([])
    r.storage.setFirmApps(cached, true)
    assert.equal(r.storage.excludesAgentHost(host), false)
  } finally {
    r.close()
  }
})
