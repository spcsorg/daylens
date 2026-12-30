import { expect, test } from '@playwright/test'
import { close, launch, sized, takeErrors } from './daylens.ts'

test('the staff pages’ styles stay off personal setup, so the AI list draws one box', async () => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d, { width: 1120, height: 680 })
    const main = d.window.getByRole('main')
    await expect(d.window.locator('.daylight-brand')).toHaveCSS('top', '56px')
    await main.getByRole('button', { name: 'Continue', exact: true }).click()
    const rows = main.locator('.ob-rows > .chat-choice')
    await expect(rows).toHaveCount(2)
    for (const row of await rows.all()) {
      await expect(row).toHaveCSS('box-shadow', 'none')
      await expect(row).toHaveCSS('min-height', '74px')
      await expect(row).toHaveCSS('padding', '14px 18px')
    }
    await expect(main.locator('.ob-rows')).not.toHaveCSS('box-shadow', 'none')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('exploring the painting does not save preferences or open System Settings', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, w => { w.env.DEMO_ACCESSIBILITY = 'denied' })
  try {
    const main = d.window.getByRole('main')
    const settings = main.getByRole('button', { name: 'Open System Settings' })
    await expect(settings).toBeVisible()
    await d.app.evaluate(({ ipcMain }) => {
      const actions: string[] = []
      Object.assign(globalThis, { firstRunActions: actions })
      ipcMain.removeHandler('action')
      ipcMain.handle('action', (_event, action) => {
        actions.push(action.a)
        return { ok: true }
      })
    })
    const sun = main.getByRole('slider', { name: 'Sun, morning to evening' })
    await expect(sun).toHaveAttribute('aria-valuenow', '0')
    await sun.press('End')
    await expect(sun).toHaveAttribute('aria-valuenow', '100')
    await sun.press('Enter')
    const boat = main.getByRole('button', { name: /Sailboat/ })
    await boat.press('ArrowRight')
    await boat.press('Enter')
    await expect(settings).toBeVisible()
    const actions = () => d.app.evaluate(() => (globalThis as { firstRunActions?: string[] }).firstRunActions)
    expect(await actions()).toEqual([])
    await settings.press('Enter')
    await expect.poll(actions).toContain('open_settings_privacy')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

for (const appearance of ['light', 'dark'] as const) {
  test(`window titles are optional and a grant advances setup in ${appearance}`, async ({}, info) => {
    const d = await launch({ appearance, world: 'empty', onboarded: false }, w => { w.env.DEMO_ACCESSIBILITY = 'denied' })
    try {
      await sized(d, { width: 1120, height: 680 })
      await d.window.emulateMedia({ colorScheme: appearance })
      const main = d.window.getByRole('main')
      await expect(main.getByRole('button', { name: 'Continue without' })).toBeVisible()
      await expect(main).toContainText('window titles')
      await d.window.screenshot({ animations: 'disabled', path: info.outputPath('titles.png') })
      await d.app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('action')
        ipcMain.handle('action', (_, a) => ({ ok: true, result: a.a === 'open_settings_privacy' ? 'add' : null }))
      })
      await main.getByRole('button', { name: 'Open System Settings' }).click()
      await expect(main).toContainText('Choose Apps')
      await d.app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.webContents.send('shell', { onboarded: false, helper: { running: true, accessibility: 'granted' } })
      })
      await expect(main.getByRole('heading', { name: 'Choose an AI' })).toBeVisible()
      await d.window.screenshot({ animations: 'disabled', path: info.outputPath('choice.png') })
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })
}
