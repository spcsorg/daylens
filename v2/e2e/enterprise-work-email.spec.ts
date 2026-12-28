import { expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { ShellState } from '../app/shared/types.ts'
import { close, launch, sized, takeErrors, type Daylens } from './daylens.ts'
import { attach, fakeServices, member, openAccount, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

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
    await expect(page.getByRole('tab')).toHaveCount(0)
    await page.keyboard.press('Control+k')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('navigation')).toHaveCount(0)
  }
  const locked = async () => {
    await idle()
    expect(await shell()).toMatchObject({ workAccount: { member: null } })
    expect(existsSync(vault)).toBe(false)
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
    const account = await openAccount(d)
    for (const text of [member.name, member.email, member.orgName]) await expect(account).toContainText(text)
    await expect(account.getByRole('listitem')).toHaveCount(8)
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
    await signIn(d)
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
    await sized(d, { width: 1280, height: 680 })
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
    await expect(page.locator('.session').first()).toBeVisible()
    await restore.evaluate(reset => reset())
    const account = await openAccount(d)
    await expect(account).toContainText('Offline. Daylens will retry automatically.')
    await attach(d, 'work-retry')
    await sync.evaluate((service) => { service.offline = false })
    await expect(account).toContainText('Last synced on', { timeout: 25_000 })
    await expect(account).not.toContainText('Offline')
    await attach(d, 'work-synced')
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

test('a refused upload resumes after the same member is verified again', async () => {
  const d = await launch({ world: 'bakery' }, returning({ sawFirm: true }))
  try {
    const sync = await fakeServices(d)
    await sync.evaluate((service) => { service.expireUpload = true })
    await signIn(d)
    await expect.poll(() => sync.evaluate((s) => s.accepted.length), { timeout: 20_000 }).toBeGreaterThan(0)
    const { failed, accepted } = await sync.jsonValue()
    expect(failed).toHaveLength(1)
    expect(failed[0]!.blocks.length).toBeGreaterThan(0)
    expect(accepted.flatMap((batch) => batch.blocks)).toContainEqual(failed[0]!.blocks[0])
    await expect(await openAccount(d)).toContainText('Last synced on')
  } finally {
    await close(d)
  }
})

test('someone who signed in with a code and is removed before Daylens closes is signed out', async () => {
  const d = await launch({ world: 'bakery' }, returning({ sawFirm: true }))
  try {
    const sync = await fakeServices(d, true)
    await signIn(d)
    await expect(d.window.locator('.session').first()).toBeVisible()
    const vault = path.join(d.world.shell, 'Enterprise', 'work-session')
    expect(existsSync(vault)).toBe(true)
    const closed = d.app.waitForEvent('close', { timeout: 40_000 })
    await sync.evaluate((service) => { service.removed = true })
    await closed
    expect(existsSync(vault)).toBe(false)
  } finally {
    await close(d)
  }
})

/** Catches the real notification at the OS boundary, even on runners without a notification service or anyone at the computer. */
const timesheetNotes = (d: Daylens) => d.app.evaluateHandle(({ Notification, powerMonitor }) => {
  const notes: Electron.Notification[] = []
  powerMonitor.getSystemIdleTime = () => 0
  Notification.isSupported = () => true
  Notification.prototype.show = function () {
    if (this.title.startsWith('Your timesheet')) notes.push(this)
  }
  return notes
})

test('last week’s unsent timesheet reminds once, and the reminder opens that week', async () => {
  const d = await launch({ world: 'bakery', days: 4 }, returning({ sawFirm: true }))
  const page = d.window
  try {
    const sync = await fakeServices(d)
    await sync.evaluate((service) => { service.timesheet = { weekStart: '2031-02-24' } })
    const shown = await timesheetNotes(d)
    await signIn(d)
    await expect.poll(() => shown.evaluate(notes => notes.length)).toBe(1)
    const { title, body } = await shown.evaluate(([note]) => ({ title: note!.title, body: note!.body }))
    expect(title).toBe('Your timesheet isn’t sent yet')
    expect(body).toBe('Open your week of 24 February – 2 March to check and send it.')
    await shown.evaluate(([note]) => note!.emit('click', {}))
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText('24 February – 2 March')
    expect(await sync.evaluate(s => s.opened), 'nothing opens a browser').toEqual([])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('an unsent week with nothing recorded in it isn’t reminded', async () => {
  const d = await launch({ world: 'bakery' }, returning({ sawFirm: true }))
  try {
    const sync = await fakeServices(d)
    await sync.evaluate((service) => { service.timesheet = { weekStart: '2031-02-24' } })
    const shown = await timesheetNotes(d)
    await signIn(d)
    await expect.poll(() => sync.evaluate((s) => s.accepted.length)).toBeGreaterThan(0)
    expect(await shown.evaluate((notes) => notes.length)).toBe(0)
  } finally {
    await close(d)
  }
})

test('Start Daylens holds for someone who closed the app before setup was finished', async () => {
  const d = await launch({ world: 'bakery' }, returning({ onboarded: false, sawFirm: true }))
  const page = d.window
  try {
    await fakeServices(d)
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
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
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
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
