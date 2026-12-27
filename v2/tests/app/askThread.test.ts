// How the reader takes a question asked in a conversation: what makes it another question, and what it refuses.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answer as ask, askedAs, setModel } from '../../app/reader/ask.ts'
import { askFailure } from '../../app/shared/ai.ts'
import { parseEarlier } from '../../app/shared/conversation.ts'

const stamp = { changes: 7, deletions: 2 }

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
