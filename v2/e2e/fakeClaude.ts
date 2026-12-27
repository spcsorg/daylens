// Stands in for Claude Code in a world's home folder: signed in unless told otherwise, two models, and answers made from what Daylens sent it.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { World } from '../app/tools/world.ts'

const SCRIPT = `#!/usr/bin/env node
const send = (m) => console.log(JSON.stringify(m))
const signedOut = require('node:path').join(__dirname, 'signed-out')
if (process.argv.includes('login')) {
  require('node:fs').rmSync(signedOut, { force: true })
  process.exit(0)
}
if (process.argv.includes('status')) {
  if (require('node:fs').existsSync(signedOut)) send({ loggedIn: false, authMethod: 'none' })
  else send({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'dana@example.com' })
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
let answered
// Calls one of Daylens's tools, as Claude Code does for the AI, and waits for what it gives back.
const call = (name, args) => new Promise((resolve) => {
  answered = resolve
  send({ type: 'control_request', request_id: 'call', request: { subtype: 'mcp_message', server_name: 'daylens', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } } })
})
const lines = require('node:readline').createInterface({ input: process.stdin })
lines.on('close', () => process.exit(0))
lines.on('line', async (l) => {
  const m = JSON.parse(l)
  if (m.type === 'control_request') send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { models: [{ ...model('opus', 'Default'), value: 'default' }, model('opus', 'Opus 5.6'), model('haiku', 'Haiku 5.5')] } } })
  if (m.type === 'control_response') return answered?.(m.response.response)
  if (m.type !== 'user') return
  send({ type: 'system', subtype: 'init', tools: ['mcp__daylens__get_day'] })
  const asked = m.message.content
  if (asked.includes('limit?')) {
    send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Date.parse(/It is \\w+ (\\S+)\\./.exec(asked)[1]) / 1000 + 3600 } })
    return send({ type: 'result', subtype: 'success', is_error: true, result: 'You’ve hit your limit' })
  }
  if (asked.includes('offline?')) {
    for (let attempt = 1; attempt <= 10; attempt++) {
      send({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, error_status: null, error: 'unknown' })
      await new Promise((r) => setTimeout(r, 500))
    }
    return send({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: Connection refused' })
  }
  if (asked.includes('Make it a pie')) {
    const before = JSON.parse(asked.split('look the facts up again:\\n')[1].split('\\n')[0]).at(-1).page
    const groups = before.blocks.find((b) => b.show === 'groups')
    await call('make_page', { title: 'Where my time goes, without Zoom', without: { apps: ['Zoom'] }, blocks: [{ ...groups, as: 'pie' }, { ...groups, title: 'Day by day', as: 'columns' }, { show: 'over_time', title: 'Writing', app: 'Notion', as: 'line' }, { show: 'apps', as: 'pie' }] })
    await say('Here it is as a pie, without Zoom.')
    return send({ type: 'result', subtype: 'success', result: 'Here it is as a pie, without Zoom.', usage: { input_tokens: 5, output_tokens: 4 }, modelUsage: { 'm-opus': {} } })
  }
  if (asked.includes('visualize')) {
    await call('make_page', { title: 'Where my time goes', blocks: [
      { show: 'total' },
      { show: 'groups', title: 'What it was for', groups: [{ name: 'Writing', apps: ['Notion', 'Notes'], sites: ['docs.google.com'] }, { name: 'Calls and messages', apps: ['Zoom', 'Mail', 'Messages'] }, { name: 'Code', apps: ['Cursor', 'Terminal'], sites: ['github.com'] }] },
      { show: 'over_time', title: 'Every day' }, { show: 'apps', top: 6 }, { show: 'sites', top: 6 }, { show: 'hours_of_day' },
    ] })
    await say('Writing took the most of it.')
    return send({ type: 'result', subtype: 'success', result: 'Writing took the most of it.', usage: { input_tokens: 5, output_tokens: 4 }, modelUsage: { 'm-opus': {} } })
  }
  if (asked.includes('as a strip')) {
    await call('make_page', { title: 'My strip', blocks: [{ show: 'own', html: '<div class="day" data-each="day"><b data-show="number"></b></div>', css: '.day{display:inline-block}' }] })
    await say('Here they are in a strip.')
    return send({ type: 'result', subtype: 'success', result: 'Here they are in a strip.', usage: { input_tokens: 5, output_tokens: 4 }, modelUsage: { 'm-opus': {} } })
  }
  if (asked.includes('wall calendar')) {
    await call('make_page', { title: 'My days', blocks: [{ show: 'own',
      html: '<p class="lead"><b data-show="time"></b> over <span data-show="days"></span> days</p><div class="cal"><div class="day" data-each="day"><b data-show="number"></b><span data-show="time"></span><small data-each="app" data-top="1"><i data-show="icon"></i></small></div></div><i class="out"></i>',
      css: '.lead b{font-size:28px} .cal{display:grid;grid-template-columns:repeat(7,1fr);gap:6px} .day{grid-column:var(--weekday);display:grid;gap:4px;min-height:84px;padding:8px;border-radius:10px;border:1px solid var(--line);background:color-mix(in srgb,var(--project-1) calc(var(--part)*45%),var(--bg-raised))} body,.chat-composer{display:none} :scope{contain:none;position:static} .out{position:fixed;inset:0}',
    }, { show: 'over_time', site: 'docs.google.com' }] })
    await say('Here are your days, darker where there was more.')
    return send({ type: 'result', subtype: 'success', result: 'Here are your days, darker where there was more.', usage: { input_tokens: 5, output_tokens: 4 }, modelUsage: { 'm-opus': {} } })
  }
  if (asked.includes('altogether')) {
    const got = JSON.parse((await call('get_apps', {})).mcp_response.result.content[0].text)
    const docs = got.sites.find((s) => s.site === 'docs.google.com')
    const text = 'You spent ' + got.apps[0].minutes + ' minutes in ' + got.apps[0].name + ' [' + got.apps[0].cite + '], and ' + docs.minutes + ' of them on documents [' + docs.cite + '].'
    await say(text)
    return send({ type: 'result', subtype: 'success', result: text, usage: { input_tokens: 5, output_tokens: 4 }, modelUsage: { 'm-opus': {} } })
  }
  if (asked.includes('slowly')) return say('You worked on the spring ')
  const cite = (title) => new RegExp('"cite":"(s\\\\d+)","kind":"\\\\w+","title":"[^"]*' + title).exec(asked)?.[1]
  const every = [...new Set(asked.match(/(?<="cite":")s\\d+/g))].map((id) => '[' + id + ']').join('')
  let text = asked.includes('everything') ? 'You did all of this ' + every + '.' : 'Today was mostly the spring pricing memo.\\n\\n- Spring pricing memo: you worked on the draft [' + cite('pricing memo') + '].\\n- Harbor Studio invoice: you had it open [' + cite('Invoice 1042') + '].'
  if (asked.includes('at length')) text += '\\n- And the rest of the day went to small things around both of them.'.repeat(5)
  if (asked.includes('shortly')) await new Promise((r) => setTimeout(r, 3500))
  await say(text)
  send({ type: 'result', subtype: 'success', result: text, usage: { input_tokens: 5, output_tokens: 4 }, modelUsage: { 'm-opus': {} } })
})
`

export function fakeClaude(world: World, { signedIn = true } = {}): void {
  const bin = path.join(world.home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  if (!signedIn) writeFileSync(path.join(bin, 'signed-out'), '')
  if (process.platform === 'win32') {
    writeFileSync(path.join(bin, 'claude.cjs'), SCRIPT)
    writeFileSync(path.join(bin, 'claude.cmd'), '@echo off\r\nnode "%~dp0claude.cjs" %*\r\n')
  } else writeFileSync(path.join(bin, 'claude'), SCRIPT, { mode: 0o755 })
  // Found there first, so one installed on this computer is never run.
  for (const key of ['PATH', 'Path']) if (world.env[key]) world.env[key] = `${bin}${path.delimiter}${world.env[key]}`
  delete world.env.SHELL
}
