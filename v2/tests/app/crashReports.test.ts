import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crashReporter, type Failure } from '../../app/shared/crashReports.ts'

const dsn = 'https://' + 'a'.repeat(32) + '@o1.ingest.de.sentry.io/42'

test('reporting is disabled for missing, private or non-Sentry destinations', () => {
  for (const invalid of [undefined, '', dsn.replace('@', ':secret@'), dsn + '?token=test',
    dsn.replace('io/', 'io.example.test/'), dsn.replace('https:', 'http:')]) {
    assert.equal(crashReporter(invalid), undefined)
  }
})

test('only a fixed failure and reason enter the event, without stack traces or memory attachments', async t => {
  const calls: { url: string; init: RequestInit }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response()
  })
  const report = crashReporter(dsn, '1.2.3-beta.1')!
  await report('private@example.test' as Failure)
  await report('RendererExit', 'clean-exit')
  await report('RendererExit', 'killed')
  await report('RendererExit', 'secret')
  await report('RendererExit', 'oom')
  await report('RendererExit', 'oom')
  assert.equal(calls.length, 1)
  const { url, init } = calls[0]!
  assert.equal(url, 'https://o1.ingest.de.sentry.io/api/42/envelope/')
  assert.equal(init.credentials, 'omit')
  assert.equal(init.referrerPolicy, 'no-referrer')
  assert.equal(init.redirect, 'error')
  assert.equal(init.headers, undefined)
  const envelope = String(init.body).split('\n').map(line => JSON.parse(line))
  const { event_id, timestamp } = envelope[2]
  assert.match(event_id, /^[a-f0-9]{32}$/)
  assert.ok(Number.isFinite(timestamp))
  assert.deepEqual(envelope, [
    { event_id, dsn },
    { type: 'event' },
    {
      event_id, timestamp, platform: 'javascript', level: 'fatal', release: 'desktop@1.2.3-beta.1',
      tags: { reason: 'oom' }, fingerprint: ['RendererExit', 'oom'],
      exception: { values: [{ type: 'RendererExit', value: 'oom' }] },
    },
  ])
})

test('reporting failures stay isolated and back off across categories after rate limiting', async t => {
  let sent = 0
  t.mock.method(globalThis, 'fetch', async () => {
    if (++sent === 1) throw new Error('offline')
    return new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
  })
  const report = crashReporter(dsn)!
  await report('MainException')
  await report('HelperStopped')
  await report('PreloadFailed')
  assert.equal(sent, 2)
})
