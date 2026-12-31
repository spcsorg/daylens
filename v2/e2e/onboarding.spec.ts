// A first run on an empty record: onboarding from the window-title permission to Today, remembered on disk.
import { test, expect } from '@playwright/test'
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { close, launch, screen, shows, sized, takeErrors } from './daylens.ts'
import { fakeClaude } from './fakeClaude.ts'
import fixtures from './fixtures.json' with { type: 'json' }

test('onboarding: the permission, an AI if they want one, then Today', async () => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    const f = fixtures.onboarding
    // The window's own frame, which Windows draws its caption buttons on, matches the page behind it.
    const frame = () => d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBackgroundColor())
    expect(await frame()).toBe('#FFFFFF')
    await shows(main, f.permission)
    await main.getByRole('button', { name: 'Continue', exact: true }).click()
    await shows(main, f.ai)
    for (const gone of ['Your day so far', 'API key']) await expect(main).not.toContainText(gone)
    // With no AI chosen, and Return alone.
    await d.window.keyboard.press('Enter')
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(fixtures.today[0]!.title)
    expect(await frame()).toBe('#F4F5F7')
    expect((JSON.parse(readFileSync(path.join(d.world.shell, 'shell.json'), 'utf8')) as { onboarded: boolean }).onboarded).toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('onboarding: the AI chosen is the one Chat asks, and hours still aren’t sent to one', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false }, fakeClaude)
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    await main.getByRole('button', { name: 'Continue', exact: true }).click()
    await main.getByRole('button', { name: 'Use Claude Code' }).click()
    await expect(main.getByRole('img', { name: 'Claude Code is chosen' })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Use Claude Code' })).toHaveCount(0)
    await expect(main.getByRole('button', { name: 'Open Today', exact: true })).toBeFocused()
    await d.window.screenshot({ path: info.outputPath('onboarding-ai-chosen.png'), animations: 'disabled' })
    await d.window.keyboard.press('Enter')
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(fixtures.today[0]!.title)
    await screen(d.window, 'Chat')
    await expect(main.getByLabel('Ask anything')).toBeVisible()
    expect(JSON.parse(readFileSync(path.join(d.world.shell, 'shell.json'), 'utf8'))).not.toHaveProperty('aiProvider')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('onboarding: an AI installed meanwhile is there on coming back, and Return still goes on after a click', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => {
    fakeClaude(w)
    rmSync(path.join(w.home, '.local', 'bin'), { recursive: true })
  })
  try {
    const main = d.window.getByRole('main')
    await main.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(main.getByRole('button', { name: /^(Install|Sign in to) Claude Code$/ })).toBeVisible()
    fakeClaude(d.world)
    await d.window.evaluate(() => void window.dispatchEvent(new Event('focus')))
    await expect(main.getByRole('button', { name: 'Use Claude Code' })).toBeVisible()
    await d.app.evaluate(({ shell }) => { shell.openExternal = async () => {} })
    await main.getByRole('button', { name: 'Privacy policy', exact: true }).click()
    await d.window.keyboard.press('Enter')
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(fixtures.today[0]!.title)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('onboarding: a late startup reply cannot undo a newer recorder status', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    const main = d.window.getByRole('main')
    await shows(main, fixtures.onboarding.permission)
    await d.app.evaluate(({ BrowserWindow, ipcMain }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      const initial = { platform: 'linux', onboarded: false, helper: { running: true, accessibility: 'not_applicable', titles: 'ok' } }
      const current = { ...initial, helper: { ...initial.helper, windows: false } }
      wc.send = (channel: string, ...args: unknown[]) => {
        if (channel !== 'shell') send(channel, ...args)
      }
      ipcMain.removeHandler('shell')
      ipcMain.handle('shell', () => {
        send('shell', current)
        return initial
      })
    })
    await d.window.reload()
    await shows(main, fixtures.onboarding.wayland)
    await expect(main.getByRole('button', { name: 'Open Today', exact: true })).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('recorder-status.png'), animations: 'disabled' })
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

test('onboarding: a failed finish keeps the choice of AI open and shows an error', async () => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    const main = d.window.getByRole('main')
    await shows(main, fixtures.onboarding.permission)
    await main.getByRole('button', { name: 'Continue', exact: true }).click()
    await shows(main, fixtures.onboarding.ai)
    await d.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async () => ({ ok: false, error: 'save_failed' }))
    })
    await main.getByRole('button', { name: 'Open Today', exact: true }).click()
    await expect(d.window.getByText('That didn’t work. Try again.', { exact: true })).toBeVisible()
    await shows(main, fixtures.onboarding.ai)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

// GNOME under Wayland, where a switch installs the extension that shows Daylens the window in front. The shell state
// and the action stand in for main, which would install it and restart capture.
test('onboarding: on GNOME under Wayland it points to the switch, which Today and Settings turn on and off, saying honestly whether GNOME reports', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    const main = d.window.getByRole('main')
    const f = fixtures.wayland_addon
    await shows(main, fixtures.onboarding.permission)
    await d.app.evaluate(({ BrowserWindow, ipcMain }) => {
      const g = globalThis as { e2eShell?: object; e2eActions?: unknown[] }
      g.e2eShell = { platform: 'linux', sharing: false, helper: { running: true, accessibility: 'not_applicable', titles: 'ok', windows: false }, wayland_addon: { desktop: 'gnome', on: false } }
      g.e2eActions = []
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      wc.send = (channel: string, ...args: unknown[]) => send(channel, ...(channel === 'shell' ? [{ ...(args[0] as object), ...g.e2eShell }] : args))
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async (_event, action: { a: string; on?: boolean }) => {
        g.e2eActions!.push(action)
        if (action.a === 'wayland_addon') {
          g.e2eShell = { ...g.e2eShell, wayland_addon: { desktop: 'gnome', on: action.on } }
          wc.send('shell', {})
        }
        return { ok: true }
      })
      wc.send('shell', { login_item: false, appearance: 'system', onboarded: false, bench: false })
    })
    await shows(main, [fixtures.onboarding.wayland[0]!, f.off])
    await main.getByRole('button', { name: 'Open Today', exact: true }).click()
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(fixtures.today[0]!.title)
    await shows(main, [f.off])
    await main.getByRole('button', { name: 'Turn on', exact: true }).click()
    await shows(main, [f.waiting])
    await expect(main.getByRole('button', { name: 'Turn on', exact: true })).toHaveCount(0)
    await screen(d.window, 'Settings')
    const toggle = main.getByRole('switch', { name: 'See the app in front' })
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await shows(main, [f.setting_waiting])
    // After signing in again the extension reports, and the helper says it sees windows.
    await d.app.evaluate(({ BrowserWindow }) => {
      const g = globalThis as { e2eShell?: { helper: object } }
      g.e2eShell = { ...g.e2eShell!, helper: { ...g.e2eShell!.helper, windows: true } }
      BrowserWindow.getAllWindows()[0]!.webContents.send('shell', {})
    })
    await shows(main, [f.setting_seen])
    await expect(main).not.toContainText(f.waiting)
    await d.window.screenshot({ path: info.outputPath('settings-wayland-addon.png'), animations: 'disabled' })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await shows(main, [f.setting_off])
    // Off, and after signing in again: Settings points to the switch below it, not to Settings.
    await d.app.evaluate(({ BrowserWindow }) => {
      const g = globalThis as { e2eShell?: { helper: object } }
      g.e2eShell = { ...g.e2eShell!, helper: { ...g.e2eShell!.helper, windows: false } }
      BrowserWindow.getAllWindows()[0]!.webContents.send('shell', {})
    })
    await shows(main, [f.setting_row_off])
    await expect(main).not.toContainText(f.off)
    expect((await d.app.evaluate(() => (globalThis as { e2eActions?: unknown[] }).e2eActions ?? [])).filter((a) => (a as { a: string }).a === 'wayland_addon')).toEqual([{ a: 'wayland_addon', on: true }, { a: 'wayland_addon', on: false }])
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
    await shows(main, fixtures.onboarding.permission)
    await main.getByRole('button', { name: 'Open System Settings', exact: true }).click()
    expect(await d.app.evaluate(() => (globalThis as { e2eOpened?: number }).e2eOpened)).toBe(1)
    await shows(d.window.locator('body'), fixtures.onboarding.recovery)
    await d.window.screenshot({ path: info.outputPath('onboarding-recovery.png'), animations: 'disabled' })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
