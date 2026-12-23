// Stands in for Claude Code in a world's home folder: signed in, two models, and answers made from what Daylens sent it.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { World } from '../app/tools/world.ts'

const SCRIPT = `#!/usr/bin/env node
const send = (m) => console.log(JSON.stringify(m))
if (process.argv.includes('status')) {
  send({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })
  process.exit(0)
}
const model = (value, displayName) => ({ value, displayName, resolvedModel: 'm-' + value, supportedEffortLevels: ['low', 'high'] })
const event = (event) => send({ type: 'stream_event', event })
const say = async (text) => {
  for (const delta of text.split(/(?<= )/)) {
    event({ type: 'content_block_delta', delta: { type: 'text_delta', text: delta } })
    await new Promise((r) => setTimeout(r, 15))
  }
}
const lines = require('node:readline').createInterface({ input: process.stdin })
lines.on('close', () => process.exit(0))
lines.on('line', async (l) => {
  const m = JSON.parse(l)
  if (m.type === 'control_request') send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { models: [{ ...model('opus', 'Default'), value: 'default' }, model('opus', 'Opus 5.6'), model('haiku', 'Haiku 5.5')] } } })
  if (m.type !== 'user') return
  send({ type: 'system', subtype: 'init', tools: ['mcp__daylens__get_day'] })
  const asked = m.message.content
  if (asked.includes('limit?')) {
    send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Date.parse(/It is \\w+ (\\S+)\\./.exec(asked)[1]) / 1000 + 3600 } })
    return send({ type: 'result', subtype: 'success', is_error: true, result: 'You’ve hit your limit' })
  }
  if (asked.includes('slowly')) return say('You worked on the spring ')
  const cite = (title) => new RegExp('"cite":"(s\\\\d+)","kind":"\\\\w+","title":"[^"]*' + title).exec(asked)?.[1]
  const every = [...new Set(asked.match(/(?<="cite":")s\\d+/g))].map((id) => '[' + id + ']').join('')
  let text = asked.includes('everything') ? 'You did all of this ' + every + '.' : 'Today was mostly the spring pricing memo.\\n\\n- Spring pricing memo: you worked on the draft [' + cite('pricing memo') + '].\\n- Harbor Studio invoice: you sent it [' + cite('Invoice 1042') + '].'
  if (asked.includes('at length')) text += '\\n- And the rest of the day went to small things around both of them.'.repeat(5)
  if (asked.includes('shortly')) await new Promise((r) => setTimeout(r, 3500))
  await say(text)
  send({ type: 'result', subtype: 'success', result: text, usage: { input_tokens: 5, output_tokens: 4 }, modelUsage: { 'm-opus': {} } })
})
`

export function fakeClaude(world: World): void {
  const bin = path.join(world.home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  if (process.platform === 'win32') {
    writeFileSync(path.join(bin, 'claude.cjs'), SCRIPT)
    writeFileSync(path.join(bin, 'claude.cmd'), '@echo off\r\nnode "%~dp0claude.cjs" %*\r\n')
  } else writeFileSync(path.join(bin, 'claude'), SCRIPT, { mode: 0o755 })
  // Found there first, so one installed on this computer is never run.
  for (const key of ['PATH', 'Path']) if (world.env[key]) world.env[key] = `${bin}${path.delimiter}${world.env[key]}`
  delete world.env.SHELL
}
