import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import type { MessagePortMain } from 'electron'
import test from 'node:test'
import { ANSWER_SCHEMA } from '../../retrieval/ask.ts'
import { CodexServer } from '../../retrieval/codex.ts'
import { codexClient, serveCodex } from '../../retrieval/codexPort.ts'

const fixture = `
  let threads = 0
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params: p } = JSON.parse(line)
    const send = m => console.log(JSON.stringify(m))
    const reply = result => send({id, result})
    if (method === 'initialize') reply({})
    if (method === 'account/read') reply({ account: { type: 'chatgpt', planType: 'plus' } })
    if (method === 'mcpServerStatus/list') reply({data:[{name:'fixture',runtimeStatus:p.threadId?'disabled':null}]})
    if (method === 'thread/start') {
      if (!p.ephemeral || p.approvalPolicy !== 'never' || p.sandbox !== 'read-only' || p.config.mcp_servers.fixture.enabled !== false || p.baseInstructions !== 'system') process.exit(2)
      reply({thread:{id:String(++threads),ephemeral:true},model:'fixture'})
    }
    if (method === 'turn/start') {
      const threadId = p.threadId
      if (!p.outputSchema.required.includes('work')) process.exit(3)
      reply({turn:{id:'turn'}})
      send({method:'item/agentMessage/delta',params:{threadId,delta:threadId}})
      if (p.input[0].text !== 'cancel') send({method:'turn/completed',params:{threadId,turn:{status:'completed'}}})
    }
    if (method === 'turn/interrupt') {
      if (p.turnId !== 'turn' || p.threadId !== '3') process.exit(4)
      threads = 10
      reply({})
    }
    if (method === 'thread/unsubscribe') reply({})
  })
`

test('one warm server isolates ephemeral turns, streams only to the right caller and interrupts a cancelled turn', async (t) => {
  let starts = 0
  const server = new CodexServer('codex', (_, args, opts) => {
    starts++
    assert.equal(args[0], 'app-server')
    for (const tool of ['shell_tool', 'unified_exec', 'hooks', 'apps', 'plugins']) assert.ok(args.includes(tool))
    return spawn(process.execPath, ['-e', fixture], opts)
  })
  t.after(() => server.close())
  const req = { message: 'seed', system: 'system', schema: ANSWER_SCHEMA }
  const streamed: string[] = []
  const [a, b] = await Promise.all([server.call({ ...req, onText: (part) => streamed.push(part) }), server.call(req)])
  assert.deepEqual([a.text, b.text].sort(), ['1', '2'])
  assert.deepEqual(streamed, [a.text])
  const stop = new AbortController()
  const cancelled = await server.call({ ...req, message: 'cancel', signal: stop.signal, onText: () => stop.abort() })
  assert.equal(cancelled.text, null)
  assert.equal((await server.call(req)).text, '11')
  assert.equal(starts, 1)
})

test('the reader checks for deletion after server setup, before handing over the record', async (t) => {
  const server = new CodexServer('codex', (_, __, opts) => spawn(process.execPath, ['-e', fixture], opts))
  t.after(() => server.close())
  const sent: unknown[] = []
  const main = new EventEmitter() as MessagePortMain
  const reader = new EventEmitter() as MessagePortMain
  main.start = reader.start = () => {}
  main.postMessage = (data) => queueMicrotask(() => reader.emit('message', { data }))
  reader.postMessage = (data) => {
    sent.push(data)
    queueMicrotask(() => main.emit('message', { data }))
  }
  serveCodex(main, server)
  const call = codexClient(reader)
  const req = { message: 'private record', system: 'system', schema: ANSWER_SCHEMA }
  await assert.rejects(call({ ...req, beforeSend() { throw new Error('record changed') } }), /record changed/)
  assert.ok(!JSON.stringify(sent).includes(req.message))
  assert.equal((await call(req)).text, '2')
  const stop = new AbortController()
  await assert.rejects(call({ ...req, message: 'cancel', signal: stop.signal, onText: () => stop.abort() }), /aborted/)
  assert.deepEqual(sent.at(-1), { id: 3, cancel: true })
  assert.equal((await call(req)).text, '11')
})
