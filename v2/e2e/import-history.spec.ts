import { test, expect } from '@playwright/test'
import { readdirSync, rmSync } from 'node:fs'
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
      await dialog.getByRole('button', { name: 'Done' }).click()
      await d.window.getByRole('button', { name: 'Import history' }).click()
      const general = await d.window.getByRole('tab', { name: 'General' }).elementHandle()
      await dialog.getByRole('button', { name: 'Choose folder' }).evaluate((el, tab) => {
        ;(el as HTMLElement).click()
        ;(tab as HTMLElement).click()
      }, general)
      await expect(dialog).toBeHidden()
      // A request queued behind the preview waits for the copy without cancelling its token.
      await d.window.evaluate(() => (window as unknown as { daylens: { action(a: object): Promise<unknown> } }).daylens.action({ a: 'history_cancel', token: 'different' }))
      await expect.poll(() => readdirSync(d.world.data).filter(f => f.startsWith('.upgrade-'))).toEqual([])
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
      rmSync(backup.root, { recursive: true, force: true })
    }
  })
}

for (const appearance of ['light', 'dark'] as const) {
  test(`setup keeps its place through cancel, failure and import in ${appearance}`, async ({}, info) => {
    const backup = makeWorld({ now: '2031-03-04T00:30:00Z', zone: fixtures.zone })
    const d = await launch({ world: 'empty', appearance, onboarded: false })
    try {
      await sized(d, { width: 1120, height: 680 })
      await d.window.emulateMedia({ colorScheme: appearance })
      const main = d.window.getByRole('main')
      await main.getByRole('button', { name: 'Continue', exact: true }).click()
      await expect(main.getByText('Also in Settings')).toBeVisible()
      await d.window.screenshot({ path: info.outputPath('setup.png'), animations: 'disabled' })
      await d.app.evaluate(({ dialog }, folder) => {
        const picks = ['', folder + '/missing', folder]
        dialog.showOpenDialog = async () => {
          const file = picks.shift()
          return { canceled: !file, filePaths: file ? [file] : [] }
        }
      }, backup.data)
      const launchImport = main.getByRole('button', { name: 'Import history' })
      await launchImport.click()
      const dialog = d.window.getByRole('dialog', { name: 'Import history' })
      const choose = dialog.getByRole('button', { name: 'Choose folder' })
      await choose.click()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(launchImport).toBeVisible()
      await launchImport.click()
      await choose.click()
      await expect(dialog.getByRole('alert')).toBeVisible()
      await choose.click()
      await expect(dialog).toContainText('activity record')
      await d.window.screenshot({ path: info.outputPath('confirm.png'), animations: 'disabled' })
      await dialog.getByRole('button', { name: 'Import', exact: true }).click()
      await expect(main.getByText('History imported', { exact: true })).toBeVisible()
      await main.getByRole('button', { name: 'Open Today' }).click()
      await expect(d.window.getByRole('navigation')).toBeVisible()
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
      rmSync(backup.root, { recursive: true, force: true })
    }
  })
}
