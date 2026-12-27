process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { ChatHost } from '../../app/reader/chat.ts'
import type { Cli, Exchange, Pick } from '../../app/shared/chat.ts'
import { DB_FILE } from '../../capture/store.ts'
import { Reader } from '../../retrieval/reader.ts'
import { standIns } from '../support/standIns.ts'
import { rig } from '../storage/support.ts'

const { running, quiet } = standIns()
const PICKS: (Pick & { harness: Cli })[] = [{ harness: 'claude', model: 'opus', effort: 'low' }, { harness: 'codex', model: 'gpt-a', effort: 'low' }]

function setup() {
  const r = rig()
  r.store.flush()
  const file = path.join(r.dir, DB_FILE)
  const reader = Reader.open(file)
  let off = false
  const ended: Exchange[] = []
  const host = new ChatHost(reader, file, () => off, (e) => void (e.e === 'chat_done' && ended.push(e.exchange)))
  return {
    host, ended,
    ask: async (pick: Pick) => (await host.handle({ q: 'chat_ask', chat_id: null, question: 'Hello?', pick })) as Exchange,
    turnOff: () => { off = true; host.turnedOff() },
    close: () => (host.close(), reader.close(), r.close()),
  }
}

/** How many are left once they have had a moment to go. */
async function left(name: Cli, most: number): Promise<number> {
  for (let i = 0; i < 100 && running(name) > most; i++) await wait(50)
  await wait(300)
  return running(name)
}

/** Whether one is running, once it has had time to start: a busy computer can take seconds. */
async function started(name: Cli): Promise<boolean> {
  for (let i = 0; i < 200 && running(name) === 0; i++) await wait(50)
  return running(name) > 0
}

for (const pick of PICKS)
  test(`${pick.harness}: stopping at any moment leaves nothing answering behind`, async () => {
    const s = setup()
    // Codex keeps its one server for the next question; Claude Code runs once per question, so keeps none.
    const kept = pick.harness === 'codex' ? 1 : 0
    // From before the command is even found to well into the answer.
    for (const ms of [0, 1, 5, 20, 80, 400, 1200]) {
      const { id } = await s.ask(pick)
      if (ms) await wait(ms)
      await s.host.handle({ q: 'chat_stop', exchange_id: id })
      for (let i = 0; i < 200 && !s.ended.some((x) => x.id === id); i++) await wait(50)
      assert.equal(s.ended.find((x) => x.id === id)?.state, 'stopped', `after ${ms} ms`)
      const n = await left(pick.harness, kept)
      assert.ok(n <= kept, `${n} left after stopping at ${ms} ms`)
    }
    s.close()
    assert.equal(await left(pick.harness, 0), 0)
  })

for (const step of ['model/list', 'account/read', 'config/read', 'thread/start'])
  test(`codex: stopping takes at once while Codex says nothing to ${step}`, async () => {
    const s = setup()
    quiet(step, true)
    try {
      const { id } = await s.ask(PICKS[1]!)
      assert.ok(await started('codex'))
      await wait(300)
      await s.host.handle({ q: 'chat_stop', exchange_id: id })
      await wait(100)
      assert.equal(s.ended.find((x) => x.id === id)?.state, 'stopped')
    } finally {
      quiet(step, false)
      s.close()
    }
    assert.equal(await left('codex', 0), 0)
  })

for (const pick of PICKS)
  test(`${pick.harness}: choosing No AI ends the answer being written and the one kept waiting`, async () => {
    const s = setup()
    await s.host.handle({ q: 'chat_warm', pick })
    const { id } = await s.ask(pick)
    assert.ok(await started(pick.harness))
    await s.host.handle({ q: 'chat_warm', pick })
    s.turnOff()
    assert.equal(await left(pick.harness, 0), 0)
    assert.equal(s.ended.find((x) => x.id === id)?.state, 'stopped')
    await s.ask(pick)
    await s.host.handle({ q: 'chat_warm', pick })
    assert.equal(await left(pick.harness, 0), 0)
    assert.equal(s.ended.at(-1)?.state, 'off')
    s.close()
  })
