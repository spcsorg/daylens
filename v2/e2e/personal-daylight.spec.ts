import { expect, test } from '@playwright/test'
import { close, launch, takeErrors } from './daylens.ts'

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
