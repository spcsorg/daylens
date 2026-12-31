// What the firm's Daylens counts on someone's way in, and what its reports of a failure hold: fixed names, never their work.
import { expect, test } from '@playwright/test'
import { close, launch, open, takeErrors, type Daylens } from './daylens.ts'
import { fakeServices, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

// Made-up projects, unless a check of the real test ones names them: then what is kept here also goes there.
const live = process.env.DAYLENS_LIVE_USAGE
const usage = live ?? JSON.stringify({ analytics: { key: 'phc_' + 'example'.repeat(5), host: 'https://eu.i.posthog.com' }, sentryDsn: 'https://' + 'a'.repeat(32) + '@o1.ingest.de.sentry.io/42' })

const keep = (d: Daylens) => d.app.evaluate(({ net }, live) => {
  const sent: string[] = []
  const rest = globalThis.fetch
  Object.assign(globalThis, {
    e2eSent: sent,
    fetch: async (input: string | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      if (!/posthog|sentry/.test(url)) return rest(input, init)
      sent.push(String(init!.body))
      return live ? net.fetch(url, init) : new Response()
    },
  })
}, !!live)
const sent = (d: Daylens) => d.app.evaluate(() => (globalThis as unknown as { e2eSent: string[] }).e2eSent)
const events = async (d: Daylens) => (await sent(d)).filter((b) => b.startsWith('{"api_key"')).map((b) => JSON.parse(b) as { event: string; properties: Record<string, unknown> })

test('signing in, the first hour and a failure are counted, once, with nothing of the person or their work', async () => {
  let d = await launch({}, (w) => {
    returning({ sawFirm: true })(w)
    w.env.DAYLENS_TEST_USAGE = usage
  })
  try {
    await fakeServices(d)
    await keep(d)
    await signIn(d)
    await expect(d.window.getByRole('navigation')).toBeVisible()
    await expect.poll(async () => (await events(d)).map((e) => e.event), { timeout: 60_000 }).toEqual(expect.arrayContaining(['code_requested', 'code_sent', 'code_verified', 'signed_in', 'first_hour_recorded', 'sync_succeeded']))
    await d.window.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'October invoice for Harbor Studio' })))
    await expect.poll(async () => (await sent(d)).some((b) => b.includes('RendererException'))).toBe(true)
    for (const { properties } of await events(d)) expect(Object.keys(properties).sort()).toEqual(['$geoip_disable', '$ip', '$process_person_profile', 'source'])
    expect((await sent(d)).join()).not.toMatch(/invoice|harbor|memo|staff@|example (employee|firm)|member_1|org_1/i)
    takeErrors(d)
    if (live) await d.window.waitForTimeout(8_000)
    await d.app.close()

    // An older copy left no word of its install.
    d = await open(d.world)
    await fakeServices(d)
    await keep(d)
    await signIn(d)
    await expect(d.window.getByRole('navigation')).toBeVisible()
    await d.window.waitForTimeout(8_000)
    expect((await events(d)).map((e) => e.event)).not.toContain('first_hour_recorded')
  } finally {
    await close(d)
  }
})
