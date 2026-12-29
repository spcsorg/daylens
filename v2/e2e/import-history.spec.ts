import { test, expect } from '@playwright/test'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { makeWorld, source } from '../app/tools/world.ts'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, screen, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

for (const appearance of ['light', 'dark'] as const) {
  test(`import a saved calendar in ${appearance}`, async ({}, info) => {
    const backup = makeWorld({ now: '2031-03-04T00:30:00Z', zone: fixtures.zone })
    const args = process.platform === 'linux' && !process.env.DISPLAY && !process.env.DAYLENS_E2E_APP ? ['--ozone-platform=headless', ...source().args] : undefined
    const d = await launch({ world: 'empty', appearance }, undefined, args)
    try {
      await sized(d)
      await d.window.emulateMedia({ colorScheme: appearance })
      await expect(d.window.locator('html')).toHaveAttribute('data-theme', appearance)
      const folder = appearance === 'light'
      await d.app.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      }, folder ? backup.data : path.join(backup.data, DB_FILE))
      const check = async () => {
        await screen(d.window, 'Settings')
        await d.window.getByRole('button', { name: 'Import history' }).click()
        await d.window.getByRole('button', { name: folder ? 'Choose folder' : 'Choose file' }).click()
      }
      await check()
      const dialog = d.window.getByRole('dialog', { name: 'Import history' })
      await expect(dialog).toContainText('activity record')
      await expect(dialog).toContainText('2031')
      await d.window.screenshot({ path: info.outputPath('preview.png'), animations: 'disabled' })
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await check()
      await dialog.getByRole('button', { name: 'Import', exact: true }).click()
      await expect(d.window.getByText('History imported.')).toBeVisible()
      await expect(d.window.getByText('Monday, 3 March', { exact: true }).first()).toBeVisible()
      await d.window.screenshot({ path: info.outputPath('imported.png'), animations: 'disabled' })
      await check()
      await expect(dialog).toContainText('nothing new')
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
      rmSync(backup.root, { recursive: true, force: true })
    }
  })
}
