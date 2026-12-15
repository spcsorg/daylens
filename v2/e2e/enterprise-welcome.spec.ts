// Enterprise first run: the three welcome steps, Back and Continue, then the existing finish to Today. Runs only on a
// build made with VITE_DAYLENS_ENTERPRISE=1; the standard build keeps the personal onboarding.
import { test, expect, type Locator } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { close, launch, sized, takeErrors, type Daylens } from './daylens.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1', 'enterprise build only')

const STEPS = [
  ['Your calendar fills itself in', 'Meetings, documents and email turn into your day, grouped by client.'],
  ['Teams calls are picked up for you', 'Teams calls show up with who joined and which client it was for.'],
  ['Change anything by asking', 'If something is off, type a sentence to update the entry.'],
] as const

async function onStep(main: Locator, i: number): Promise<void> {
  const [title, lead] = STEPS[i]!
  await expect(main.getByRole('heading', { level: 1 })).toHaveText(title)
  await expect(main.getByText(lead, { exact: true })).toBeVisible()
  await expect(main.getByRole('img', { name: `Step ${i + 1} of 3` })).toBeVisible()
  await expect(main.getByRole('button', { name: 'Back', exact: true })).toHaveCount(i === 0 ? 0 : 1)
}

const onboarded = (d: Daylens) => (JSON.parse(readFileSync(path.join(d.world.shell, 'shell.json'), 'utf8')) as { onboarded: boolean }).onboarded

test('enterprise welcome: three steps with Back, then Today, remembered on disk', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    const next = main.getByRole('button', { name: 'Continue', exact: true })
    await onStep(main, 0)
    await expect(main).not.toContainText('Let Daylens see your windows')
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-1.png'), animations: 'disabled' })
    await next.click()
    await onStep(main, 1)
    await main.getByRole('button', { name: 'Back', exact: true }).click()
    await onStep(main, 0)
    await next.click()
    await onStep(main, 1)
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-2.png'), animations: 'disabled' })
    await next.click()
    await onStep(main, 2)
    const cards = main.locator('.wl-stage .wl-card')
    await expect(cards).toHaveCount(2)
    for (const card of await cards.all()) await expect(card).toBeInViewport({ ratio: 1 })
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-3.png'), animations: 'disabled' })
    expect(onboarded(d)).toBe(false)
    await next.click()
    await expect(d.window.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(onboarded(d)).toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

// Where there is no permission to ask for (Windows), the last Continue finishes; a failed save says so and stays put.
test('enterprise welcome: a failed finish keeps the last step open and shows an error', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    await onStep(main, 0)
    await d.app.evaluate(({ BrowserWindow, ipcMain }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      const windows = { helper: { running: true, accessibility: 'not_applicable', titles: null } }
      wc.send = (channel: string, ...args: unknown[]) => send(channel, ...(channel === 'shell' ? [{ ...(args[0] as object), ...windows }] : args))
      wc.send('shell', { login_item: false, appearance: 'system', onboarded: false, bench: false })
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async () => ({ ok: false, error: 'save_failed' }))
    })
    const next = main.getByRole('button', { name: 'Continue', exact: true })
    await next.click()
    await next.click()
    await onStep(main, 2)
    await next.click()
    await expect(d.window.getByText('That didn’t work. Try again.', { exact: true })).toBeVisible()
    await onStep(main, 2)
    await expect(next).toBeEnabled()
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-save-error.png'), animations: 'disabled' })
    expect(onboarded(d)).toBe(false)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
