// The published privacy policy is a click away in Settings and in onboarding, and a failure to open it is said.
import { test, expect, type ElectronApplication } from '@playwright/test'
import { close, launch, screen, shows, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

const PRIVACY_URL = 'https://christian-tonny.dev/daylens/privacy'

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

test('Settings: Privacy policy opens the published page, and says so when it can’t', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    await screen(d.window, 'Settings')
    await main.getByRole('tab', { name: 'Recording & privacy', exact: true }).click()
    await shows(main, ['Privacy policy', 'What Daylens records, what stays on this computer, and how you control it.'])
    const read = main.getByRole('button', { name: 'Read', exact: true })
    await read.scrollIntoViewIfNeeded()
    await d.window.screenshot({ path: info.outputPath('settings-privacy.png'), animations: 'disabled' })

    await stubActions(d.app, true)
    await read.click()
    await expect.poll(() => opened(d.app)).toEqual([PRIVACY_URL])

    await stubActions(d.app, false)
    await read.click()
    await expect(d.window.getByText('Daylens couldn’t open the privacy policy. Try again.', { exact: true })).toBeVisible()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('onboarding: the day so far links to the privacy policy', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    await shows(main, fixtures.onboarding.permission)
    await main.getByRole('button', { name: 'Continue', exact: true }).click()
    await shows(main, fixtures.onboarding.morning)
    await d.window.screenshot({ path: info.outputPath('onboarding-privacy.png'), animations: 'disabled' })
    await stubActions(d.app, true)
    await main.getByRole('button', { name: 'Read the privacy policy', exact: true }).click()
    await expect.poll(() => opened(d.app)).toEqual([PRIVACY_URL])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
