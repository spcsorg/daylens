import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MessagePortMain } from 'electron'
import test from 'node:test'
import { ANSWER_SCHEMA } from '../../retrieval/ask.ts'
import { askFailure } from '../../app/shared/ai.ts'
import { invocation } from '../../retrieval/cli.ts'
import { CodexServer, launchCodex } from '../../retrieval/codex.ts'
import { codexClient, serveCodex } from '../../retrieval/codexPort.ts'

const fixture = `
  let threads = 0
  const config = {chatgpt_base_url:'https://chatgpt.com/backend-api/',openai_base_url:null,mcp_servers:{menu:{command:'menu'},'odd name.x':{command:'odd'}}}
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params: p } = JSON.parse(line)
    const send = m => console.log(JSON.stringify(m))
    const reply = result => send({id, result})
    if (method === 'initialize') reply({})
    if (method === 'account/read') reply({ account: { type: 'chatgpt', planType: 'plus' } })
    if (method === 'mcpServerStatus/list') process.exit(6)
    if (method === 'config/read') reply({config,origins:{model:{name:{type:'user'}},'features.shell_tool':{name:{type:'sessionFlags'}},'features.messages.root':{name:{type:'user'}}}})
    if (method === 'thread/start') {
      // As Codex does: every server its settings list starts with a thread, unless that thread turns it off.
      if (Object.keys(config.mcp_servers).some(name => p.config?.mcp_servers?.[name]?.enabled !== false)) process.exit(7)
      // One the person's settings turned on, and none of the others: naming those would undo what the launch turned off.
      if (Object.entries(p.config).filter(([key]) => key !== 'mcp_servers').join() !== 'features.messages,false') process.exit(8)
      if (!p.ephemeral || p.approvalPolicy !== 'never' || p.sandbox !== 'read-only' || p.baseInstructions !== 'system') process.exit(2)
      reply({thread:{id:String(++threads),ephemeral:true},model:'fixture',instructionSources:[]})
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

test('the person’s own instructions are invisible to the process, or it does not launch', async (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'codex fixture '))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const files = ['AGENTS.md', 'AGENTS.override.md', 'config.toml']
  for (const file of files) writeFileSync(path.join(cwd, file), 'private fixture')
  const launch = () => launchCodex(process.execPath, ['-e', `
    const fs = require('node:fs')
    if (process.cwd() !== fs.realpathSync(process.env.CODEX_HOME)) process.exit(2)
    for (const file of ${JSON.stringify(files)}) if (fs.existsSync(file)) process.exit(3)
  `], { cwd, env: { CODEX_HOME: cwd }, windowsHide: true })
  if (process.platform !== 'darwin') return assert.throws(launch, /not isolated/)
  const child = launch()
  assert.equal((await once(child, 'close'))[0], 0)
})

test('Codex starts for someone whose settings file is all they have', async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'codex home '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  writeFileSync(path.join(home, 'config.toml'), '[mcp_servers.menu]\ncommand = "menu"\n')
  const child = launchCodex(process.execPath, ['-e', ''], { cwd: home, env: { CODEX_HOME: home }, windowsHide: true })
  assert.equal((await once(child, 'close'))[0], 0)
})

test('the absolute model catalog path survives a Windows npm shim without shell metacharacters', async (t) => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'user! & 10% ^'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  t.mock.method(os, 'tmpdir', () => temp)
  const server = new CodexServer('codex.cmd', (command, args, opts) => {
    invocation(command, args, 'win32')
    const quoted = args.at(-1)!.slice('model_catalog_json='.length)
    assert.equal(JSON.parse(quoted), path.join(opts.cwd, 'model.json'))
    throw new Error('checked launch arguments')
  })
  await assert.rejects(server.account(), /checked launch arguments/)
})

test('one warm server isolates ephemeral turns, streams only to the right caller and interrupts a cancelled turn', async (t) => {
  let starts = 0
  const server = new CodexServer('codex', (_, args, opts) => {
    starts++
    assert.equal(args[0], 'app-server')
    for (const tool of ['shell_tool', 'unified_exec', 'hooks', 'apps', 'plugins', 'code_mode_host', 'guardian_approval']) assert.ok(args.includes(tool))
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

test('an inherited instruction, an address that isn’t OpenAI’s or a signed-out account never receives a record', async (t) => {
  for (const [script, expected] of [
    [fixture.replace('instructionSources:[]', 'instructionSources:["AGENTS.md"]'), /isolate/],
    [fixture.replace('openai_base_url:null', "openai_base_url:'https://gateway.example/v1'"), /isolate/],
    [fixture.replace('https://chatgpt.com/', 'https://gateway.example/'), /isolate/],
    [fixture.replace("type: 'chatgpt'", "type: 'apiKey'"), /Sign in to Codex/],
  ] as const) {
    const server = new CodexServer('codex', (_, __, opts) => spawn(process.execPath, ['-e', script], opts))
    t.after(() => server.close())
    let sent = false
    const r = await server.call({ system: 'system', message: 'private', beforeSend: () => { sent = true } })
    assert.equal(sent, false)
    assert.match(askFailure(r.error!), expected)
  }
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
