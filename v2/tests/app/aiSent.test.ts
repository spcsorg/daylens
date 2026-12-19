import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Reader, type Sources } from '../../app/reader/queries.ts'
import { settings } from '../../app/reader/settings.ts'
import { HOUR, MIN, rig, T0 } from '../storage/support.ts'

test('Settings › AI lists what was sent to AI, newest first, with the hour or the question it was for', () => {
  const r = rig()
  r.clock.t = T0 + HOUR + 2 * MIN
  r.storage.recordUsage({ kind: 'hour', provider: 'claude-cli', model: 'm', input_tokens: 10, output_tokens: 5, cost_micro_usd: 0, ref: `hour:${T0}` })
  r.clock.t = T0 + HOUR + 10 * MIN
  const read = Number(
    r.storage.db
      .prepare('INSERT INTO assistant_reads (assistant, at_wall_ms, tool, from_wall_ms, to_wall_ms, query) VALUES (?, ?, ?, ?, ?, ?)')
      .run('Ask Daylens', r.clock.t, 'ask', T0, T0 + HOUR, 'When did I finish the invented memo?').lastInsertRowid,
  )
  r.storage.recordUsage({ kind: 'answer', provider: 'anthropic', model: 'm', input_tokens: 10, output_tokens: 5, cost_micro_usd: 90, ref: `read:${read}` })
  r.clock.t = T0 + HOUR + 20 * MIN
  r.storage.recordUsage({ kind: 'answer', provider: 'codex', model: 'm', input_tokens: 10, output_tokens: 5, cost_micro_usd: 0, ref: 'read:999' })
  const sent = settings.ai_sent({ record: new Reader(r.storage.db, () => r.clock.t) } as Sources, { q: 'ai_sent' })
  assert.deepEqual(sent, [
    { kind: 'answer', provider: 'codex', at_wall_ms: T0 + HOUR + 20 * MIN, hour_start_wall_ms: null, question: null },
    { kind: 'answer', provider: 'anthropic', at_wall_ms: T0 + HOUR + 10 * MIN, hour_start_wall_ms: null, question: 'When did I finish the invented memo?' },
    { kind: 'hour', provider: 'claude-cli', at_wall_ms: T0 + HOUR + 2 * MIN, hour_start_wall_ms: T0, question: null },
  ])
  r.close()
})
