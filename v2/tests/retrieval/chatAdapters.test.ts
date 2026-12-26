import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import type { Outcome, Turn } from '../../retrieval/chat.ts'
import { ClaudeRun, claudeModels } from '../../retrieval/chatClaude.ts'
import { CodexChat, codexModels } from '../../retrieval/chatCodex.ts'

type Launched = { args: string[]; cwd: string }

function turn(over: Partial<Turn> = {}) {
  const seen = { text: '', lookups: [] as unknown[], sent: 0, unsent: 0 }
  const t: Turn = {
    system: 'Answer from the record.', message: 'What did I do?', model: 'opus', effort: 'high', signal: new AbortController().signal,
    tools: [{ name: 'get_status', description: 'Today', inputSchema: { type: 'object', properties: {} } }],
    lookup: async (tool, args) => (seen.lookups.push([tool, args]), 'The bakery.'),
    onText: (s) => { seen.text += s },
    sending: () => { seen.sent++ },
    unsent: () => { seen.unsent++ },
    ...over,
  }
  return { t, seen }
}

const askClaude = (command: string, t: Turn, launch?: ConstructorParameters<typeof ClaudeRun>[2]) => new ClaudeRun(command, t, launch).ask(t)

/** A stand-in command that runs `script` in Node with `on(message)` for each line it is sent. */
const fake = (script: string, launched: Launched[] = []) => (_: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean }) => {
  launched.push({ args, cwd: opts.cwd })
  return spawn(process.execPath, ['-e', `
    const send = (m) => console.log(JSON.stringify(m))
    ${script}
    require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => on(JSON.parse(l))).on('close', () => process.exit())
  `], opts) as never
}

const claude = (tail: string, tools = '["mcp__daylens__get_status"]') => `
  const call = (id, message) => send({ type: 'control_request', request_id: id, request: { subtype: 'mcp_message', server_name: 'daylens', message: { jsonrpc: '2.0', ...message } } })
  const event = (event) => send({ type: 'stream_event', event })
  const delta = (text) => event({ type: 'content_block_delta', delta: { type: 'text_delta', text } })
  const done = (text) => send({ type: 'result', subtype: 'success', result: text, usage: { input_tokens: 5, cache_read_input_tokens: 3, output_tokens: 4 }, modelUsage: { 'claude-opus': {} } })
  const on = (m) => {
    if (m.type === 'user') { send({ type: 'system', subtype: 'init', tools: ${tools} }); asked(m.message.content) }
    if (m.type === 'control_response') replied(m.response.request_id, m.response.response?.mcp_response.result)
  }
  let asked = () => {}
  let replied = () => {}
  ${tail}
`

test('Claude Code gets the question on stdin with Daylens’s reads as its only tools, and streams back', async () => {
  const launched: Launched[] = []
  const { t, seen } = turn()
  const out = await askClaude('claude', t, fake(claude(`
    asked = (q) => { if (q !== 'What did I do?') process.exit(3); call('list', { id: 1, method: 'tools/list' }) }
    replied = (id, r) => {
      if (id === 'list') { if (r.tools.length !== 1 || !r.tools[0].annotations.readOnlyHint) process.exit(4); call('use', { id: 2, method: 'tools/call', params: { name: 'get_status', arguments: { a: 1 } } }) }
      if (id === 'use') { delta('You were at '); delta('the bakery.'); done(r.content[0].text) }
    }`), launched))
  assert.deepEqual(out, { state: 'answered', text: 'The bakery.', usage: { model: 'claude-opus', input: 8, output: 4 } })
  assert.equal(seen.text, 'You were at the bakery.')
  assert.deepEqual(seen.lookups, [['get_status', { a: 1 }]])
  assert.equal(seen.sent, 1)
  const { args, cwd } = launched[0]!
  const after = (flag: string) => args[args.indexOf(flag) + 1]
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(args.includes(flag), flag)
  assert.deepEqual([after('--tools'), after('--setting-sources'), after('--permission-mode'), after('--allowedTools'), after('--model'), after('--effort')], ['', '', 'dontAsk', 'mcp__daylens__get_status', 'opus', 'high'])
  assert.deepEqual(JSON.parse(after('--mcp-config')!), { mcpServers: { daylens: { type: 'sdk', name: 'daylens' } } })
  assert.ok(!args.join(' ').includes('What did I do'), 'the question is never on the command line')
  assert.ok(!args.join(' ').includes('Answer from the record'))
  for (let i = 0; i < 50 && existsSync(cwd); i++) await setTimeout(100)
  assert.equal(existsSync(cwd), false)
})

test('Claude Code started ahead of a question answers it, and nothing is sent before there is one', async () => {
  const { t, seen } = turn()
  const run = new ClaudeRun('claude', t, fake(claude(`asked = (q) => { delta(q); done(q) }`)))
  await setTimeout(150)
  assert.equal(seen.sent, 0)
  assert.ok(run.fits(t))
  assert.ok(!run.fits({ ...t, model: 'haiku' }))
  assert.equal((await run.ask(t) as { text: string }).text, 'What did I do?')
  assert.equal(seen.sent, 1)
  assert.ok(!run.fits(t))
})

test('Claude Code with any other tool is stopped before it can use it', async () => {
  for (const script of [claude('', '["mcp__daylens__get_status", "Bash"]'), claude(`asked = () => event({ type: 'content_block_start', content_block: { type: 'tool_use', name: 'Bash' } })`)]) {
    assert.deepEqual(await askClaude('claude', turn().t, fake(script)), { state: 'not_isolated' })
  }
})

test('Claude Code signed in with a key billed by use is not asked', async () => {
  const asked = async (source: string) => askClaude('claude', turn().t, fake(claude("asked = () => { send({ type: 'system', subtype: 'init', tools: [], apiKeySource: '" + source + "' }); done('The bakery.') }")))
  assert.deepEqual(await asked('/login managed key'), { state: 'signed_out' })
  assert.equal((await asked('none')).state, 'answered')
})

test('Claude Code says when its limit resets, that it is signed out or that it failed', async () => {
  const result = (text: string) => `send({ type: 'result', is_error: true, subtype: 'success', result: ${JSON.stringify(text)} })`
  const cases: [string, Outcome][] = [
    [`send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1800000000 } }); ${result('You’ve hit your limit')}`, { state: 'limit', resets_ms: 1_800_000_000_000 }],
    [result('You’ve hit your usage limit · resets 4pm'), { state: 'limit', resets_ms: null }],
    [result('Not logged in · Please run /login'), { state: 'signed_out' }],
    [result('Failed to authenticate: OAuth session expired and could not be refreshed'), { state: 'signed_out' }],
    [result('Something else'), { state: 'failed' }],
    [`send({ type: 'assistant', error: 'model_not_found' }); ${result('There’s an issue with the selected model')}`, { state: 'no_model' }],
    [`send({ type: 'assistant', error: 'overloaded' }); ${result('API Error: 529 Overloaded')}`, { state: 'busy' }],
    [`send({ type: 'assistant', error: 'server_error' }); ${result('API Error: Repeated 529 Overloaded errors. The API is at capacity.')}`, { state: 'busy' }],
    [`send({ type: 'assistant', error: 'server_error' }); ${result('API Error: 500 Internal server error')}`, { state: 'failed' }],
    ['process.exit(1)', { state: 'failed' }],
    [`console.log('not json')`, { state: 'failed' }],
  ]
  for (const [script, expected] of cases) assert.deepEqual(await askClaude('claude', turn().t, fake(claude(`asked = () => { ${script} }`))), expected)
  const { t, seen } = turn()
  assert.deepEqual(await askClaude('missing-daylens-test-binary', t), { state: 'not_installed' })
  assert.equal(seen.unsent, 1)
})

test('Claude Code that cannot connect says so while it is still trying, and a connection that comes back still answers', async () => {
  const retry = (attempt: number, status: number | null) => `send({ type: 'system', subtype: 'api_retry', attempt: ${attempt}, max_retries: 10, error_status: ${status}, error: 'unknown' });`
  const said = async (script: string) => (await askClaude('claude', turn().t, fake(claude(`asked = () => { ${script} }`)))).state
  assert.equal(await said(`${retry(1, null)} ${retry(2, null)} ${retry(3, null)} ${retry(4, null)} setInterval(() => {}, 1000)`), 'unreachable')
  assert.equal(await said(`${retry(1, null)} ${retry(2, null)} ${retry(3, null)} done('The bakery.')`), 'answered')
  assert.equal(await said(`${retry(1, 529)} ${retry(2, 529)} ${retry(3, null)} ${retry(4, null)} done('The bakery.')`), 'answered')
})

test('stopping Claude Code ends its process', async () => {
  const stop = new AbortController()
  const { t } = turn({ signal: stop.signal, onText: () => stop.abort() })
  assert.deepEqual(await askClaude('claude', t, fake(claude(`asked = () => { delta('You'); setInterval(() => {}, 1000) }`))), { state: 'stopped' })
})

test('a question stopped before it was sent leaves no process behind', async () => {
  const launched: Launched[] = []
  const stop = new AbortController()
  stop.abort()
  const { t, seen } = turn({ signal: stop.signal })
  const run = new ClaudeRun('claude', t, fake(claude(''), launched))
  assert.deepEqual(await run.ask(t), { state: 'stopped' })
  assert.ok(run.over)
  assert.equal(seen.sent, 0)
})

test('Claude Code’s models are the current ones it lists', async () => {
  const model = (value: string, displayName: string, more = {}) => ({ value, displayName, resolvedModel: `m-${displayName}`, supportedEffortLevels: ['low', 'high'], ...more })
  const list = [model('default', 'Big 2'), model('big', 'Big 2'), model('small', 'Small 2', { supportedEffortLevels: undefined }), model('big-1', 'Big 1', { overflow: true })]
  const models = await claudeModels('claude', fake(`const on = (m) => { if (m.request.subtype === 'initialize') send({ type: 'control_response', response: { response: { models: ${JSON.stringify(list)} } } }) }`))
  assert.deepEqual(models, [{ id: 'big', name: 'Big 2', efforts: ['low', 'high'], is_default: true }, { id: 'small', name: 'Small 2', efforts: [], is_default: false }])
  await assert.rejects(claudeModels('claude', fake('process.exit(1)')), /did not list/)
})

const codex = (tail: string, over: { account?: string; sources?: string; address?: string } = {}) => `
  const note = (method, params) => send({ method, params: { threadId: 't', ...params } })
  const end = (turn) => note('turn/completed', { turn })
  const on = (m) => {
    const reply = (result) => send({ id: m.id, result })
    const p = m.params
    if (m.method === 'initialize') reply({})
    if (m.method === 'account/read') reply({ account: { type: '${over.account ?? 'chatgpt'}' } })
    if (m.method === 'model/list') reply({ data: [{ id: 'gpt-a', displayName: 'GPT A', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }] })
    if (m.method === 'account/rateLimits/read') reply({ rateLimits: { primary: { usedPercent: 100, resetsAt: 1800000000 }, secondary: { usedPercent: 40, resetsAt: 1900000000 } } })
    if (m.method === 'config/read') reply({ config: { chatgpt_base_url: '${over.address ?? 'https://chatgpt.com/backend-api/'}', mcp_servers: { menu: { command: 'menu' } } } })
    if (m.method === 'thread/start') {
      if (p.config?.mcp_servers?.menu?.enabled !== false) process.exit(5)
      if (!p.ephemeral || p.sandbox !== 'read-only' || p.approvalPolicy !== 'never' || p.environments.length || p.dynamicTools.length !== 1 || p.dynamicTools[0].name !== 'get_status' || p.baseInstructions !== 'Answer from the record.') process.exit(2)
      reply({ thread: { id: 't', ephemeral: true }, instructionSources: ${over.sources ?? '[]'} })
    }
    if (m.method === 'turn/start') { if (p.effort !== 'high') process.exit(3); reply({ turn: { id: 'turn' } }); asked(p.input[0].text) }
    if (m.method === 'turn/interrupt') reply({})
    if (m.method === undefined) replied(m)
  }
  let asked = () => {}
  let replied = () => {}
  ${tail}
`

function server(t: TestContext, script: string, launched: Launched[] = []) {
  const s = new CodexChat('codex', [{ id: 'gpt-a', name: 'GPT A', efforts: ['low', 'high'], is_default: true }], fake(script, launched))
  t.after(() => s.close())
  return s
}

test('Codex gets Daylens’s reads as its only tools, and what it said before a lookup is not the answer', async (c) => {
  const launched: Launched[] = []
  const { t, seen } = turn({ model: 'gpt-a' })
  const s = server(c, codex(`
    asked = (q) => { if (q !== 'What did I do?') process.exit(4); note('item/started', { item: { type: 'reasoning' } }); note('item/agentMessage/delta', { delta: 'Looking.' }); send({ id: 90, method: 'item/tool/call', params: { threadId: 't', tool: 'get_status', arguments: { a: 1 } } }) }
    replied = (m) => { note('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 9, outputTokens: 2 } } }); note('item/agentMessage/delta', { delta: m.result.contentItems[0].text }); end({ status: 'completed' }) }`), launched)
  assert.deepEqual(await s.ask(t), { state: 'answered', text: 'The bakery.', usage: { model: 'gpt-a', input: 9, output: 2 } })
  assert.deepEqual(seen.lookups, [['get_status', { a: 1 }]])
  assert.equal(seen.sent, 1)
  const args = launched[0]!.args
  for (const off of ['shell_tool', 'unified_exec', 'hooks', 'plugins', 'apps', 'multi_agent', 'browser_use']) assert.equal(args[args.indexOf(off) - 1], '--disable')
  const listed = JSON.parse(readFileSync(path.join(launched[0]!.cwd, 'model.json'), 'utf8')) as { models: { slug: string; shell_type: string; apply_patch_tool_type: null }[] }
  assert.deepEqual(listed.models.map((m) => [m.slug, m.shell_type, m.apply_patch_tool_type]), [['gpt-a', 'disabled', null]])
})

test('Codex that is signed out, not isolated, at its limit or broken says so, and nothing is sent before that is known', async (c) => {
  const cases: [string, Outcome, number][] = [
    [codex('', { account: 'apiKey' }), { state: 'signed_out' }, 0],
    [codex('', { sources: '["AGENTS.md"]' }), { state: 'not_isolated' }, 0],
    [codex('', { address: 'https://gateway.example/' }), { state: 'not_isolated' }, 0],
    [codex(`asked = () => note('item/started', { item: { type: 'commandExecution' } })`), { state: 'not_isolated' }, 1],
    [codex(`asked = () => end({ status: 'failed', error: { message: 'x', codexErrorInfo: 'usageLimitExceeded' } })`), { state: 'limit', resets_ms: 1_800_000_000_000 }, 1],
    [codex(`asked = () => end({ status: 'failed', error: { message: 'x', codexErrorInfo: 'unauthorized' } })`), { state: 'signed_out' }, 1],
    [codex(`asked = () => end({ status: 'failed', error: { message: 'x', codexErrorInfo: 'modelNotFound' } })`), { state: 'no_model' }, 1],
    [codex(`asked = () => end({ status: 'failed', error: { message: 'x', codexErrorInfo: 'serverOverloaded' } })`), { state: 'busy' }, 1],
    [codex(`asked = () => end({ status: 'failed', error: { message: 'x' } })`), { state: 'failed' }, 1],
    [codex('asked = () => process.exit(1)'), { state: 'failed' }, 1],
  ]
  for (const [script, expected, sent] of cases) {
    const { t, seen } = turn({ model: 'gpt-a' })
    assert.deepEqual(await server(c, script).ask(t), expected)
    assert.equal(seen.sent, sent, JSON.stringify(expected))
  }
})

test('Codex that cannot connect says so while it is still trying, and a connection that comes back still answers', { timeout: 20_000 }, async (c) => {
  const retry = (status: number | null) => `note('error', { willRetry: true, error: { message: 'Reconnecting...', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: ${status} } } } });`
  const answered = `note('item/agentMessage/delta', { delta: 'The bakery.' }); end({ status: 'completed' })`
  const said = async (script: string) => (await server(c, codex(`asked = () => { ${script} }`)).ask(turn({ model: 'gpt-a' }).t)).state
  assert.equal(await said(retry(null).repeat(4)), 'unreachable')
  assert.equal(await said(retry(null).repeat(3) + answered), 'answered')
  assert.equal(await said(retry(503).repeat(4) + answered), 'answered')
  const lookup = (id: number) => `send({ id: ${id}, method: 'item/tool/call', params: { threadId: 't', tool: 'get_status', arguments: {} } });`
  assert.equal((await server(c, codex(`asked = () => { ${retry(null)} ${lookup(90)} }; replied = (m) => { ${retry(null)} if (m.id < 94) send({ id: m.id + 1, method: 'item/tool/call', params: { threadId: 't', tool: 'get_status', arguments: {} } }); else { ${answered} } }`)).ask(turn({ model: 'gpt-a' }).t)).state, 'answered')
  assert.equal(await said(`${retry(null).repeat(3)} note('item/agentMessage/delta', { delta: 'So ' }); ${retry(null).repeat(3)} ${answered}`), 'answered')
})

test('on a busy computer, an AI that takes 20 seconds to start still answers', async (c) => {
  const late = (script: string) => script.replace(/\bon = \(m\) => \{/, 'on = async (m) => { if (!on.up) { await new Promise((r) => setTimeout(r, 400)); on.up = true }')
  const s = server(c, late(codex(`asked = () => { note('item/agentMessage/delta', { delta: 'The bakery.' }); end({ status: 'completed' }) }`)))
  c.mock.timers.enable({ apis: ['setTimeout'] })
  const answer = s.ask(turn({ model: 'gpt-a' }).t)
  const models = claudeModels('claude', fake(late(`const on = (m) => { send({ type: 'control_response', response: { response: { models: [] } } }) }`)))
  c.mock.timers.tick(20_000)
  assert.equal((await answer).state, 'answered')
  assert.deepEqual(await models, [])
})

test('stopping Codex interrupts the turn and leaves its server for the next question', async (c) => {
  const s = server(c, codex(`asked = (q) => { note('item/agentMessage/delta', { delta: 'You' }); if (q !== 'wait') end({ status: 'completed' }) }`))
  const stop = new AbortController()
  assert.deepEqual(await s.ask(turn({ model: 'gpt-a', message: 'wait', signal: stop.signal, onText: () => stop.abort() }).t), { state: 'stopped' })
  assert.equal((await s.ask(turn({ model: 'gpt-a' }).t)).state, 'answered')
})

test('Codex readied ahead of a question gives each question a thread of its own', async (c) => {
  let threads = 0
  const s = server(c, codex(`asked = (q) => { note('item/agentMessage/delta', { delta: q }); end({ status: 'completed' }) }`))
  const rpc = (s as unknown as { rpc: (m: string, p: object) => Promise<unknown> }).rpc
  ;(s as unknown as { rpc: unknown }).rpc = function (this: unknown, m: string, p: object) { if (m === 'thread/start') threads++; return rpc.call(this, m, p) }
  const { t } = turn({ model: 'gpt-a' })
  await s.warm(t)
  await s.warm(t)
  assert.equal(threads, 1)
  assert.equal((await s.ask(t)).state, 'answered')
  assert.equal(threads, 1)
  assert.equal((await s.ask(t)).state, 'answered')
  assert.equal(threads, 2)
})

test('Codex’s models are the ones it lists', async () => {
  assert.deepEqual(await codexModels('codex', fake(codex(''))), [{ id: 'gpt-a', name: 'GPT A', efforts: ['low', 'high'], is_default: true }])
})
