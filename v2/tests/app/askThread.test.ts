// What Ask's thread sends with a question: every exchange before it that the person saw succeed, whole, each with when it
// was asked and the record it was answered from, and after a correction none of their answers.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answer as ask, askedAs, setModel } from '../../app/reader/ask.ts'
import { beginTurn, corrected, earlierOf, type Turn } from '../../app/renderer/src/screens/ask/thread.ts'
import { askFailure, type AskResult } from '../../app/shared/ai.ts'
import { parseEarlier } from '../../app/shared/conversation.ts'

const none = { pages: [], files: [], windows: [], hours: [], more: [], looser: false }
const stamp = { changes: 7, deletions: 2 }
const answer = (text: string): AskResult => ({ kind: 'answer', statements: [{ text, cites: [] }], visual: null, dropped: 0, withdrawn: 0, results: none, stamp })
const turn = (id: number, question: string, over: Partial<Turn> = {}): Turn => ({ id, question, asked_at: 1000 * id, reading: false, streamed: [], result: null, error: null, stale: false, outdated: null, ...over })

test('a question carries the answered and searched exchanges before it, a failed one with its search results too, never a pending, errored, unanswered or outdated one', () => {
  const thread = [
    turn(1, 'what did I do on the pricing memo?', { result: answer('You drafted the pricing memo.') }),
    turn(2, 'and the invoices?', { error: 'Daylens couldn’t answer that. Try again.' }),
    turn(3, 'anything on the bakery site?', { result: { kind: 'no_answer', missing: null, results: none, stamp } }),
    turn(4, 'invoice 1042', { result: { kind: 'search_only', results: none, stamp } }),
    turn(5, 'what about Kestrel?', { stale: true }),
    turn(6, 'still going'),
  ]
  assert.deepEqual(earlierOf(thread), [
    { question: 'what did I do on the pricing memo?', answer: 'You drafted the pricing memo.', asked_at: 1000, stamp },
    { question: 'invoice 1042', answer: null, asked_at: 4000, stamp },
  ])
  const failed = turn(7, 'what did I do on the budget?', { result: { kind: 'failed', message: 'Daylens couldn’t answer that.', results: none, stamp } })
  assert.deepEqual(earlierOf([...thread, failed]).at(-1), { question: 'what did I do on the budget?', answer: null, asked_at: 7000, stamp })
})

test('a question carries every exchange before it, whole, however long the thread', () => {
  const long = 'word '.repeat(1000).trim()
  const thread = Array.from({ length: 40 }, (_, i) => turn(i + 1, `question ${i} ${'q'.repeat(700)}`, { result: answer(long) }))
  const kept = earlierOf(thread)
  assert.deepEqual(kept.map((e) => e.question), thread.map((t) => t.question))
  assert.ok(kept.every((e) => e.answer === long))
  const twice: AskResult = { kind: 'answer', statements: [{ text: 'First.', cites: [] }, { text: 'Second.', cites: [] }], visual: null, dropped: 0, withdrawn: 0, results: none, stamp }
  assert.equal(earlierOf([turn(1, 'q', { result: twice })])[0]!.answer, 'First. Second.', 'statements are joined as they were shown')
})

test('a retry stays in place and sees only the preceding turns, even when IDs no longer follow question order', () => {
  const first = turn(4, 'Earlier today?', { result: answer('The pricing memo.') })
  const failed = turn(2, 'How long?', { error: 'Try again.' })
  const last = turn(3, 'Yesterday?', { result: answer('The budget.') })
  const retry = beginTurn([first, failed, last], 5, failed)!
  assert.deepEqual(retry.earlier, earlierOf([first]))
  assert.equal(retry.asked_at, failed.asked_at)
  assert.deepEqual(retry.next, [first, turn(5, failed.question, { asked_at: failed.asked_at }), last])
  assert.equal('earlier' in retry.next[1]!, false)
  assert.equal(beginTurn([], 6, failed), null, 'saving a key after a deletion cannot resurrect the question')
})

test('a correction drops every answer, shown or carried, and keeps the questions for a retry and for the next question', () => {
  const carried = { question: 'what did I do on the pricing memo?', answer: 'You drafted the pricing memo.', asked_at: 1000, stamp }
  const thread = [turn(1, carried.question, { result: answer(carried.answer) }), turn(2, 'How long did that take?', { result: answer('About an hour.') })]
  const after = corrected(thread)
  assert.ok(after.every((t) => t.stale && t.result === null))
  assert.deepEqual(beginTurn(after, 3, after[1]!)!.earlier, [{ ...carried, answer: null }])
  assert.deepEqual(earlierOf(after), [{ ...carried, answer: null }, { question: 'How long did that take?', answer: null, asked_at: 2000, stamp }], 'a new question still knows what was asked, and when')
  assert.deepEqual(earlierOf(corrected(after)), earlierOf(after), 'a second correction keeps them too')
})

test('the reader answers again when the conversation before a question differs, and not when only what is never sent does', () => {
  const now = new Date(2030, 2, 4, 15).getTime()
  const memo = [{ question: 'what did I do on the pricing memo?', answer: 'You drafted it.', asked_at: now - 60_000, stamp }]
  const invoice = [{ question: 'what did I do on invoice 1042?', answer: 'You sent it.', asked_at: now - 60_000, stamp }]
  const q = 'How long did that take?'
  assert.notEqual(askedAs(q, memo, now), askedAs(q, invoice, now))
  assert.notEqual(askedAs(q, memo, now), askedAs(q, [], now))
  assert.notEqual(askedAs(q, [{ ...memo[0]!, answer: null }], now), askedAs(q, memo, now))
  assert.notEqual(askedAs(q, [{ ...memo[0]!, stamp: { changes: 8, deletions: 2 } }], now), askedAs(q, memo, now), 'answered from another record')
  assert.notEqual(askedAs(q, [{ ...memo[0]!, asked_at: now - 86_400_000 }], now), askedAs(q, memo, now), 'asked on another day')
  assert.equal(askedAs(`${q} `, memo, now), askedAs(q.toLowerCase(), memo, now))
  assert.notEqual(askedAs(q, memo, now), askedAs(q, memo, now + 24 * 3_600_000), 'today is another day after midnight')
  const older = Array.from({ length: 10 }, (_, i) => ({ question: `question ${i}`, answer: null, asked_at: now - 3_600_000, stamp }))
  assert.equal(askedAs(q, [...older, ...memo], now).length, askedAs(q, [], now).length, 'cache keys stay the same size as the thread grows')
  assert.notEqual(askedAs(q, [...older, ...memo], now), askedAs(q, [...older.slice(5), ...memo], now), 'every exchange is sent, so an older one makes it another question')
})


test('the reader takes a whole conversation as it came, refuses a malformed one, and keeps nothing else it carried', () => {
  const whole = Array.from({ length: 12 }, (_, i) => ({ question: `question ${i}`, answer: i % 2 ? null : 'x'.repeat(5000), asked_at: 1000 * i, stamp }))
  assert.deepEqual(parseEarlier(whole), whole)
  assert.deepEqual(parseEarlier([{ ...whole[0]!, extra: 'not sent', stamp: { ...stamp, more: 1 } }]), [whole[0]])
  for (const bad of [null, 'text', {}, [null], [{ ...whole[0]!, question: 5 }], [{ ...whole[0]!, answer: undefined }], [{ ...whole[0]!, asked_at: Number.NaN }], [{ ...whole[0]!, stamp: { changes: 1.5, deletions: 2 } }], [{ ...whole[0]!, stamp: null }]]) {
    assert.throws(() => parseEarlier(bad), TypeError, JSON.stringify(bad))
  }
})

test('provider and record-change failures give a stable action the person can take', () => {
  assert.equal(askFailure('The provider did not answer: unexpected response'), 'Ask Daylens couldn’t answer that. Try again.')
  assert.match(askFailure('The provider did not answer: credit balance is too low'), /out of credit/)
  assert.equal(askFailure('The provider did not answer: the API key was refused'), 'Anthropic didn’t accept your key. Check it in Settings.')
  assert.match(askFailure('Your record changed. Ask again.'), /record changed/)
})

test('a question asked before the saved key is read asks for it, and goes ahead once it comes or can’t be read', async () => {
  const told: string[] = []
  const replies: unknown[] = []
  const port = { postMessage: (m: unknown) => replies.push(m) } as never
  setModel(1, null, undefined, undefined, true)
  const asking = ask(null as never, port, 1, { q: 'ask', ask_id: 1, question: 'what did I do today?', asked_at: 1000, earlier: [] }, undefined, (e) => told.push(e.e))
  await new Promise((r) => setImmediate(r))
  assert.deepEqual([told, replies], [['ai_key_needed'], []])
  setModel(2, null, undefined, undefined, true)
  await new Promise((r) => setImmediate(r))
  assert.equal(replies.length, 0, 'still not read')
  setModel(3, null)
  await asking
  assert.equal(replies.length, 1)
})
