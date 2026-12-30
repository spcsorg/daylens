process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { ChatHost } from '../../app/reader/chat.ts'
import type { ChatHarness, Cli, Harness } from '../../app/shared/chat.ts'
import { pickedAi } from '../../app/shared/firm.ts'
import { DB_FILE } from '../../capture/store.ts'
import { Reader } from '../../retrieval/reader.ts'
import { rig } from '../storage/support.ts'
import { aiStream } from '../support/aiStream.ts'
import { standIns } from '../support/standIns.ts'

standIns()

test('a firm’s Chat offers and asks only the AI it picked, and follows when it picks another', async () => {
  const r = rig()
  r.store.flush()
  const file = path.join(r.dir, DB_FILE)
  const reader = Reader.open(file)
  let posted = 0
  const post = () => (posted++, Promise.resolve(Response.json({ error: 'off' }, { status: 403 })))
  const host = new ChatHost(reader, file, () => false, () => {}, { post, ai: 'codex' })
  const offers = async () => ((await host.handle({ q: 'chat_harnesses' })) as ChatHarness[]).map((h) => [h.id, h.state])
  const ask = (harness: Harness) => host.handle({ q: 'chat_ask', chat_id: null, question: 'Hello?', pick: { harness, model: 'any', effort: null } })
  const refused = async (...all: Harness[]) => {
    for (const harness of all) await assert.rejects(async () => ask(harness), /Your firm changed the AI/)
  }
  assert.deepEqual(await offers(), [['codex', 'ready']])
  await refused('claude', 'daylens')
  host.follow('claude')
  await refused('codex', 'daylens')
  host.follow(null, 'daylens')
  assert.deepEqual(await offers(), [['daylens', 'ready']])
  await refused('claude', 'codex')
  assert.equal(posted, 0)
  host.close()
  reader.close()
  r.close()
})

test('a choice this version doesn’t know, or none, is no choice', () => {
  const said: [unknown, Cli | null][] = [['claude', 'claude'], ['codex', 'codex'], [null, null], [undefined, null], ['gemini', null]]
  for (const [ai, picked] of said) assert.equal(pickedAi({ ai: ai as Cli }), picked)
  assert.equal(pickedAi(null), null)
})

test('a signed-in Claude Code account takes priority, even if firm Claude was previously offered', async () => {
  const r = rig()
  r.store.flush()
  const file = path.join(r.dir, DB_FILE)
  const reader = Reader.open(file)
  let posted = 0
  const post = () => (posted++, Promise.resolve(Response.json({ error: 'off' }, { status: 403 })))
  const host = new ChatHost(reader, file, () => false, () => {}, { post, ai: 'claude', hosted: 'claude-first' })
  const pick = { harness: 'daylens', model: 'claude-first', effort: null } as const
  try {
    await assert.rejects(host.handle({ q: 'chat_ask', chat_id: null, question: 'Hello?', pick }), /Claude Code/)
    host.follow(null)
    await assert.rejects(host.handle({ q: 'chat_retry', exchange_id: 1, pick }), /Your firm changed/)
    assert.equal(posted, 0)
  } finally {
    host.close()
    reader.close()
    r.close()
  }
})

test('a queued question, retry or lookup never posts after the owner turns firm Chat off', async () => {
  const r = rig()
  r.store.flush()
  const file = path.join(r.dir, DB_FILE)
  const reader = Reader.open(file)
  let posted = 0
  const done = Promise.withResolvers<void>()
  const post = async () => {
    posted++
    host.follow(null)
    return new Response(aiStream([{ type: 'tool_use', id: 't1', name: 'get_apps', input: { from: '2026-01-01', to: '2026-01-02' } }]), { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const host = new ChatHost(reader, file, () => false, (e) => { if (e.e === 'chat_done') done.resolve() }, { post, ai: null, hosted: 'daylens' })
  const pick = { harness: 'daylens', model: 'daylens', effort: null } as const
  const ask = () => host.handle({ q: 'chat_ask', chat_id: null, question: 'What did I do?', pick })
  try {
    await ask()
    await done.promise
    assert.equal(posted, 1)
    await assert.rejects(ask(), /Your firm changed/)
    await assert.rejects(host.handle({ q: 'chat_retry', exchange_id: 1, pick }), /Your firm changed/)
    assert.equal(posted, 1)
  } finally {
    host.close()
    reader.close()
    r.close()
  }
})
