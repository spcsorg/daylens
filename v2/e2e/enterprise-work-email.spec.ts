import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { SyncConfig, SyncPayload, TimesheetDue } from '../app/shared/desktopSync.ts'
import type { ShellState } from '../app/shared/types.ts'
import { close, launch, sized, takeErrors, type Daylens } from './daylens.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

const member = { memberId: 'member_1', orgId: 'org_1', name: 'Example Employee', email: 'staff@example.com', orgName: 'Example Firm', role: 'employee' }

const attach = async (d: Daylens, name: string) => test.info().attach(name, {
  body: await d.window.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled', scale: 'css' }), contentType: 'image/png',
})

// Keep the real account, IPC and vault paths. Stub the network, browser and OS keyring.
async function fakeServices(d: Daylens, offline = false, person = member) {
  return d.app.evaluateHandle(({ safeStorage, shell }, { person, offline }) => {
    safeStorage.isEncryptionAvailable = () => true
    if (process.platform === 'linux') safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
    safeStorage.encryptString = (value) => Buffer.from(value).reverse()
    safeStorage.decryptString = (value) => Buffer.from(value).reverse().toString()
    const factor = { strategy: 'email_code', email_address_id: 'idn_1' }
    const start = { id: 'sia_1', status: 'needs_first_factor', supported_first_factors: [factor] }
    const headers = { Authorization: 'Bearer fixture-client-token' }
    const sync = { offline, reads: 0, failed: [] as SyncPayload[], accepted: [] as SyncPayload[], opened: [] as string[], failOpen: false, timesheet: null as TimesheetDue | null }
    shell.openExternal = async (url) => {
      if (sync.failOpen) throw new Error('Browser unavailable')
      sync.opened.push(url)
    }
    let email: string | null = null
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const auth = request.headers.get('authorization')
      if (request.headers.get('origin') !== 'daylens://app') throw new Error('Unexpected origin')
      if (request.method === 'GET' && request.url === 'https://work.example.com/api/desktop/me' && auth === 'Bearer fixture-session-token') {
        return email === person.email ? Response.json(person) : Response.json({}, { status: 403 })
      }
      if (request.url === 'https://work.example.com/api/desktop/sync') {
        if (email !== person.email || auth !== 'Bearer fixture-session-token' || request.headers.get('X-Daylens-Org') !== person.orgId ||
            request.headers.get('X-Daylens-Member') !== person.memberId) return Response.json({}, { status: 403 })
        if (request.method === 'GET') {
          sync.reads++
          return Response.json({
            clients: [{ id: 'cafe', name: 'Corner Café', code: 'CAF', aliases: [], domains: ['cornercafe.example'], emailDomains: [] }],
            projects: [{ id: 'billing', clientId: 'cafe', name: 'Billing', code: 'BIL', keywords: ['invoice for October'] }],
            timeZone: 'America/Phoenix',
            timesheet: sync.timesheet,
          } satisfies SyncConfig & { timesheet: TimesheetDue | null })
        }
        if (request.method === 'POST' && request.headers.get('content-type') === 'application/json') {
          const payload = await request.json() as SyncPayload
          if (sync.offline) {
            sync.failed.push(payload)
            return Response.json({}, { status: 503 })
          }
          sync.accepted.push(payload)
          return Response.json({ ok: true })
        }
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
    return sync
  }, { person, offline })
}

// Seeds a returning member's own folder, leaving the signed-out app with no session.
const returning = (prefs: object) => (w: Daylens['world']) => {
  w.env.DAYLENS_TEST_WORK_ACCOUNT = '1'
  const id = createHash('sha256').update(JSON.stringify([member.orgId, member.memberId])).digest('hex')
  const members = path.join(w.shell, 'Enterprise', 'members')
  mkdirSync(members, { recursive: true })
  renameSync(w.data, path.join(members, id))
  writeFileSync(path.join(members, id, 'shell.json'), JSON.stringify({ ...JSON.parse(readFileSync(path.join(w.shell, 'shell.json'), 'utf8')), ...prefs }))
}

function forgedLink(d: Daylens, page: string) {
  return d.window.evaluate(page => {
    const { daylens } = window as unknown as { daylens: { action(input: unknown): Promise<unknown> } }
    return daylens.action({ a: 'work_open', page, role: 'owner' })
  }, page)
}

test('nothing is recorded before Start Daylens, and only a verified work member can press it', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => { w.env.DAYLENS_TEST_WORK_ACCOUNT = '1' })
  const page = d.window
  const vault = path.join(d.world.shell, 'Enterprise', 'work-session')
  const shell = () => page.evaluate(() => (window as unknown as { daylens: { shell(): Promise<ShellState> } }).daylens.shell())
  const act = (a: object) => page.evaluate(a => (window as unknown as { daylens: { action(input: unknown): Promise<unknown> } }).daylens.action(a), a)
  const idle = async () => {
    expect(await shell()).toMatchObject({ capture: 'stopped', helper: { running: false } })
    expect(await d.app.evaluate(({ app }) => app.getAppMetrics().some(p => /^Daylens (Capture|Reader)$/.test(p.name ?? p.serviceName ?? '')))).toBe(false)
    expect(existsSync(path.join(d.world.shell, 'Enterprise', 'members'))).toBe(false)
    for (const a of [{ a: 'onboarded' }, { a: 'resume' }]) expect(await act(a)).toEqual({ ok: false, error: 'denied' })
    await page.keyboard.press('Control+Comma')
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0)
    await page.keyboard.press('Control+k')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('navigation')).toHaveCount(0)
  }
  const locked = async () => {
    await idle()
    expect(await shell()).toMatchObject({ workAccount: { member: null } })
    expect(existsSync(vault)).toBe(false)
    expect(await forgedLink(d, 'my-week')).toEqual({ ok: false, error: 'denied' })
    expect(await act({ a: 'work_start' })).toEqual({ ok: false, error: 'denied' })
  }
  try {
    const service = await fakeServices(d)
    await sized(d)
    const email = page.getByRole('textbox', { name: 'Work email' })
    const code = page.locator('input[autocomplete="one-time-code"]')
    const next = page.getByRole('button', { name: 'Continue', exact: true })
    await expect(email).toBeVisible()
    await expect(page.locator('canvas.wl-sky')).toHaveAttribute('data-renderer', /^(webgl|fallback)$/)
    await attach(d, 'work-email')
    await locked()
    await email.fill('unassigned@example.com')
    await next.click()
    await code.fill('111111')
    await expect(page.getByRole('alert')).toContainText('That code didn’t work.')
    await attach(d, 'wrong-code')
    await code.fill('424242')
    await expect(page.getByRole('alert')).toContainText('This work email doesn’t have access')
    await attach(d, 'access-denied')
    await locked()

    await page.getByRole('button', { name: 'Use a different email' }).click()
    await email.fill(member.email)
    await next.click()
    await code.fill('424242')
    await expect(page.getByRole('heading', { name: 'Your calendar fills itself in' })).toBeVisible()
    await expect.poll(shell).toMatchObject({ workAccount: { member } })
    expect(existsSync(vault)).toBe(true)
    for (let step = 1; step <= 3; step++) {
      await expect(page.getByRole('img', { name: `Step ${step} of 4` })).toBeVisible()
      await next.click()
    }
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('What Example Firm sees')
    await expect(page.getByText('Example Firm never sees', { exact: true })).toBeVisible()
    await attach(d, 'what-the-firm-sees')
    await idle()
    expect(await service.evaluate(s => s.reads)).toBe(0)
    await page.getByRole('button', { name: 'Start Daylens', exact: true }).click()
    await expect.poll(shell).toMatchObject({ capture: 'running', helper: { running: true }, saw_firm: true, workAccount: { member } })
    for (const a of ['assistant_apps', 'assistant_test']) expect(await act({ a })).toEqual({ ok: false, error: 'denied' })
    const rail = page.getByRole('navigation')
    await expect(rail.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
    const profile = rail.getByRole('button', { name: 'Profile and settings' })
    await expect(profile).toContainText(member.name)
    await expect(rail.getByRole('button', { name: /People & clients|Approvals|Reports/ })).toHaveCount(0)
    expect(await forgedLink(d, 'reports')).toEqual({ ok: false, error: 'denied' })
    await profile.click()
    await page.getByRole('menuitem', { name: 'My timesheet' }).click()
    await expect.poll(() => service.evaluate(s => s.opened)).toEqual(['https://work.example.com/my-week'])
    await profile.click()
    await page.getByRole('menuitem', { name: 'Profile' }).click()
    const account = page.getByRole('tabpanel', { name: 'Account' })
    await expect(account).toContainText(member.name)
    await expect(account).toContainText(member.email)
    await attach(d, 'work-account')
    const renderer = await page.evaluate(() => JSON.stringify([document.body.innerHTML, localStorage, sessionStorage, document.cookie]))
    expect(renderer + JSON.stringify(await shell())).not.toMatch(/fixture-(client|session)-token/)
    expect(takeErrors(d)).toEqual([])
    // The app quits on this click, and Playwright's own click sometimes fails when the window closes under it. A trial
    // click checks the button can be clicked; the page then makes the click itself.
    const signOut = account.getByRole('button', { name: 'Sign out' })
    await signOut.click({ trial: true })
    await Promise.all([d.app.waitForEvent('close'), signOut.evaluate((button) => void setTimeout(() => (button as HTMLButtonElement).click(), 0))])
    expect(existsSync(vault)).toBe(false)
  } finally {
    await close(d)
  }
})

test('a sign-in that cannot be saved securely says why, not that the email lacks access', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => { w.env.DAYLENS_TEST_WORK_ACCOUNT = '1' })
  const page = d.window
  try {
    await fakeServices(d)
    await d.app.evaluate(({ safeStorage }) => { safeStorage.encryptString = () => { throw new Error('Keychain locked') } })
    await sized(d)
    await page.getByRole('textbox', { name: 'Work email' }).fill(member.email)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.locator('input[autocomplete="one-time-code"]').fill('424242')
    await expect(page.getByRole('alert')).toContainText('couldn’t save or read your sign-in securely')
    await expect(page.getByRole('alert')).not.toContainText('doesn’t have access')
    expect(existsSync(path.join(d.world.shell, 'Enterprise', 'work-session'))).toBe(false)
  } finally {
    await close(d)
  }
})

test('Account shows the failed upload, then retries the same attributed work automatically', async () => {
  const d = await launch({ world: 'bakery' }, returning({ sawFirm: true }))
  const page = d.window
  try {
    const sync = await fakeServices(d, true, { ...member, role: 'admin', name: 'Example Admin' })
    await sized(d, { width: 1280, height: 800 })
    await page.getByRole('textbox', { name: 'Work email' }).fill(member.email)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    // The sign-in document has loaded, but Electron can still report background resources loading.
    await page.waitForLoadState('load')
    const restore = await d.app.evaluateHandle(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]!.webContents
      const original = Object.getOwnPropertyDescriptor(contents, 'isLoading')
      Object.defineProperty(contents, 'isLoading', { configurable: true, value: () => true })
      return () => {
        if (original) Object.defineProperty(contents, 'isLoading', original)
        else Reflect.deleteProperty(contents, 'isLoading')
      }
    })
    await page.locator('input[autocomplete="one-time-code"]').fill('424242')
    const rail = page.getByRole('navigation')
    const reports = rail.getByRole('button', { name: 'Reports', exact: true })
    await expect(reports).toBeVisible()
    await expect(page.locator('.ent-block[data-hour]').first()).toBeVisible()
    await restore.evaluate(reset => reset())
    await attach(d, 'work-admin-rail')
    expect(await forgedLink(d, '//other.example')).toEqual({ ok: false, error: 'denied' })
    for (const name of ['People & clients', 'Approvals', 'Reports']) {
      await rail.getByRole('button', { name, exact: true }).click()
    }
    await expect.poll(() => sync.evaluate(s => s.opened)).toEqual([
      'https://work.example.com/directory', 'https://work.example.com/timesheets', 'https://work.example.com/reports',
    ])
    await page.getByRole('button', { name: 'Profile and settings' }).click()
    await page.getByRole('menuitem', { name: 'Profile' }).click()
    const account = page.getByRole('tabpanel', { name: 'Account' })
    await expect(account).toContainText('Offline. Daylens will retry automatically.')
    await attach(d, 'work-retry')
    await sync.evaluate((service) => { service.offline = false })
    await expect(account).toContainText('Last synced on', { timeout: 25_000 })
    await expect(account).not.toContainText('Offline')
    await attach(d, 'work-synced')
    await page.keyboard.press('Escape')
    await sync.evaluate(s => { s.failOpen = true })
    await reports.click()
    await expect(page.getByText(/Daylens couldn’t open that page/)).toBeVisible()

    const { reads, failed, accepted } = await sync.jsonValue()
    expect(reads).toBeGreaterThanOrEqual(2)
    const original = failed[0]!
    const invoice = original.blocks.find((b) => b.projectId === 'billing')
    expect(invoice).toMatchObject({ clientId: 'cafe', kind: 'work', app: 'Mail', label: 'Email', summary: null, deleted: false })
    expect(accepted[0]?.deviceId).toBe(original.deviceId)
    expect(accepted.flatMap((batch) => batch.blocks)).toContainEqual(invoice)
    expect(JSON.stringify([failed, accepted])).not.toMatch(/Corner Café|invoice for October|cornercafe\.example|fixture-(client|session)-token/)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('an unsent timesheet reminds once its deadline is near, and the reminder opens that week', async () => {
  const d = await launch({ world: 'bakery' }, returning({ sawFirm: true }))
  const page = d.window
  try {
    const sync = await fakeServices(d)
    await sync.evaluate((service) => { service.timesheet = { weekStart: '2031-03-17', dueMs: Date.now() + 2 * 3_600_000 } })
    // Catch the real notification at the OS boundary, even on runners without a notification service.
    const shown = await d.app.evaluateHandle(({ Notification }) => {
      const notes: Electron.Notification[] = []
      Notification.isSupported = () => true
      Notification.prototype.show = function () {
        if (this.title.startsWith('Your timesheet')) notes.push(this)
      }
      return notes
    })
    await page.getByRole('textbox', { name: 'Work email' }).fill(member.email)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.locator('input[autocomplete="one-time-code"]').fill('424242')
    await expect.poll(() => shown.evaluate(notes => notes.length)).toBe(1)
    const { title, body } = await shown.evaluate(([note]) => ({ title: note!.title, body: note!.body }))
    expect(title).toMatch(/^Your timesheet is due (today|tomorrow) at \d{1,2}:\d{2} [AP]M$/)
    expect(body).toBe('Your week of 17–23 March isn’t sent yet.')
    await shown.evaluate(([note]) => note!.emit('click', {}))
    await expect.poll(() => sync.evaluate(s => s.opened)).toEqual(['https://work.example.com/my-week?date=2031-03-17'])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('Start Daylens holds for someone who closed the app before setup was finished', async () => {
  const d = await launch({ world: 'bakery' }, returning({ onboarded: false, sawFirm: true }))
  const page = d.window
  try {
    await fakeServices(d)
    await sized(d, { width: 1280, height: 800 })
    await page.getByRole('textbox', { name: 'Work email' }).fill(member.email)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.locator('input[autocomplete="one-time-code"]').fill('424242')
    const shell = () => page.evaluate(() => (window as unknown as { daylens: { shell(): Promise<ShellState> } }).daylens.shell())
    await expect.poll(shell).toMatchObject({ capture: 'running', helper: { running: true }, saw_firm: true })
    // Only macOS has a permission left to ask for.
    if (process.platform === 'darwin') await expect(page.getByRole('heading', { name: 'Let Daylens see your windows' })).toBeVisible()
    else await expect(page.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Start Daylens' })).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('someone set up before the page came keeps recording, and reads what the firm sees once', async () => {
  const d = await launch({ world: 'bakery' }, returning({}))
  const page = d.window
  try {
    await fakeServices(d)
    await sized(d, { width: 1280, height: 800 })
    await page.getByRole('textbox', { name: 'Work email' }).fill(member.email)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.locator('input[autocomplete="one-time-code"]').fill('424242')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('What Example Firm sees')
    const shell = () => page.evaluate(() => (window as unknown as { daylens: { shell(): Promise<ShellState> } }).daylens.shell())
    const recorder = () => d.app.evaluate(({ app }) => app.getAppMetrics().find(p => (p.name ?? p.serviceName) === 'Daylens Capture')?.pid)
    await expect.poll(shell).toMatchObject({ capture: 'running', helper: { running: true }, onboarded: true, saw_firm: false })
    const before = await recorder()
    expect(before).toBeTruthy()
    await expect(page.getByRole('button', { name: 'Back' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Start Daylens' })).toHaveCount(0)
    await attach(d, 'what-the-firm-sees-returning')
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(page.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })).toBeVisible()
    expect(await shell()).toMatchObject({ capture: 'running', saw_firm: true })
    expect(await recorder()).toBe(before)
    await page.reload()
    await expect(page.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })).toBeVisible()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
