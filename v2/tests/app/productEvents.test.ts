import assert from 'node:assert/strict'
import { test } from 'node:test'
import { productEvents, project, type ProductEvent } from '../../app/shared/productEvents.ts'

const key = 'phc_' + 'example'.repeat(5)
const host = 'https://eu.i.posthog.com'

test('missing configuration, personal credentials and non-ingestion destinations never make a request', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => new Response())
  for (const config of [undefined, { key: '', host }, { key: key.replace('phc_', 'phx_'), host },
    { key, host: host + '/?code=123456' }, { key, host: host + '.example.test' }]) {
    await productEvents('desktop', config)('code_sent')
  }
  const capture = productEvents('desktop', { key, host })
  await capture('private note' as ProductEvent)
  await capture('ask_usage')
  await capture('ask_usage', { input_tokens: -1, output_tokens: 20, cost_micro_usd: 25 })
  assert.equal(send.mock.callCount(), 0)
})

test('one anonymous visit spans the funnel and only numeric ledger data leaves with Ask usage', async t => {
  const calls: { url: string; init: RequestInit }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response()
  })
  const visit = productEvents('desktop', project(key, host))
  const usage = { input_tokens: 130, output_tokens: 14, cost_micro_usd: 20 }
  const record = { ...usage, ref: 'read:42', provider: 'test provider', model: 'sample', prompt: 'sample question', email: 'staff@example.test' }
  await visit('code_sent', record)
  await visit('welcome_completed')
  await visit('ask_usage', record)
  await productEvents('desktop', project(key, host))('code_sent')
  const events = calls.map(({ url, init }) => {
    assert.equal(url, host + '/i/v0/e/')
    assert.equal(init.method, 'POST')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.equal(init.redirect, 'error')
    assert.deepEqual(init.headers, { 'Content-Type': 'application/json' })
    const { timestamp, ...event } = JSON.parse(String(init.body))
    assert.equal(new Date(timestamp).toISOString(), timestamp)
    return event
  })
  const distinct_id = events[0].distinct_id
  assert.match(distinct_id, /^[0-9a-f-]{36}$/)
  const properties = { source: 'desktop', $process_person_profile: false, $geoip_disable: true, $ip: '0.0.0.0' }
  assert.deepEqual(events.slice(0, 3), [
    { api_key: key, distinct_id, event: 'code_sent', properties },
    { api_key: key, distinct_id, event: 'welcome_completed', properties },
    { api_key: key, distinct_id, event: 'ask_usage', properties: { ...properties, ...usage } },
  ])
  assert.notEqual(events[3].distinct_id, distinct_id)
})

test('a blocked capture request does not reject the application action', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  await productEvents('web', project(key, 'https://us.i.posthog.com'))('reports_opened')
  assert.equal(send.mock.callCount(), 1)
})

test('only personal events, which are sent again, wait longer for an answer', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response())
  const timeout = t.mock.method(AbortSignal, 'timeout')
  await productEvents('personal', { key, host })('installed')
  for (const source of ['desktop', 'web', 'server'] as const) await productEvents(source, { key, host })('week_approved')
  assert.deepEqual(timeout.mock.calls.map(c => c.arguments[0]), [8000, 3000, 3000, 3000])
})
