import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { close, launch, sized, takeErrors } from './daylens.ts'

const STEPS = {
  switch: 'Turn on Daylens in the list.',
  add: 'In the list, press +, then ⇧⌘G. Paste, and choose Open.',
  replace: 'In the list, remove Daylens if it’s there. Then press +, ⇧⌘G, and paste.',
}

for (const appearance of ['light', 'dark'] as const)
  test(`window titles: Allow says what is left to do in macOS’s list, and the bar goes by itself once access arrives (${appearance})`, async ({}, info) => {
    const d = await launch({ appearance }, (w) => { w.env.DEMO_ACCESSIBILITY = 'denied' })
    try {
      await sized(d)
      // Playwright shows every page light unless told to leave it to the app.
      await d.window.emulateMedia({ colorScheme: null })
      expect(await d.window.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(appearance === 'dark')
      // The real action opens System Settings.
      await d.app.evaluate(({ ipcMain }, steps) => {
        ipcMain.removeHandler('action')
        ipcMain.handle('action', async (_event, action) => ({ ok: true, ...(action.a === 'open_settings_privacy' && { result: steps.shift() }) }))
      }, Object.keys(STEPS))
      const bar = d.window.locator('.notice.problem')
      await expect(bar).toContainText('Daylens can’t see window titles.')
      await d.window.screenshot({ path: info.outputPath('titles-off.png'), animations: 'disabled' })
      await bar.getByRole('button', { name: 'Allow', exact: true }).click()
      for (const [step, text] of Object.entries(STEPS)) {
        await expect(bar).toContainText(text)
        await d.window.screenshot({ path: info.outputPath(`titles-${step}.png`), animations: 'disabled' })
        if (step !== 'replace') await bar.getByRole('button', { name: 'Open list', exact: true }).click()
      }
      writeFileSync(path.join(d.world.home, 'allowed'), '')
      await expect(bar).toHaveCount(0, { timeout: 30_000 })
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })
