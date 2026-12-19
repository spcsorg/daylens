// A first run on an empty record: onboarding from the window-title permission to Today, remembered on disk.
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { close, launch, shows, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

test('onboarding: the permission, the day so far, then Today', async () => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    const f = fixtures.onboarding
    await shows(main, f.permission)
    await main.getByRole('button', { name: 'Continue', exact: true }).click()
    await shows(main, f.morning)
    await main.getByRole('button', { name: 'Open Today', exact: true }).click()
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(fixtures.today[0]!.title)
    expect((JSON.parse(readFileSync(path.join(d.world.shell, 'shell.json'), 'utf8')) as { onboarded: boolean }).onboarded).toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

// A Wayland session, where the helper can't see the window in front, stood in for here by the shell state the app sends
// then, kept in every later send: the stand-in helper still runs.
test('onboarding: in a Wayland session it says apps can’t be seen and opens Today without asking for a permission', async () => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    const main = d.window.getByRole('main')
    const f = fixtures.onboarding
    await shows(main, f.permission)
    await d.app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      const wayland = { platform: 'linux', helper: { running: true, accessibility: 'not_applicable', titles: 'ok', windows: false } }
      wc.send = (channel: string, ...args: unknown[]) => send(channel, ...(channel === 'shell' ? [{ ...(args[0] as object), ...wayland }] : args))
      wc.send('shell', { login_item: false, appearance: 'system', onboarded: false, bench: false })
    })
    await shows(main, f.wayland)
    for (const text of ['Let Daylens see your windows', 'is noting', 'Starting', 'Open System Settings']) await expect(main).not.toContainText(text)
    await main.getByRole('button', { name: 'Open Today', exact: true }).click()
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(fixtures.today[0]!.title)
    await shows(main, [fixtures.wayland_notice])
    expect((JSON.parse(readFileSync(path.join(d.world.shell, 'shell.json'), 'utf8')) as { onboarded: boolean }).onboarded).toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('onboarding: a failed finish keeps the Wayland step open and shows an error', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await shows(d.window.getByRole('main'), fixtures.onboarding.permission)
    await d.app.evaluate(({ BrowserWindow, ipcMain }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      const wayland = { platform: 'linux', helper: { running: true, accessibility: 'not_applicable', titles: 'ok', windows: false } }
      wc.send = (channel: string, ...args: unknown[]) => send(channel, ...(channel === 'shell' ? [{ ...(args[0] as object), ...wayland }] : args))
      wc.send('shell', { login_item: false, appearance: 'system', onboarded: false, bench: false })
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async () => ({ ok: false, error: 'save_failed' }))
    })
    const main = d.window.getByRole('main')
    await shows(main, fixtures.onboarding.wayland)
    await main.getByRole('button', { name: 'Open Today', exact: true }).click()
    await expect(d.window.getByText('That didn’t work. Try again.', { exact: true })).toBeVisible()
    await shows(main, fixtures.onboarding.wayland)
    await d.window.screenshot({ path: info.outputPath('onboarding-save-error.png'), animations: 'disabled' })
    expect((JSON.parse(readFileSync(path.join(d.world.shell, 'shell.json'), 'utf8')) as { onboarded: boolean }).onboarded).toBe(false)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

// An upgrade signed differently can leave an old Daylens entry on in the list while the new one is denied.
test('onboarding: after opening System Settings, a denied permission says how to recover an entry already on', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false }, w => { w.env.DEMO_ACCESSIBILITY = 'denied' })
  try {
    await sized(d)
    await d.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async (_event, action) => {
        if (action.a === 'open_settings_privacy') (globalThis as { e2eOpened?: number }).e2eOpened = ((globalThis as { e2eOpened?: number }).e2eOpened ?? 0) + 1
        return { ok: true }
      })
    })
    const main = d.window.getByRole('main')
    await shows(main, ['Let Daylens see your windows', 'Waiting for you'])
    await main.getByRole('button', { name: 'Open System Settings', exact: true }).click()
    expect(await d.app.evaluate(() => (globalThis as { e2eOpened?: number }).e2eOpened)).toBe(1)
    await shows(d.window.locator('body'), fixtures.onboarding.recovery)
    await d.window.screenshot({ path: info.outputPath('onboarding-recovery.png'), animations: 'disabled' })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
