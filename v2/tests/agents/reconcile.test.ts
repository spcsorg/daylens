import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { AgentReader } from '../../capture/agents/reader.ts'
import type { AgentStore } from '../../capture/agents/store.ts'
import { tmp } from './fixtures.ts'

test('only later scans need stored sizes, and only changed logs go back to the reader', { timeout: 5000 }, async (t) => {
  const dir = tmp()
  const empty = path.join(dir, 'rollout-empty.jsonl')
  const changed = path.join(dir, 'rollout-changed.jsonl')
  writeFileSync(empty, '')
  writeFileSync(changed, '')
  const sizes = new Map([[empty, 0], [changed, 0]])
  const sourcesUnder = t.mock.fn(() => sizes)
  const checked: string[] = []
  const found = Promise.withResolvers<void>()
  const store = {
    healthFor: () => null,
    setHealth: () => {},
    sourcesUnder,
    isDeletedSession: (_agent: string, session: string) => {
      checked.push(session)
      if (sourcesUnder.mock.callCount()) found.resolve()
      return true
    },
  } as unknown as AgentStore
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const reader = new AgentReader(store, [{ agent: 'codex', dir, layout: 'codex_archive', poll: true }])
  await reader.start()
  assert.equal(sourcesUnder.mock.callCount(), 0)
  assert.deepEqual(checked.sort(), ['rollout-changed', 'rollout-empty'])
  checked.length = 0
  writeFileSync(changed, '{}\n')
  t.mock.timers.tick(60_000)
  await found.promise
  await reader.settle()
  await reader.stop()
  assert.deepEqual(checked, ['rollout-changed'])
})

test('slow discovery cannot pile up more scans, and stopping during one leaves no timer', async (t) => {
  const clock = t.mock.timers
  clock.enable({ apis: ['setInterval', 'setTimeout'] })
  const gate = Promise.withResolvers<void>()
  let calls = 0
  const reader = new AgentReader({} as AgentStore, [], {
    discover: async () => {
      if (++calls > 1) await gate.promise
      return []
    },
  })
  await reader.start()
  clock.tick(5 * 60_000)
  assert.equal(calls, 2)
  gate.resolve()
  await setImmediate()
  clock.tick(60_000)
  assert.equal(calls, 3)
  await reader.stop()
  await setImmediate()
  clock.tick(60_000)
  assert.equal(calls, 3)
})
