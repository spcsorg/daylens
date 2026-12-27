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
  host.follow(null)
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
