import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { answerOver, askOver, type Port } from '../../app/shared/chatPort.ts'
import type { Turn } from '../../retrieval/chat.ts'
import { askDaylens, type Post } from '../../retrieval/chatDaylens.ts'
import { aiStream } from '../support/aiStream.ts'

const asPort = (p: MessagePort): Port => ({
  postMessage: (m) => p.postMessage(m),
  on: (event: 'message' | 'close', fn: (e: never) => void) => p.on(event, (data?: unknown) => fn({ data } as never)),
  start: () => p.start(),
})

/** Runs one question against a server whose replies are given in order, across the same two ends the app has. */
async function run(replies: (Response | Error | ((signal: AbortSignal) => Promise<Response>))[], stopAfter?: string) {
  const { port1, port2 } = new MessageChannel()
  const bodies: Record<string, any>[] = []
  const send: Post = async (body, signal) => {
    bodies.push(JSON.parse(body))
    const reply = replies.shift()!
    if (reply instanceof Error) throw reply
    return typeof reply === 'function' ? reply(signal) : reply
  }
  answerOver(asPort(port2), send)
  const stop = new AbortController()
  const log: string[] = []
  const turn: Turn = {
    system: 'Answer.', message: 'What did I do?', model: 'daylens', effort: null, signal: stop.signal,
    tools: [{ name: 'get_day', description: 'A day', inputSchema: { type: 'object', properties: {} } }],
    lookup: async (tool, args) => (log.push(`${tool} ${JSON.stringify(args)}`), 'found ' + JSON.stringify(args)),
    onText: (text) => {
      log.push(text)
      if (text === stopAfter) stop.abort()
    },
    sending: () => log.push('sending'),
    unsent: () => log.push('unsent'),
  }
  try {
    return { out: await askDaylens(askOver(asPort(port1)), turn), bodies, log }
  } finally {
    port1.close()
  }
}

const sse = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })

test('lookups run here, go back together with what the AI said exactly as it came, and its answer streams', async () => {
  const thought = { type: 'thinking' as const, thinking: 'Two days.', signature: 'signed' }
  const calls = ['2031-03-03', '2031-03-04'].map((date, i) => ({ type: 'tool_use' as const, id: 't' + i, name: 'get_day', input: { date } }))
  const { out, bodies, log } = await run([sse(aiStream([thought, ...calls])), sse(aiStream([{ type: 'text', text: 'You wrote the audit memo — é.' }]))])
  assert.deepEqual(out, { state: 'answered', text: 'You wrote the audit memo — é.', usage: { model: 'claude-test', input: 200, output: 40 } })
  assert.deepEqual(log, ['sending', 'get_day {"date":"2031-03-03"}', 'get_day {"date":"2031-03-04"}', 'You wrote th', 'e audit memo', ' — é.'])
  assert.deepEqual([bodies[0]!.system, bodies[0]!.messages, bodies[0]!.tools[0].name], ['Answer.', [{ role: 'user', content: 'What did I do?' }], 'get_day'])
  const [, said, found] = bodies[1]!.messages
  assert.deepEqual(said, { role: 'assistant', content: [thought, ...calls] })
  assert.deepEqual(found, { role: 'user', content: calls.map((c) => ({ type: 'tool_result', tool_use_id: c.id, content: 'found ' + JSON.stringify(c.input) })) })
})

test('each refusal says what it is, is asked once, and counts as sent only when the AI may have had it', async () => {
  const no = (status: number, body: object) => Response.json(body, { status })
  for (const [reply, out, sent] of [
    [no(402, { error: 'cap', scope: 'person', resets_ms: 5, message: 'Used' }), { state: 'limit', resets_ms: 5 }, false],
    [no(403, { error: 'off' }), { state: 'not_on' }, false],
    [no(401, { error: 'denied' }), { state: 'signed_out' }, false],
    [no(404, {}), { state: 'not_on' }, false],
    [no(413, { error: 'too_long' }), { state: 'too_long' }, false],
    [no(400, { error: 'invalid' }), { state: 'failed' }, false],
    [no(503, { error: 'busy' }), { state: 'busy' }, true],
    [no(502, { error: 'failed' }), { state: 'failed' }, true],
    [new Error('offline'), { state: 'unreachable' }, true],
  ] as const) {
    const r = await run([reply])
    assert.deepEqual(r.out, out)
    assert.equal(r.bodies.length, 1)
    assert.deepEqual(r.log, sent ? ['sending'] : ['sending', 'unsent'])
  }
})

test('an answer that breaks off, is cut short or never settles is not shown as one', async () => {
  const whole = aiStream([{ type: 'text', text: 'You wrote the audit memo.' }])
  assert.deepEqual((await run([sse(whole.slice(0, whole.indexOf('event: message_delta')))])).out, { state: 'unreachable' })
  assert.deepEqual((await run([sse(whole.slice(0, whole.indexOf('event: content_block_stop')) + 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n')])).out, { state: 'busy' })
  assert.deepEqual((await run([sse(aiStream([{ type: 'text', text: 'You wrote' }], 'max_tokens'))])).out, { state: 'failed' })
  const again = Array.from({ length: 30 }, () => sse(aiStream([{ type: 'tool_use', id: 't', name: 'get_day', input: {} }])))
  const r = await run(again)
  assert.deepEqual([r.out, r.bodies.length], [{ state: 'failed' }, 20])
})

test('stopping an answer ends the call to the server', async () => {
  let ended = false
  const { out } = await run([async (signal) => {
    signal.addEventListener('abort', () => (ended = true))
    const start = aiStream([{ type: 'text', text: 'You wrote the memo.' }]).split('event: content_block_stop')[0]!
    return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(start)) }), { headers: { 'Content-Type': 'text/event-stream' } })
  }], 'You wrote th')
  assert.deepEqual(out, { state: 'stopped' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(ended, true)
})
