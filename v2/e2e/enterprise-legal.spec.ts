// Daylens Enterprise links the work privacy policy and the terms from sign-in and from Account, never the personal
// policy. Runs only on a build made with VITE_DAYLENS_ENTERPRISE=1.
import { expect, test, type ElectronApplication } from '@playwright/test'
import { close, launch, sized, takeErrors, welcomeSignIn } from './daylens.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1', 'Daylens Enterprise only: build and run with VITE_DAYLENS_ENTERPRISE=1')

const WORK_PRIVACY_URL = 'https://christian-tonny.dev/daylens/work-privacy'
const TERMS_URL = 'https://christian-tonny.dev/daylens/terms'

// Answers every action with `ok` and keeps the web addresses asked for, so no browser opens.
async function stubActions(app: ElectronApplication, ok: boolean): Promise<void> {
  await app.evaluate(({ ipcMain }, ok) => {
    const opened: string[] = []
    Object.assign(globalThis, { e2eOpened: opened })
    ipcMain.removeHandler('action')
    ipcMain.handle('action', async (_event, action: { a: string; url?: string }) => {
      if (action.a === 'open_url') opened.push(action.url!)
      return ok ? { ok: true } : { ok: false, error: 'failed' }
    })
  }, ok)
}

const opened = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { e2eOpened: string[] }).e2eOpened)

test('sign-in links the terms and the work privacy policy, and says when one can’t open', async ({}, info) => {
  test.skip(!!process.env.DAYLENS_E2E_APP, 'Sign-in fixtures are only injected from source')
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    await welcomeSignIn(d)
    const main = d.window.getByRole('main')
    await d.window.screenshot({ path: info.outputPath('sign-in-legal.png'), animations: 'disabled' })
    await stubActions(d.app, true)
    await main.getByRole('button', { name: 'Terms', exact: true }).click()
    await main.getByRole('button', { name: 'Privacy policy', exact: true }).click()
    await expect.poll(() => opened(d.app)).toEqual([TERMS_URL, WORK_PRIVACY_URL])
    await stubActions(d.app, false)
    await main.getByRole('button', { name: 'Privacy policy', exact: true }).click()
    await expect(d.window.getByText('Daylens couldn’t open the privacy policy. Try again.', { exact: true })).toBeVisible()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('Account links the work privacy policy and the terms', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d)
    await d.window.getByRole('navigation').getByRole('button', { name: 'Profile and settings' }).click()
    await d.window.getByRole('menu', { name: 'Profile' }).getByRole('menuitem', { name: 'Profile' }).click()
    const account = d.window.getByRole('dialog', { name: 'Settings' }).getByRole('tabpanel', { name: 'Account' })
    const privacy = account.locator('.ent-row', { hasText: 'Privacy policy' })
    const terms = account.locator('.ent-row', { hasText: 'Terms' })
    await privacy.scrollIntoViewIfNeeded()
    await d.window.screenshot({ path: info.outputPath('account-legal.png'), animations: 'disabled' })
    await stubActions(d.app, true)
    await privacy.getByRole('button', { name: 'Read', exact: true }).click()
    await terms.getByRole('button', { name: 'Read', exact: true }).click()
    await expect.poll(() => opened(d.app)).toEqual([WORK_PRIVACY_URL, TERMS_URL])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
