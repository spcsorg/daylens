import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dashboardSettings, DashboardConfigurationError } from '../../app/main/localDashboard.ts'
import { createWorkEmail } from '../../app/main/workEmail.ts'

const marker = '{"localDashboard":true}'
const key = (host: string) => 'pk_test_' + Buffer.from(host + '$').toString('base64url')
const settings = { server: 'http://localhost:3000', publishableKey: key('sample.clerk.accounts.dev') }
const read = (value: unknown) => dashboardSettings(marker, () => JSON.stringify(value))

test('only the dedicated package reads local dashboard settings', () => {
  const regular = { ...settings, server: 'https://work.example' }
  assert.deepEqual(dashboardSettings(JSON.stringify(regular), () => assert.fail('unexpected local read')), regular)
  assert.deepEqual(read(settings), settings)
  assert.throws(() => dashboardSettings(marker, () => { throw new Error('missing') }), DashboardConfigurationError)
  assert.throws(() => dashboardSettings(marker, () => '{'), DashboardConfigurationError)
  assert.throws(() => dashboardSettings(JSON.stringify({ localDashboard: true, ...regular }), () => JSON.stringify(settings)))
})

test('local settings accept only a bare localhost origin and a Clerk development key', () => {
  for (const server of ['https://work.example', 'https://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost',
    'http://localhost:0', 'http://localhost:65536', 'http://a@localhost:3000', settings.server + '/', settings.server + '?x', settings.server + '#x']) {
    assert.throws(() => read({ ...settings, server }), DashboardConfigurationError)
  }
  for (const publishableKey of [null, 'pk_test_x', settings.publishableKey.replace('test', 'live'), key('login.example'),
    key('name.clerk.accounts.dev.example'), key('a@sample.clerk.accounts.dev'), key('clerk.accounts.dev:443')]) {
    assert.throws(() => read({ ...settings, publishableKey }), DashboardConfigurationError)
  }
  assert.throws(() => read({ ...settings, secret: 'ignored' }), DashboardConfigurationError)
})

test('changed dashboard ports or issuers never receive the previous session', async () => {
  for (const change of [{ server: 'http://localhost:3001' }, { publishableKey: key('other.clerk.accounts.dev') }]) {
    let calls = 0
    const vault = {
      load: () => JSON.stringify({ me: settings.server + '/api/desktop/me', issuer: 'https://sample.clerk.accounts.dev', token: 'example', session: 'session' }),
      save() {}, clear() {},
    }
    const auth = createWorkEmail({ ...read({ ...settings, ...change }), vault, fetch: async () => { calls++; throw new Error() } })
    await assert.rejects(auth.resume(), { code: 'denied' })
    assert.equal(calls, 0)
  }
})

test('local telemetry keeps only valid public destinations and never blocks sign-in', () => {
  const analytics = { key: 'phc_' + 'a'.repeat(32), host: 'https://us.i.posthog.com' }
  const sentryDsn = 'https://' + 'b'.repeat(32) + '@o1.ingest.us.sentry.io/42'
  assert.deepEqual(read({ ...settings, analytics: { ...analytics, extra: 'ignored' }, sentryDsn }), { ...settings, analytics, sentryDsn })
  assert.deepEqual(read({ ...settings, analytics: { ...analytics, host: 'https://other.example' }, sentryDsn: 'invalid' }), settings)
})
