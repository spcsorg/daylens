// Stands in for Claude Code in Daylens TEST: signed in, and answering from the facts Daylens sent with the question. It
// connects to nothing.
export const claudeStandIn = String.raw`
const send = (m) => console.log(JSON.stringify(m))
if (process.argv.includes('status')) {
  send({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'avery@example.com' })
  process.exit(0)
}
if (process.argv.includes('login')) process.exit(0)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const model = (value, displayName) => ({ value, displayName, resolvedModel: 'm-' + value, supportedEffortLevels: ['low', 'high'] })
const say = async (text) => {
  for (const delta of text.split(/(?<= )/)) {
    send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: delta } } })
    await wait(22)
  }
  send({ type: 'result', subtype: 'success', result: text, usage: { input_tokens: 5, output_tokens: 4 }, modelUsage: { 'm-opus': {} } })
}
let answered
const call = (name, args) => new Promise((resolve) => {
  answered = resolve
  send({ type: 'control_request', request_id: 'call', request: { subtype: 'mcp_message', server_name: 'daylens', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } } })
})
const spell = (n) => [Math.floor(n / 60) && Math.floor(n / 60) + ' h', n % 60 && (n % 60) + ' min'].filter(Boolean).join(' ') || '0 min'
const short = (title) => title.split(' – ')[0].replace(/^(Sent|Re): /, '').replace(/^Re: /, '')
const facts = (asked, tool) => {
  const start = asked.lastIndexOf('Looked up already, ' + tool + ' ')
  if (start < 0) return null
  return JSON.parse(asked.slice(asked.indexOf('\n', start) + 1).split('\n')[0])
}
const TRY = 'Try “What did I do today?”, “What did I do this month?”, “Which agents are waiting on me?” or “Make a chart of this month”.'
const oneDay = (d) => {
  const things = new Map()
  for (const h of d.hours) for (const x of h.longest ?? []) if (x.minutes) {
    const seen = things.get(x.cite) ?? { ...x, minutes: 0 }
    seen.minutes += x.minutes
    things.set(x.cite, seen)
  }
  const top = [...things.values()].sort((a, b) => b.minutes - a.minutes).slice(0, 5)
  if (!top.length) return 'Nothing is recorded for that day.'
  const total = d.hours.reduce((n, h) => n + h.recorded_minutes, 0)
  return 'Daylens recorded ' + spell(total) + ', most of it on ' + short(top[0].title) + '.\n\n' + top.map((x) => '- ' + short(x.title) + ', ' + spell(x.minutes) + ' [' + x.cite + ']').join('\n')
}
const manyDays = (d) => {
  const days = d.days.filter((x) => x.recorded_minutes)
  if (!days.length) return 'Nothing is recorded for those days.'
  const apps = new Map()
  for (const x of days) for (const a of x.apps ?? []) apps.set(a.name, (apps.get(a.name) ?? 0) + a.minutes)
  const top = [...apps].sort((a, b) => b[1] - a[1]).slice(0, 4)
  return 'Daylens recorded ' + spell(days.reduce((n, x) => n + x.recorded_minutes, 0)) + ' over ' + days.length + (days.length === 1 ? ' day' : ' days') + '. The most time went to:\n\n' + top.map(([name, n]) => '- ' + name + ', ' + spell(n)).join('\n')
}
const SAYS = { waiting_on_you: 'is waiting for your answer', usage_limit: 'stopped at a usage limit', stalled: 'has gone quiet', working: 'is working', finished: 'has finished' }
const agents = (d) => {
  const waiting = d.sessions.filter((s) => s.status !== 'finished').sort((a, b) => Object.keys(SAYS).indexOf(a.status) - Object.keys(SAYS).indexOf(b.status))
  if (!waiting.length) return 'None of them is waiting on you.'
  return waiting.map((s) => '- ' + s.agent + ' on ' + s.branch + ' ' + (SAYS[s.status] ?? 'has stopped') + ' [' + s.cite + ']').join('\n')
}
const lines = require('node:readline').createInterface({ input: process.stdin })
lines.on('close', () => process.exit(0))
lines.on('line', async (l) => {
  const m = JSON.parse(l)
  if (m.type === 'control_request') send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { models: [{ ...model('opus', 'Default'), value: 'default' }, model('opus', 'Opus 5.6'), model('haiku', 'Haiku 5.5')] } } })
  if (m.type === 'control_response') return answered?.(m.response.response)
  if (m.type !== 'user') return
  send({ type: 'system', subtype: 'init', tools: ['mcp__daylens__get_day'] })
  const asked = m.message.content
  await wait(700)
  try {
    if (facts(asked, 'get_apps')) {
      const days = facts(asked, 'get_apps')
      await call('make_page', { title: 'Where my time goes', ...(days.from && { from: days.from, to: days.to }), blocks: [{ show: 'total' }, { show: 'groups', title: 'What it was for', as: 'pie' }, { show: 'over_time', title: 'Every day' }, { show: 'apps', top: 6 }, { show: 'sites', top: 6 }, { show: 'hours_of_day' }] })
      return await say('Here is where it went.')
    }
    const work = facts(asked, 'get_agent_work')
    if (work) return await say(agents(work))
    const day = facts(asked, 'get_day')
    if (day) return await say(oneDay(day))
    const days = facts(asked, 'list_days')
    if (days) return await say(manyDays(days))
  } catch (err) {
    console.error(String(err))
  }
  await say('This is Daylens TEST, so I can only answer a few questions, from its invented day. ' + TRY)
})
`
