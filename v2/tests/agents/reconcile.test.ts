import assert from 'node:assert/strict'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { AgentReader, homeRoots } from '../../capture/agents/reader.ts'
import type { AgentStore, HealthState } from '../../capture/agents/store.ts'
import { tmp } from './fixtures.ts'

test('missing folders report once and still report recovery and disappearance', async (t) => {
  const roots = homeRoots(tmp(), {}).map((root) => ({ ...root, poll: true }))
  const health = new Map<string, { state: HealthState; reason: string | null }>()
  const setHealth = t.mock.fn((_agent: string, dir: string, state: HealthState, reason: string | null) => {
    health.set(dir, { state, reason })
  })
  const store = { setHealth, healthFor: (_agent: string, dir: string) => health.get(dir) ?? null }
  const reader = new AgentReader(store as unknown as AgentStore, roots)
  t.after(() => reader.stop())
  await reader.start()
  assert.deepEqual(roots.map(({ dir }) => health.get(dir)?.state), ['not_found', 'not_found', 'not_found'])
  setHealth.mock.resetCalls()
  for (let i = 0; i < 60; i++) await reader['tick']()
  assert.equal(setHealth.mock.callCount(), 0)

  const { dir } = roots[0]!
  mkdirSync(dir, { recursive: true })
  await reader['tick']()
  assert.equal(health.get(dir)?.state, 'ok')
  renameSync(dir, dir + '-moved')
  await reader['tick']()
  assert.equal(health.get(dir)?.state, 'not_found')
  assert.equal(setHealth.mock.callCount(), 2)
})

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

test('a busy store defers both a missing folder and its recovery until the next check', async (t) => {
  const root = homeRoots(tmp(), {})[2]!
  const saved: HealthState[] = []
  const checked = t.mock.fn(() => true)
  let busy = true
  const store = {
    isDeletedSession: checked,
    healthFor: () => saved.length ? { state: saved.at(-1), reason: null } : null,
    setHealth: (_agent: string, _dir: string, state: HealthState) => {
      if (busy) throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' })
      saved.push(state)
    },
  } as unknown as AgentStore
  const logs: string[] = []
  const reader = new AgentReader(store, [{ ...root, poll: true }], { log: (msg) => logs.push(msg) })
  t.after(() => reader.stop())
  await reader.start()
  busy = false
  await reader['tick']()
  assert.deepEqual(saved, ['not_found'])
  mkdirSync(root.dir, { recursive: true })
  writeFileSync(path.join(root.dir, 'rollout-new.jsonl'), '')
  busy = true
  await reader['tick']()
  busy = false
  await reader['tick']()
  assert.deepEqual(saved, ['not_found', 'ok'])
  assert.equal(checked.mock.callCount(), 1)
  assert.equal(logs.filter((line) => line.includes('SQLITE_BUSY')).length, 2)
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
