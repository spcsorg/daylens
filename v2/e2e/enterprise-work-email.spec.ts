import { expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { ShellState } from '../app/shared/types.ts'
import { close, launch, sized, takeErrors, type Daylens } from './daylens.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

const member = { memberId: 'member_1', orgId: 'org_1', name: 'Example Employee', email: 'staff@example.com', orgName: 'Example Firm', role: 'employee' }

// Keep the real account, IPC and vault paths. Only the network and OS keyring are stand-ins.
async function fakeServices(d: Daylens) {
  await d.app.evaluate(({ safeStorage }, person) => {
    safeStorage.isEncryptionAvailable = () => true
    if (process.platform === 'linux') safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
    safeStorage.encryptString = (value) => Buffer.from(value).reverse()
    safeStorage.decryptString = (value) => Buffer.from(value).reverse().toString()
    const factor = { strategy: 'email_code', email_address_id: 'idn_1' }
    const start = { id: 'sia_1', status: 'needs_first_factor', supported_first_factors: [factor] }
    const headers = { Authorization: 'Bearer fixture-client-token' }
    let email: string | null = null
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const auth = request.headers.get('authorization')
      if (request.headers.get('origin') !== 'daylens://app') throw new Error('Unexpected origin')
      if (request.method === 'GET' && request.url === 'https://work.example.com/api/desktop/me' && auth === 'Bearer fixture-session-token') {
        return email === person.email ? Response.json(person) : Response.json({}, { status: 403 })
      }
      if (request.method !== 'POST' || url.origin !== 'https://clerk.example.com' || url.searchParams.get('_is_native') !== '1') throw new Error('Unexpected request')
      const fields = new URLSearchParams(await request.text())
      if (url.pathname === '/v1/client/sign_ins' && !auth) {
        email = fields.get('identifier')
        return Response.json({ response: start }, { headers })
      }
      if (auth !== headers.Authorization) throw new Error('Expected the native client token')
      if (url.pathname === '/v1/client/sign_ins/sia_1/prepare_first_factor' && fields.get('strategy') === 'email_code') {
        return Response.json({ response: { ...start, first_factor_verification: { strategy: 'email_code', status: 'unverified' } } })
      }
      if (url.pathname === '/v1/client/sign_ins/sia_1/attempt_first_factor' && fields.get('strategy') === 'email_code') {
        if (fields.get('code') !== '424242') return Response.json({ errors: [{ code: 'form_code_incorrect' }] }, { status: 422 })
        return Response.json({ response: { ...start, status: 'complete', created_session_id: 'sess_1', first_factor_verification: { strategy: 'email_code', status: 'verified' } } })
      }
      if (url.pathname === '/v1/client/sessions/sess_1/tokens') return Response.json({ jwt: 'fixture-session-token' })
      if (url.pathname === '/v1/client/sessions/sess_1/remove') return Response.json({})
      throw new Error('Unexpected Clerk request')
    }
  }, member)
}

test('only a verified work member can start capture, see history and open Settings', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => { w.env.DAYLENS_TEST_WORK_ACCOUNT = '1' })
  const page = d.window
  const attach = async (name: string) => test.info().attach(name, {
    body: await page.screenshot({ animations: 'disabled', scale: 'css' }), contentType: 'image/png',
  })
  const vault = path.join(d.world.shell, 'Enterprise', 'work-session')
  const shell = () => page.evaluate(() => (window as unknown as { daylens: { shell(): Promise<ShellState> } }).daylens.shell())
  const locked = async () => {
    expect(await shell()).toMatchObject({ capture: 'stopped', helper: { running: false }, workAccount: { member: null } })
    expect(await d.app.evaluate(({ app }) => app.getAppMetrics().some(p => /^Daylens (Capture|Reader)$/.test(p.name ?? p.serviceName ?? '')))).toBe(false)
    expect(existsSync(path.join(d.world.shell, 'Enterprise', 'members'))).toBe(false)
    expect(existsSync(vault)).toBe(false)
    await page.keyboard.press('Control+Comma')
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0)
    await page.keyboard.press('Control+k')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('navigation')).toHaveCount(0)
  }
  try {
    await fakeServices(d)
    await sized(d)
    const email = page.getByRole('textbox', { name: 'Work email' })
    const code = page.locator('input[autocomplete="one-time-code"]')
    const next = page.getByRole('button', { name: 'Continue', exact: true })
    await expect(email).toBeVisible()
    await expect(page.locator('canvas.wl-sky')).toHaveAttribute('data-renderer', /^(webgl|fallback)$/)
    await attach('work-email')
    await locked()
    await email.fill('unassigned@example.com')
    await next.click()
    await code.fill('111111')
    await expect(page.getByRole('alert')).toContainText('That code didn’t work.')
    await attach('wrong-code')
    await code.fill('424242')
    await expect(page.getByRole('alert')).toContainText('This work email doesn’t have access')
    await attach('access-denied')
    await locked()

    await page.getByRole('button', { name: 'Use a different email' }).click()
    await email.fill(member.email)
    await next.click()
    await code.fill('424242')
    await expect(page.getByRole('heading', { name: 'Your calendar fills itself in' })).toBeVisible()
    await expect.poll(shell).toMatchObject({ capture: 'running', helper: { running: true }, workAccount: { member } })
    expect(existsSync(vault)).toBe(true)
    for (const a of ['assistant_apps', 'assistant_test']) {
      const result = await page.evaluate(a => (window as unknown as { daylens: { action(input: { a: string }): Promise<unknown> } }).daylens.action({ a }), a)
      expect(result).toEqual({ ok: false, error: 'denied' })
    }
    for (let step = 1; step <= 3; step++) {
      await expect(page.getByRole('img', { name: `Step ${step} of 3` })).toBeVisible()
      await next.click()
    }
    const rail = page.getByRole('navigation')
    await expect(rail.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
    const profile = rail.getByRole('button', { name: 'Profile and settings' })
    await expect(profile).toContainText(member.name)
    await profile.click()
    await page.getByRole('menuitem', { name: 'Profile' }).click()
    const account = page.getByRole('tabpanel', { name: 'Account' })
    await expect(account).toContainText(member.name)
    await expect(account).toContainText(member.email)
    await attach('work-account')
    const renderer = await page.evaluate(() => JSON.stringify([document.body.innerHTML, localStorage, sessionStorage, document.cookie]))
    expect(renderer + JSON.stringify(await shell())).not.toMatch(/fixture-(client|session)-token/)
    expect(takeErrors(d)).toEqual([])
    await Promise.all([d.app.waitForEvent('close'), account.getByRole('button', { name: 'Sign out' }).click({ noWaitAfter: true })])
    expect(existsSync(vault)).toBe(false)
  } finally {
    await close(d)
  }
})
