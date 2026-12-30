import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Exchange } from '../../app/shared/chat.ts'

// The store reads window.daylens and localStorage as it loads.
let hear: (e: unknown) => void = () => {}
const asked: [number | null, string][] = []
let refuses = false
let listed = 0
let offered: object[] | Promise<object[]> = [{ id: 'claude', state: 'ready', models: [{ id: 'newer', name: 'Newer', efforts: [], is_default: true }] }]
let held: PromiseWithResolvers<void> | null = null
const retried = Promise.withResolvers<Exchange>()
const answers = new Map<number, PromiseWithResolvers<Exchange[]>>()
const exchange = (id: number, chat_id: number): Exchange => ({ id, chat_id, question: `Question ${id}`, asked_ms: 0, harness: 'claude', model: 'opus', effort: null, state: 'answered', answer: 'Yes.', sources: [], lookups: [], worked_ms: 1, resets_ms: null, outdated: false })
Object.assign(globalThis, {
  localStorage: { getItem: () => JSON.stringify({ harness: 'claude', model: 'opus', effort: null, name: 'Opus' }), setItem: () => {} },
  window: {
    daylens: {
      onReader: (f: typeof hear) => (hear = f, () => {}),
      query: (q: { q: string; chat_id?: number | null; question?: string }) => {
        if (q.q === 'chat') return (answers.get(q.chat_id!) ?? answers.set(q.chat_id!, Promise.withResolvers()).get(q.chat_id!)!).promise
        if (q.q === 'chat_harnesses') return Promise.resolve(offered)
        if (q.q === 'chat_retry') return retried.promise
        if (q.q === 'chat_ask' && refuses) return Promise.reject(new Error('Not now.'))
        if (q.q === 'chat_ask') {
          asked.push([q.chat_id ?? null, q.question!])
          const x = { ...exchange(49 + asked.length, q.chat_id ?? 9), question: q.question, state: 'answering', answer: null }
          return Promise.resolve(held?.promise).then(() => x)
        }
        if (q.q === 'chats') listed++
        if (q.q === 'chats' && refuses) return Promise.reject(new Error('Not now.'))
        return Promise.resolve(q.q === 'chats' ? [] : null)
      },
    },
  },
})
const { acceptFirmClaude, ask, get, loadDays, loadHarnesses, open, remove, retry, set, start, type, unwait, wait } = await import('../../app/renderer/src/screens/chat/store.ts')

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
  await remove(2)
  hear({ e: 'chat_done', exchange: { ...exchange(50, 2), state: 'stopped', answer: null } })
  assert.deepEqual([get().answering.size, get().live.size, get().chat], [0, 0, null])
})

const idle = () => new Promise((r) => setTimeout(r))
const land = (id: number, chat: number, state: Exchange['state'] = 'answered') => hear({ e: 'chat_done', exchange: { ...exchange(id, chat), state } })

test('a question sent mid-answer goes out when the answer lands, to its own conversation', async () => {
  await open(null)
  asked.length = 0
  await ask('First?')
  const { chat, exchanges } = get()
  wait('Second?')
  assert.deepEqual(asked, [[null, 'First?']])
  await open(null)
  land(exchanges[0]!.id, chat!)
  await idle()
  assert.deepEqual(asked.at(-1), [chat, 'Second?'])
  assert.equal(get().next.size, 0)
  assert.equal(get().chat, null, 'the person stays where they went')
  hear({ e: 'chat_text', exchange_id: 51, text: 'You ', sources: [] })
  assert.equal(get().live.get(51)?.text, 'You ', 'and finds it being written when they go back')
  await remove(chat!)
})

test('the list is read again when an answer lands, which can name its chat', async () => {
  await open(null)
  await ask('hi')
  const { chat, exchanges } = get()
  listed = 0
  land(exchanges[0]!.id, chat!)
  assert.equal(listed, 1)
  await remove(chat!)
})

test('a list that can’t be read says so, and is there again once it can', async () => {
  refuses = true
  await loadDays()
  assert.deepEqual([get().days, get().daysFailed], [null, true])
  refuses = false
  await loadDays()
  assert.deepEqual([get().days, get().daysFailed], [[], false])
})

test('a waiting question comes back to the box when the answer is stopped, or when asked for', async () => {
  await open(null)
  await ask('First?')
  const { chat, exchanges } = get()
  asked.length = 0
  wait('Second?')
  type('and more')
  land(exchanges[0]!.id, chat!, 'stopped')
  assert.equal(get().drafts.get(chat), 'Second?\nand more')
  wait('Third?')
  type('')
  unwait(chat!)
  assert.equal(get().drafts.get(chat), 'Third?')
  assert.equal(asked.length, 0)
  await remove(chat!)
  assert.equal(get().drafts.has(chat), false)
})

test('what is typed stays with its conversation', async () => {
  await open(null)
  type('For a new chat')
  answers.delete(3)
  const opening = open(3)
  answers.get(3)!.resolve([exchange(30, 3)])
  await opening
  assert.equal(get().drafts.get(3), undefined)
  type('For the third')
  await open(null)
  assert.equal(get().drafts.get(null), 'For a new chat')
  type('')
})

test('a waiting question that can’t go out comes back to the box, before what was typed since', async () => {
  await open(null)
  await ask('First?')
  const { chat, exchanges } = get()
  wait('Second?')
  type('typed since')
  refuses = true
  land(exchanges[0]!.id, chat!)
  await idle()
  refuses = false
  assert.equal(get().drafts.get(chat), 'Second?\ntyped since')
  assert.equal(get().failed?.message, 'Not now.', 'and the person is told')
  set({ failed: null })
  await remove(chat!)
})

test('a retry that starts after the person left doesn’t pull them back', async () => {
  answers.delete(3)
  const opening = open(3)
  answers.get(3)!.resolve([exchange(30, 3)])
  await opening
  const again = retry(get().exchanges[0]!)
  await open(null)
  type('A new thought')
  retried.resolve({ ...exchange(30, 3), state: 'answering', answer: null })
  await again
  assert.deepEqual([get().chat, get().drafts.get(null), get().answering.get(30)], [null, 'A new thought', 3])
  type('')
  land(30, 3)
})

test('a question waiting in a chat that goes with deleted history stays in the box', async () => {
  await open(null)
  await ask('First?')
  const { chat, exchanges } = get()
  wait('Second?')
  answers.set(chat!, Promise.withResolvers())
  hear({ e: 'changed', kinds: ['deletion'] })
  land(exchanges[0]!.id, chat!, 'changed')
  answers.get(chat!)!.resolve([])
  await idle()
  assert.deepEqual([get().chat, get().drafts.get(null), get().next.size], [null, 'Second?', 0])
  type('')
})

test('what is typed after a new chat’s first question goes with it, even when another chat has opened since', async () => {
  await open(null)
  held = Promise.withResolvers()
  const sending = ask('First?')
  type('and then?')
  answers.delete(3)
  const opening = open(3)
  answers.get(3)!.resolve([exchange(30, 3)])
  await opening
  held.resolve()
  await sending
  held = null
  assert.deepEqual([get().chat, get().drafts.get(9), get().drafts.has(null)], [3, 'and then?', false])
  await remove(9)
})

test('a question brought from another screen opens a new chat, and is brought once', async () => {
  start('What was I doing?', 5)
  assert.deepEqual([get().chat, get().drafts.get(null), get().placed], [null, 'What was I doing?', 5])
  type('')
})

test('only an answer is announced as one, not a question that was stopped or failed', async () => {
  await open(null)
  const landed = async (state: Exchange['state']) => {
    set({ ready: false })
    await ask('First?')
    const { chat, exchanges } = get()
    land(exchanges.at(-1)!.id, chat!, state)
    await remove(chat!)
    return get().ready
  }
  assert.deepEqual([await landed('stopped'), await landed('changed'), await landed('limit'), await landed('answered')], [false, false, false, true])
})

test('an answer that failed because its model is gone leaves one still offered to retry with', async () => {
  assert.equal(get().pick?.model, 'opus')
  hear({ e: 'chat_done', exchange: { ...exchange(80, 8), state: 'no_model', answer: null } })
  await new Promise((r) => setTimeout(r))
  assert.equal(get().pick?.model, 'newer')
})

test('with one AI, the firm’s, Chat uses it as soon as it is ready and nothing before', async () => {
  set({ pick: null })
  offered = [{ id: 'codex', state: 'signed_out', models: [] }]
  await loadHarnesses()
  assert.equal(get().pick, null)
  offered = [{ id: 'codex', state: 'ready', models: [{ id: 'gpt', name: 'GPT', efforts: ['low'], is_default: true }] }]
  hear({ e: 'chat_ai' })
  await idle()
  assert.deepEqual([get().pick?.harness, get().pick?.model], ['codex', 'gpt'])
})

test('a list of AIs that comes back late never replaces a newer one', async () => {
  const late = Promise.withResolvers<object[]>()
  offered = late.promise
  const first = loadHarnesses()
  offered = [{ id: 'claude', state: 'ready', models: [{ id: 'opus', name: 'Opus', efforts: [], is_default: true }] }]
  await loadHarnesses()
  late.resolve([{ id: 'codex', state: 'ready', models: [{ id: 'gpt', name: 'GPT', efforts: [], is_default: true }] }])
  await first
  assert.deepEqual([get().harnesses?.map((h) => h.id), get().pick?.harness], [['claude'], 'claude'])
})

test('offering firm Claude never sends a question and a sign-in ends the choice', async () => {
  const before = asked.length
  const absent = [{ id: 'claude', state: 'not_installed', models: [], firmOffer: true }]
  offered = absent
  await loadHarnesses()
  assert.equal(get().pick, null)
  await ask('What did I do today?')
  acceptFirmClaude()
  await loadHarnesses()
  assert.equal(get().pick?.model, 'claude-first')
  assert.equal(asked.length, before)
  offered = [{ id: 'claude', state: 'ready', models: [{ id: 'opus', name: 'Opus', efforts: [], is_default: true }] }]
  await loadHarnesses()
  assert.equal(get().pick?.harness, 'claude')
  offered = absent
  await loadHarnesses()
  assert.equal(get().pick, null)
  assert.equal(asked.length, before)
})
