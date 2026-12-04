import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import path from 'node:path'
import { test } from 'node:test'
import { recordKeyUsage } from '../../app/reader/keyUsage.ts'
import { DB_FILE } from '../../capture/store.ts'
import type { KeyCheckResult } from '../../engine/backends.ts'
import { STORAGE_MIGRATIONS } from '../../storage/schema.ts'
import { rig, T0 } from '../storage/support.ts'

const check: KeyCheckResult = { error: null, model: 'claude-opus-5-5', usage: { input: 14, output: 1, cached_input: 0, cache_write: 0, reasoning: null } }

test('a paid key test records actual usage once, announces it, and does not count as an Ask answer or hour', () => {
  const r = rig()
  r.storage.stop()
  try {
    recordKeyUsage(path.join(r.dir, DB_FILE), check, () => T0)
    assert.deepEqual(r.q('SELECT at_wall_ms, kind, provider, model, input_tokens, output_tokens, cost_micro_usd, ref FROM usage_ledger'), [{ at_wall_ms: T0, kind: 'key_test', provider: 'anthropic', model: 'claude-opus-5-5', input_tokens: 14, output_tokens: 1, cost_micro_usd: 76, ref: null }])
    assert.deepEqual(r.q("SELECT kind, payload FROM change_log WHERE kind = 'usage'"), [{ kind: 'usage', payload: '{"kind":"key_test"}' }])
    assert.deepEqual(r.storage.usageTotals(T0, T0 + 1), { answers: 0, hours: 0, cost_micro_usd: 76 })
    assert.throws(() => recordKeyUsage(path.join(r.dir, DB_FILE), { error: 'credit balance is too low', usage: null, model: null }), /missing_key_test_usage/)
    assert.equal(r.q('SELECT id FROM usage_ledger').length, 1, 'an HTTP rejection invents no usage')
  } finally { r.close() }
})

test('the key-test migration preserves existing usage rows and ids', () => {
  const db = new Database(':memory:')
  try {
    STORAGE_MIGRATIONS.find(m => m.name === 'usage_ledger')!.up(db)
    db.exec("INSERT INTO usage_ledger VALUES (7, 1000, 'answer', 'anthropic', 'claude-opus-5-5', 100, 10, 600, 'read:3')")
    const before = db.prepare('SELECT * FROM usage_ledger').all()
    STORAGE_MIGRATIONS.find(m => m.name === 'key_test_usage')!.up(db)
    assert.deepEqual(db.prepare('SELECT * FROM usage_ledger').all(), before)
    db.exec("INSERT INTO usage_ledger VALUES (8, 1001, 'key_test', 'anthropic', 'claude-opus-5-5', 14, 1, 76, NULL)")
    assert.equal(db.prepare('SELECT count(*) FROM usage_ledger').pluck().get(), 2)
  } finally { db.close() }
})
