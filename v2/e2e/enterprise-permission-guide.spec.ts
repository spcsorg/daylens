import { expect, test, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { close, launch, sized, takeErrors } from './daylens.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

async function dismiss(page: Page) {
  await page.getByRole('button', { name: 'Close guide' }).click().catch((error) => {
    if (!page.isClosed()) throw error
  })
  await expect.poll(() => page.isClosed()).toBe(true)
}

test('window permission guidance stays beside Settings while approved history imports', async ({}, info) => {
  const d = await launch({ world: 'pricing', onboarded: false })
  try {
    await sized(d)
    const fake = await d.app.evaluateHandle(({ BrowserWindow, ipcMain }, module) => {
      const { createRequire } = process.getBuiltinModule('node:module')!
      const { PermissionGuide } = createRequire(module)(module) as typeof import('../app/main/permissionGuide.ts')
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      const imported = Promise.withResolvers<void>()
      const calls: string[] = []
      let review = false
      let importing = false
      let panel: InstanceType<typeof PermissionGuide>
      // A stand-in for the Mac helper. No real system list, clipboard or Accessibility call.
      const frame = (step: 'add' | 'file' | 'choose' | 'review') => panel.update({ step, x: 24, y: 140, width: 294, height: 184 }, importing)
      const open = (mode: 'switch' | 'add' | 'replace') => {
        const guide = new PermissionGuide(mode, true, () => guide.close())
        panel = guide
        frame('add')
      }
      wc.send = (channel, ...args) => {
        if (channel !== 'shell') return send(channel, ...args)
        send('shell', { onboarded: false, review_history: review, helper: { running: true, accessibility: 'denied', titles: null } })
      }
      wc.send('shell')
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async (_, { a, step }) => {
        if (a === 'transfer_history') {
          calls.push(step)
          if (step === 'preview') return { ok: true, result: { token: 'example', first: 1_930_304_000_000, last: 1_930_304_000_000, hours: 0, records: 30, rules: 0 } }
          if (step === 'import') {
            importing = true
            await imported.promise
            review = importing = false
            frame('add')
            wc.send('shell')
          }
        }
        if (a === 'open_settings_privacy') {
          calls.push('settings')
          open('switch')
          return { ok: true, result: 'switch' }
        }
        return { ok: true }
      })
      return {
        start() { review = true; wc.send('shell') },
        calls: () => calls, finish: () => imported.resolve(),
        frame, open,
      }
    }, fileURLToPath(new URL('../app/main/permissionGuide.ts', import.meta.url)))
    const main = d.window.getByRole('main')
    await main.getByRole('button', { name: 'Start Daylens' }).click()
    await expect(main.getByRole('button', { name: 'Continue without' })).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('mac-permission.png'), animations: 'disabled' })
    await fake.evaluate(f => f.start())
    const dialog = d.window.getByRole('dialog', { name: 'Review history' })
    await dialog.getByRole('button', { name: 'Check history' }).click()
    expect(await fake.evaluate(f => f.calls())).toEqual(['preview'])
    await dialog.getByRole('button', { name: 'Add history' }).click()
    await expect(dialog.getByRole('status')).toHaveText('Adding history…')
    await d.window.screenshot({ path: info.outputPath('mac-adding-history.png'), animations: 'disabled' })
    const ready = d.app.waitForEvent('window')
    const start = Date.now()
    await dialog.getByRole('button', { name: 'Open System Settings' }).click()
    const guide = await ready
    await expect(guide.getByRole('heading')).toHaveText('Turn on Daylens Enterprise')
    console.log('First permission guide', Date.now() - start, 'ms')
    await expect(guide.getByRole('status')).toContainText('Adding history')
    expect(await fake.evaluate(f => f.calls())).toEqual(['preview', 'import', 'settings'])
    for (const theme of ['light', 'dark'] as const) {
      await guide.emulateMedia({ colorScheme: theme, reducedMotion: theme === 'light' ? 'no-preference' : 'reduce' })
      await guide.screenshot({ path: info.outputPath('mac-guide-' + theme + '.png'), animations: 'disabled' })
    }
    await fake.evaluate(f => f.finish())
    await expect(dialog).toHaveCount(0)
    await expect(guide.getByRole('status')).toContainText('check automatically')
    await dismiss(guide)
    for (const mode of ['add', 'replace'] as const) {
      const opening = d.app.waitForEvent('window')
      await fake.evaluate((f, mode) => f.open(mode), mode)
      const sheet = await opening
      for (const step of ['add', 'file', 'choose', 'review'] as const) {
        if (step !== 'add') await fake.evaluate((f, step) => f.frame(step), step)
        const heading = mode === 'replace' && step === 'add' ? 'Replace the old entry'
          : mode === 'replace' && step !== 'file' ? 'Confirm the change'
          : { add: 'Click + below the list', file: 'Choose Daylens Enterprise', choose: 'Choose your apps', review: 'Review access' }[step]
        await expect(sheet.getByRole('heading')).toHaveText(heading)
        await expect(sheet.getByRole('status')).toBeInViewport({ ratio: 1 })
        expect(await sheet.evaluate(() => document.body.scrollHeight <= innerHeight && document.body.scrollWidth <= innerWidth)).toBe(true)
        await sheet.screenshot({ path: info.outputPath('mac-guide-' + (mode === 'replace' ? mode + '-' + step : step) + '.png') })
      }
      await dismiss(sheet)
    }
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
