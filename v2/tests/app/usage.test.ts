import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Prefs } from '../../app/main/prefs.ts'
import { shareUsage } from '../../app/main/usage.ts'

const destination = {
  analytics: { key: 'phc_' + 'example'.repeat(5), host: 'https://eu.i.posthog.com' },
  sentryDsn: 'https://' + 'a'.repeat(32) + '@o1.ingest.de.sentry.io/42',
}

function start(t: TestContext, o: { prefs?: Partial<Prefs>; version?: string; firstDay?: string; nowhere?: boolean; full?: boolean } = {}) {
  const sent: { url: string; body: string }[] = []
  const net = { up: true }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (!net.up) throw new Error('offline')
    sent.push({ url, body: String(init.body) })
    return new Response()
  })
  let prefs: Prefs = { onboarded: false, appearance: 'system', ...o.prefs }
  const save = (next: Partial<Prefs>) => {
    prefs = { ...prefs, ...next }
    if (o.full) throw new Error('ENOSPC')
  }
  const usage = shareUsage({
    version: o.version ?? '2.0.0-beta.3', os: 'darwin', destination: () => (o.nowhere ? undefined : destination),
    prefs: () => prefs, save, firstDay: async () => o.firstDay ?? null,
  })
  const settle = () => new Promise((r) => setTimeout(r, 5))
  const events = () => sent.filter((s) => s.url.includes('posthog')).map((s) => JSON.parse(s.body))
  return { usage, net, sent, events, names: () => events().map((e) => e.event), prefs: () => prefs, save, settle }
}

const at = (day: number, hour = 9) => new Date(2026, 2, day, hour).getTime()

test('nothing is sent before the person has seen the choice, or once it is off', async (t) => {
  const d = start(t, { prefs: { onboarded: true }, firstDay: '2020-01-01' })
  const everything = async () => {
    for (const m of ['installed', 'setup_finished', 'first_day_recorded', 'first_chat_answered'] as const) d.usage.reached(m)
    d.usage.recorded(at(2))
    d.usage.recorded(at(3))
    await d.usage.report('RendererExit', 'crashed')
    await d.settle()
  }
  await everything()
  d.usage.share(false)
  await everything()
  assert.deepEqual(d.sent, [])
  assert.deepEqual(d.prefs().usage!.waiting, [])
})

test('a new person counts once for each milestone and once a day', async (t) => {
  const d = start(t, { firstDay: '2026-03-02' })
  d.usage.share(true)
  d.save({ onboarded: true })
  d.usage.reached('setup_finished')
  d.usage.recorded(at(2))
  d.usage.recorded(at(2, 18))
  await d.settle()
  assert.deepEqual(d.names(), ['installed', 'setup_finished', 'active_day'])
  d.usage.recorded(at(3))
  d.usage.reached('first_chat_answered')
  d.usage.reached('first_chat_answered')
  await d.settle()
  assert.deepEqual(d.names().slice(3).sort(), ['active_day', 'first_chat_answered', 'first_day_recorded'])
  d.usage.share(false)
  d.usage.share(true)
  await d.settle()
  assert.equal(d.names().length, 6)
})

test('someone who already had Daylens is active, never a new install', async (t) => {
  const d = start(t, { prefs: { onboarded: true }, firstDay: '2026-01-01' })
  d.usage.share(true)
  d.usage.reached('first_chat_answered')
  d.usage.recorded(at(2))
  await d.settle()
  assert.deepEqual(d.names(), ['active_day'])
})

test('an update says which version it came from, and only a version', async (t) => {
  const log = (version: string) => ({ onboarded: true, sharing: true, usage: { version, day: '2026-03-02', done: ['installed', 'setup_finished', 'first_day_recorded', 'first_chat_answered'], waiting: [] } }) as Partial<Prefs>
  const d = start(t, { prefs: log('2.0.0-beta.2.1') })
  d.usage.recorded(at(2))
  await d.settle()
  const [event] = d.events()
  assert.equal(event.event, 'updated')
  assert.equal(event.properties.from_version, '2.0.0-beta.2.1')
  assert.equal(event.properties.version, '2.0.0-beta.3')
  const other = start(t, { prefs: log('/Users/example/notes') })
  other.usage.recorded(at(2))
  await other.settle()
  assert.equal(JSON.stringify(other.sent).includes('example/notes'), false)
})

test('what was counted offline arrives later, in order and once', async (t) => {
  const d = start(t)
  d.net.up = false
  d.usage.share(true)
  d.usage.reached('setup_finished')
  await d.settle()
  d.net.up = true
  d.usage.recorded(at(2))
  d.usage.recorded(at(2, 10))
  await d.settle()
  assert.deepEqual(d.names(), ['installed', 'setup_finished', 'active_day'])
  assert.deepEqual(d.prefs().usage!.waiting, [])
})

test('each day offline is counted, on its own day', async (t) => {
  const d = start(t)
  d.usage.share(true)
  await d.settle()
  d.net.up = false
  d.usage.recorded(at(2))
  await d.settle()
  d.usage.recorded(at(3))
  await d.settle()
  d.net.up = true
  d.usage.recorded(at(4))
  await d.settle()
  const days = d.events().filter((e) => e.event === 'active_day')
  assert.deepEqual(days.map((e) => Date.parse(e.timestamp)), [at(2), at(3), at(4)])
})

test('a failure that keeps happening is reported once a day, and an error the window survives is no crash', async (t) => {
  const d = start(t)
  d.usage.share(true)
  await d.settle()
  await d.usage.report('CaptureExit', 'crashed')
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120_000 })
  await d.usage.report('CaptureExit', 'crashed')
  await d.usage.report('RendererException')
  t.mock.timers.tick(24 * 3600_000)
  await d.usage.report('CaptureExit', 'crashed')
  t.mock.timers.reset()
  await d.settle()
  assert.equal(d.sent.filter((s) => s.url.includes('sentry')).length, 3)
  assert.equal(d.names().filter((n) => n === 'crashed').length, 2)
})

test('a restart on the same day does not report the same failure again', async (t) => {
  const first = start(t)
  first.usage.share(true)
  await first.usage.report('MainException')
  await first.settle()
  const again = start(t, { prefs: first.prefs() })
  await again.usage.report('MainException')
  await again.usage.report('CaptureExit', 'crashed')
  await again.settle()
  assert.deepEqual(again.names(), ['crashed'])
  assert.equal(again.sent.filter((s) => s.url.includes('sentry')).length, 1)
})

test('a failure whose report did not arrive is tried again after a restart', async (t) => {
  const first = start(t)
  first.usage.share(true)
  await first.settle()
  first.net.up = false
  await first.usage.report('MainException')
  first.net.up = true
  await first.usage.report('MainException')
  assert.equal(first.sent.filter((s) => s.url.includes('sentry')).length, 0)
  const again = start(t, { prefs: first.prefs() })
  await again.usage.report('MainException')
  assert.equal(again.sent.filter((s) => s.url.includes('sentry')).length, 1)
})

test('two failures at once are both remembered', async (t) => {
  const d = start(t)
  d.usage.share(true)
  await Promise.all([d.usage.report('CaptureExit', 'crashed'), d.usage.report('ReaderExit', 'crashed')])
  assert.deepEqual(d.prefs().usage!.failed!.keys.sort(), ['CaptureExit,crashed', 'ReaderExit,crashed'])
})

test('a settings file damaged by hand does not stop a report', async (t) => {
  for (const keys of [undefined, 1, 'CaptureExit,crashed']) {
    const failed = { day: new Date().toLocaleDateString('en-CA'), keys }
    const d = start(t, { prefs: { onboarded: true, sharing: true, usage: { version: '2.0.0-beta.3', done: [], waiting: [], failed } } as unknown as Partial<Prefs> })
    await d.usage.report('CaptureExit', 'crashed')
    assert.equal(d.sent.filter((s) => s.url.includes('sentry')).length, 1)
  }
})

test('an AI that is signed out or not installed is not reported', async (t) => {
  const d = start(t)
  d.usage.share(true)
  await d.usage.report('AiFailed', 'signed_out')
  await d.usage.report('AiFailed', 'not_installed')
  await d.settle()
  assert.equal(d.prefs().usage!.failed, undefined)
  assert.deepEqual(d.names(), ['installed'])
  assert.equal(d.sent.length, 1)
})

test('a disk that refuses the save never stops recording', (t) => {
  const d = start(t, { prefs: { onboarded: true, sharing: true, usage: { version: '2.0.0-beta.3', done: [], waiting: [] } }, full: true })
  d.usage.recorded(at(2))
})

test('turning it off forgets what was waiting', async (t) => {
  const d = start(t)
  d.net.up = false
  d.usage.share(true)
  await d.settle()
  d.usage.share(false)
  d.net.up = true
  d.usage.share(true)
  await d.settle()
  assert.deepEqual(d.sent, [])
})

test('no two events share an ID, and each holds only its name, the version and the system', async (t) => {
  const d = start(t)
  d.usage.share(true)
  d.usage.reached('setup_finished')
  await d.settle()
  await d.usage.report('CaptureExit', 'crashed')
  await d.usage.report('UpdateFailed', 'download')
  await d.usage.report('AiFailed', 'not_isolated')
  await d.settle()
  const events = d.events()
  assert.deepEqual(events.map((e) => e.event), ['installed', 'setup_finished', 'crashed', 'update_failed'])
  assert.equal(new Set(events.map((e) => e.distinct_id)).size, events.length)
  for (const e of events) {
    assert.deepEqual(Object.keys(e).sort(), ['api_key', 'distinct_id', 'event', 'properties', 'timestamp'])
    assert.deepEqual(e.properties, { source: 'personal', $process_person_profile: false, $geoip_disable: true, $ip: '0.0.0.0', version: '2.0.0-beta.3', os: 'darwin' })
  }
  const reports = d.sent.filter((s) => s.url.includes('sentry')).map((s) => JSON.parse(s.body.split('\n')[2]!))
  assert.deepEqual(reports.map((r) => [r.exception.values[0].type, r.level, r.tags]), [
    ['CaptureExit', 'fatal', { reason: 'crashed', os: 'darwin' }],
    ['UpdateFailed', 'error', { reason: 'download', os: 'darwin' }],
    ['AiFailed', 'error', { reason: 'not_isolated', os: 'darwin' }],
  ])
  for (const r of reports) assert.deepEqual(r.user, { ip_address: '0.0.0.0' })
})

test('a build with nowhere to send makes no request and keeps no queue', async (t) => {
  const d = start(t, { nowhere: true })
  d.usage.share(true)
  await d.usage.report('RendererExit', 'crashed')
  await d.settle()
  assert.deepEqual(d.sent, [])
  assert.deepEqual(d.prefs().usage!.waiting, [])
})
