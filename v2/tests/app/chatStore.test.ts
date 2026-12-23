import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Exchange } from '../../app/shared/chat.ts'

// The store reads window.daylens and localStorage as it loads.
let hear: (e: unknown) => void = () => {}
const answers = new Map<number, PromiseWithResolvers<Exchange[]>>()
const exchange = (id: number, chat_id: number): Exchange => ({ id, chat_id, question: `Question ${id}`, asked_ms: 0, harness: 'claude', model: 'opus', effort: null, state: 'answered', answer: 'Yes.', sources: [], lookups: [], worked_ms: 1, resets_ms: null, outdated: false })
Object.assign(globalThis, {
  localStorage: { getItem: () => JSON.stringify({ harness: 'claude', model: 'opus', effort: null, name: 'Opus' }), setItem: () => {} },
  window: {
    daylens: {
      onReader: (f: typeof hear) => (hear = f, () => {}),
      query: (q: { q: string; chat_id?: number }) => {
        if (q.q === 'chat') return (answers.get(q.chat_id!) ?? answers.set(q.chat_id!, Promise.withResolvers()).get(q.chat_id!)!).promise
        if (q.q === 'chat_ask') return Promise.resolve({ ...exchange(50, 9), state: 'answering', answer: null })
        return Promise.resolve(q.q === 'chats' ? [] : null)
      },
    },
  },
})
const { ask, get, open, remove, set } = await import('../../app/renderer/src/screens/chat/store.ts')

test('the conversation clicked last is the one shown, whichever is read first', async () => {
  const [a, b] = [open(1), open(2)]
  answers.get(2)!.resolve([exchange(20, 2)])
  await b
  answers.get(1)!.resolve([exchange(10, 1)])
  await a
  assert.equal(get().chat, 2)
})

test('history deleted in the background leaves the person on Agents', async () => {
  set({ tab: 'agents' })
  hear({ e: 'changed', kinds: ['deletion'] })
  await new Promise((r) => setTimeout(r))
  assert.equal(get().tab, 'agents')
})

test('a question asked while the conversation is read again stays on screen, and one deleted mid-answer is over', async () => {
  answers.delete(2)
  hear({ e: 'changed', kinds: ['correction'] })
  await ask('Another?')
  answers.get(2)!.resolve([exchange(20, 2)])
  await new Promise((r) => setTimeout(r))
  assert.ok(get().exchanges.some((x) => x.id === 50))
  assert.equal(get().answering.size, 1)
  await remove(9)
  hear({ e: 'chat_done', exchange: { ...exchange(50, 9), state: 'stopped', answer: null } })
  assert.deepEqual([get().answering.size, get().live.size, get().chat], [0, 0, null])
})
