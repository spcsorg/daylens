import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { ANSWER_SCHEMA } from '../../retrieval/ask.ts'
import { claudeCli, claudeClient } from '../../retrieval/claudeCli.ts'
import { cliEnv } from '../../retrieval/cli.ts'
import { askFailure } from '../../app/shared/ai.ts'

const request = { system: 'Use the record', prompt: 'invented record', schema: ANSWER_SCHEMA }
const options = { command: 'claude', timeoutMs: 5000, model: 'claude-opus-5-5' }

test('network settings and the selected CLI configuration survive the child environment filter', () => {
  const network = { HTTPS_PROXY: 'https://proxy.invalid', HTTP_PROXY: 'http://proxy.invalid', NO_PROXY: 'localhost', NODE_EXTRA_CA_CERTS: 'cert.pem', CLAUDE_CONFIG_DIR: 'custom' }
  assert.deepEqual(cliEnv({ ...network, ANTHROPIC_API_KEY: 'a', ANTHROPIC_BASE_URL: 'b', ANTHROPIC_AUTH_TOKEN: 'c' }), network)
})

for (const [result, message] of [
  ['Not logged in · Please run /login', /Sign in to Claude Code/],
  ['You’ve hit your usage limit · resets 4pm (UTC)', /usage limit.*4pm/],
  ['unrecognized failure', /Claude Code couldn’t answer/],
] as const) {
  test(`Ask explains the CLI failure: ${result}`, async () => {
    const call = claudeClient(options, (_, __, opts) => spawn(process.execPath, ['-e', `
      process.stdin.resume()
      console.log(JSON.stringify({ type: 'result', is_error: true, result: ${JSON.stringify(result)} }))
    `], opts))
    const r = await call({ message: 'invented' })
    assert.match(askFailure(`Claude Code did not answer: ${r.error}`), message)
  })
}

test('Claude Code signed in with a key billed by use writes nothing, and says it is signed out', async () => {
  const call = claudeClient(options, (_, __, opts) => spawn(process.execPath, ['-e', `
    process.stdin.resume()
    console.log(JSON.stringify({ type: 'system', subtype: 'init', apiKeySource: '/login managed key' }))
    console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'The bakery.' }))
  `], opts))
  const r = await call({ message: 'invented' })
  assert.deepEqual([r.text, r.unavailable], [null, 'signed_out'])
})

test('a missing command points to installation', async () => {
  const call = claudeClient({ ...options, command: 'missing-daylens-test-binary' })
  assert.match(askFailure((await call({ message: 'invented' })).error!), /Install Claude Code/)
})

test('a CLI timeout is not an Anthropic connection error', async () => {
  const call = claudeClient({ ...options, timeoutMs: 30 }, (_, __, opts) => spawn(process.execPath, ['-e', 'setInterval(() => {}, 5000)'], opts))
  assert.match(askFailure((await call({ message: 'invented' })).error!), /Claude Code took too long/)
})

test('Ask streams only structured output over stdin, with no tools, transcript, inherited keys or API charge', async () => {
  assert.deepEqual(cliEnv({ HOME: '/home', ANTHROPIC_API_KEY: 'a', ANTHROPIC_AUTH_TOKEN: 'b', ANTHROPIC_BASE_URL: 'c', OPENAI_API_KEY: 'd' }), { HOME: '/home' })
  let dir = ''
  const parts: string[] = []
  let checked = false
  const model = claudeCli(options, (command, args, opts) => {
    assert.equal(command, 'claude')
    assert.ok(!args.join(' ').includes(request.prompt))
    for (const flag of ['--no-session-persistence', '--safe-mode', '--strict-mcp-config', '--include-partial-messages']) assert.ok(args.includes(flag))
    assert.equal(args[args.indexOf('--tools') + 1], '')
    assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json')
    assert.deepEqual(JSON.parse(args[args.indexOf('--json-schema') + 1]!), request.schema)
    dir = opts.cwd
    return spawn(process.execPath, ['-e', `
      let input = ''
      process.stdin.on('data', chunk => input += chunk).on('end', () => {
      if (input !== 'invented record') process.exit(2)
      const send = event => console.log(JSON.stringify({ type: 'stream_event', event }))
      send({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ignore' } })
      send({ type: 'content_block_start', content_block: { type: 'tool_use', name: 'StructuredOutput' } })
      for (const partial_json of ['{"answerable":', 'false,"statements":[]}']) send({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json } })
      console.log(JSON.stringify({ type: 'result', subtype: 'success', structured_output: { answerable: false, statements: [] }, usage: { input_tokens: 5, cache_read_input_tokens: 3, output_tokens: 4 } }))
      })
    `], opts)
  })
  const reply = await model.run({ ...request, beforeSend: () => { checked = true } }, (part) => parts.push(part))
  assert.ok(checked)
  assert.equal(parts.length, 2)
  assert.deepEqual(JSON.parse(parts.join('')), reply.output)
  assert.equal(reply.cost_micro_usd, 0)
  assert.equal(reply.input_tokens, 8)
  assert.equal(reply.output_tokens, 4)
  assert.equal(existsSync(dir), false)
})

test('a deletion prevents sending the record and failed processes never supply answers', async () => {
  const unavailable = claudeCli({ ...options, command: 'missing-daylens-test-binary' })
  await assert.rejects(unavailable.run({ ...request, beforeSend: () => { throw new Error('record changed') } }), /record changed/)
  await assert.rejects(unavailable.run(request), /could not start/)
  const denied = claudeCli(options, (_, __, opts) => spawn(process.execPath, ['-e', `
    process.stdin.resume()
    console.log(JSON.stringify({ type: 'result', subtype: 'success', structured_output: {}, permission_denials: [{}] }))
  `], opts))
  await assert.rejects(denied.run(request), /tool/)
})
