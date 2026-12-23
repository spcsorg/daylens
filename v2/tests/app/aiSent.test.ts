import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { openLog } from '../../app/reader/ask.ts'
import { Reader, type Sources } from '../../app/reader/queries.ts'
import { settings } from '../../app/reader/settings.ts'
import { DB_FILE } from '../../capture/store.ts'
import { applyMigrations } from '../../storage/migrations.ts'
import { STORAGE_MIGRATIONS } from '../../storage/schema.ts'
import { HOUR, MIN, rig, T0 } from '../storage/support.ts'

const sentToAi = (r: ReturnType<typeof rig>) => settings.ai_sent({ record: new Reader(r.storage.db, () => r.clock.t) } as Sources, { q: 'ai_sent' })

test('Settings › AI lists what was sent to AI, newest first, with the hour or the question it was for, and how it went', () => {
  const r = rig()
  r.clock.t = T0 + HOUR + 2 * MIN
  r.storage.settleSend(r.storage.recordSend({ kind: 'hour', provider: 'claude-cli', ref: `hour:${T0}` }), 'answered')
  r.clock.t = T0 + HOUR + 10 * MIN
  const read = Number(
    r.storage.db
      .prepare('INSERT INTO assistant_reads (assistant, at_wall_ms, tool, from_wall_ms, to_wall_ms, query) VALUES (?, ?, ?, ?, ?, ?)')
      .run('Ask Daylens', r.clock.t, 'ask_followup', T0, T0 + HOUR, 'When did I finish the invented memo?').lastInsertRowid,
  )
  r.storage.settleSend(r.storage.recordSend({ kind: 'rewrite', provider: 'anthropic', ref: `read:${read}` }), 'failed')
  r.storage.settleSend(r.storage.recordSend({ kind: 'rewrite', provider: 'anthropic', ref: `read:${read}` }), 'answered')
  r.clock.t = T0 + HOUR + 20 * MIN
  r.storage.recordSend({ kind: 'answer', provider: 'codex', ref: 'read:999' })
  assert.deepEqual(sentToAi(r).map(({ id: _, ...s }) => s), [
    { kind: 'answer', provider: 'codex', at_wall_ms: T0 + HOUR + 20 * MIN, hour_start_wall_ms: null, question: null, state: 'sending' },
    { kind: 'rewrite', provider: 'anthropic', at_wall_ms: T0 + HOUR + 10 * MIN, hour_start_wall_ms: null, question: 'When did I finish the invented memo?', state: 'answered' },
    { kind: 'rewrite', provider: 'anthropic', at_wall_ms: T0 + HOUR + 10 * MIN, hour_start_wall_ms: null, question: 'When did I finish the invented memo?', state: 'failed' },
    { kind: 'hour', provider: 'claude-cli', at_wall_ms: T0 + HOUR + 2 * MIN, hour_start_wall_ms: T0, question: null, state: 'answered' },
  ])
  r.close()
})

test('a question sent from Chat is shown until its conversation is deleted, and a later one never takes its place', () => {
  const r = rig()
  const ask = (question: string) => {
    const chat = r.storage.db.prepare('INSERT INTO chats DEFAULT VALUES').run().lastInsertRowid
    return r.storage.db.prepare(`INSERT INTO chat_exchanges (chat_id, question, asked_wall_ms, harness, model) VALUES (?, ?, ?, 'claude', 'opus')`).run(chat, question, r.clock.t).lastInsertRowid
  }
  r.storage.recordSend({ kind: 'answer', provider: 'claude-cli', ref: `chat:${ask('An invented question')}` })
  assert.deepEqual(sentToAi(r).map((s) => s.question), ['An invented question'])
  r.storage.db.prepare('DELETE FROM chats').run()
  ask('An invented later question')
  assert.deepEqual(sentToAi(r).map((s) => s.question), [null])
  r.close()
})

test('a send that provably never left the computer is not listed', () => {
  const r = rig()
  r.storage.settleSend(r.storage.recordSend({ kind: 'hour', provider: 'anthropic', ref: `hour:${T0}` }), 'unsent')
  assert.deepEqual(sentToAi(r), [])
  r.close()
})

test('each send and its outcome is announced, so an open Sent to AI refreshes', () => {
  const r = rig()
  const seen: string[] = []
  r.storage.bus.on((c) => seen.push(c.kind))
  r.storage.settleSend(r.storage.recordSend({ kind: 'hour', provider: 'anthropic', ref: `hour:${T0}` }), 'answered')
  assert.deepEqual(seen, ['ai_send', 'ai_send'])
  r.close()
})

test('a question deleted from the log is never replaced by a later read that took its id', () => {
  const r = rig()
  const read = (assistant: string, tool: string, query: string) =>
    Number(r.storage.db.prepare('INSERT INTO assistant_reads (assistant, at_wall_ms, tool, from_wall_ms, to_wall_ms, query) VALUES (?, ?, ?, ?, ?, ?)').run(assistant, r.clock.t, tool, T0, T0 + HOUR, query).lastInsertRowid)
  const first = read('Ask Daylens', 'ask', 'An invented first question')
  r.storage.recordSend({ kind: 'answer', provider: 'anthropic', ref: `read:${first}` })
  r.storage.db.prepare('DELETE FROM assistant_reads WHERE id = ?').run(first)
  r.clock.t += MIN
  assert.equal(read('Claude Code', 'search', 'an invented search'), first)
  r.clock.t += MIN
  assert.equal(read('Ask Daylens', 'ask', 'An invented later question'), first + 1)
  assert.deepEqual(sentToAi(r).map((s) => s.question), [null])
  r.close()
})

test('what was sent before sends were kept on their own is still listed, as answered, from the usage recorded for it, and its usage is left as it was', () => {
  const r = rig()
  r.storage.db.exec(`DROP TABLE ai_sends; DELETE FROM migrations WHERE name = 'ai_sends'`)
  r.clock.t = T0 + HOUR + 2 * MIN
  r.storage.recordUsage({ kind: 'hour', provider: 'claude-cli', model: 'm', input_tokens: 10, output_tokens: 5, cost_micro_usd: 0, ref: `hour:${T0}` })
  r.clock.t = T0 + HOUR + 20 * MIN
  r.storage.recordUsage({ kind: 'answer', provider: 'anthropic', model: 'm', input_tokens: 10, output_tokens: 5, cost_micro_usd: 90, ref: 'read:999' })
  const ledger = r.q('SELECT * FROM usage_ledger ORDER BY id')
  assert.deepEqual(applyMigrations(r.storage.db, STORAGE_MIGRATIONS), ['ai_sends'])
  assert.deepEqual(sentToAi(r).map(({ id: _, ...s }) => s), [
    { kind: 'answer', provider: 'anthropic', at_wall_ms: T0 + HOUR + 20 * MIN, hour_start_wall_ms: null, question: null, state: 'answered' },
    { kind: 'hour', provider: 'claude-cli', at_wall_ms: T0 + HOUR + 2 * MIN, hour_start_wall_ms: T0, question: null, state: 'answered' },
  ])
  assert.deepEqual(r.q('SELECT * FROM usage_ledger ORDER BY id'), ledger)
  r.close()
})

test('an hour sent while capture stopped, quit or crashed is listed as failed once capture starts again; a send still out in this run is sending', () => {
  const r = rig()
  r.storage.recordSend({ kind: 'hour', provider: 'claude-cli', ref: `hour:${T0}` })
  r.storage.recordSend({ kind: 'answer', provider: 'anthropic', ref: 'read:999' })
  assert.deepEqual(sentToAi(r).map((s) => [s.kind, s.state]), [['answer', 'sending'], ['hour', 'sending']], 'both are still out')
  r.close()
  const again = rig(r.dir)
  again.storage.start()
  assert.deepEqual(sentToAi(again).map((s) => [s.kind, s.state]), [['answer', 'sending'], ['hour', 'failed']], 'Ask’s sends are left to the reader, which makes them')
  again.close()
})

test('an Ask question or follow-up sent while the reader stopped or crashed is listed as failed once a reader starts again; an hour still out is left to capture', () => {
  const r = rig()
  r.storage.recordSend({ kind: 'hour', provider: 'codex', ref: `hour:${T0}` })
  r.storage.recordSend({ kind: 'rewrite', provider: 'codex', ref: 'read:998' })
  r.storage.settleSend(r.storage.recordSend({ kind: 'answer', provider: 'codex', ref: 'read:998' }), 'answered')
  r.storage.recordSend({ kind: 'answer', provider: 'codex', ref: 'read:999' })
  openLog(path.join(r.dir, DB_FILE))
  assert.deepEqual(sentToAi(r).map((s) => [s.kind, s.state]), [['answer', 'failed'], ['answer', 'answered'], ['rewrite', 'failed'], ['hour', 'sending']])
  r.close()
})
