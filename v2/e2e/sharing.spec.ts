// "Share crash reports and usage": setup shows it, someone who already had Daylens sees it before anything is sent, and
// Settings turns it off.
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { close, launch, screen, sized, takeErrors, type Daylens } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

const LABEL = 'Share crash reports and usage'
const saved = (d: Daylens) => (JSON.parse(readFileSync(path.join(d.world.shell, 'shell.json'), 'utf8')) as { sharing?: boolean | null }).sharing

// Made-up projects, and a stand-in for the network that keeps what would have left.
const usage = JSON.stringify({ analytics: { key: 'phc_' + 'example'.repeat(5), host: 'https://eu.i.posthog.com' }, sentryDsn: 'https://' + 'a'.repeat(32) + '@o1.ingest.de.sentry.io/42' })
const hold = (d: Daylens) => d.app.evaluate(() => {
  const sent: string[] = []
  Object.assign(globalThis, { e2eSent: sent, fetch: async (_url: string, init: { body: string }) => (sent.push(init.body), new Response()) })
})
const sent = (d: Daylens) => d.app.evaluate(() => (globalThis as unknown as { e2eSent: string[] }).e2eSent)
const crash = (d: Daylens) => d.window.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'October invoice' })))

test('sharing: someone who already had Daylens sees it before anything is sent', async ({}, info) => {
  const d = await launch({ sharing: null }, (w) => { w.env.DAYLENS_TEST_USAGE = usage })
  try {
    await hold(d)
    await sized(d)
    const box = d.window.getByRole('dialog', { name: LABEL })
    await expect(box.getByRole('switch', { name: LABEL })).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('sharing-notice.png'), animations: 'disabled' })
    await crash(d)
    await d.window.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
    await crash(d)
    expect(saved(d)).toBeNull()
    expect(await sent(d)).toEqual([])

    await d.window.reload()
    await box.getByRole('button', { name: 'Continue' }).click()
    await expect(box).toHaveCount(0)
    expect(saved(d)).toBe(true)
    await crash(d)
    await expect.poll(async () => (await sent(d)).some((body) => body.includes('RendererException'))).toBe(true)
    expect((await sent(d)).join()).not.toContain('invoice')

    const main = d.window.getByRole('main')
    await screen(d.window, 'Settings')
    await main.getByRole('tab', { name: 'Recording & privacy', exact: true }).click()
    const toggle = main.getByRole('switch', { name: LABEL })
    await expect(toggle).toBeChecked()
    await toggle.scrollIntoViewIfNeeded()
    await d.window.screenshot({ path: info.outputPath('sharing-settings.png'), animations: 'disabled' })
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    expect(saved(d)).toBe(false)
    takeErrors(d)
  } finally {
    await close(d)
  }
})

test('sharing: turned off in setup, nothing is sent', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => { w.env.DAYLENS_TEST_USAGE = usage })
  try {
    await hold(d)
    const main = d.window.getByRole('main')
    await main.getByRole('switch', { name: LABEL }).click()
    await main.getByRole('button', { name: 'Continue', exact: true }).click()
    // Chosen already, so the next step doesn't ask again.
    await expect(main.getByRole('button', { name: 'Open Today', exact: true })).toBeVisible()
    await expect(main.getByRole('switch', { name: LABEL })).toHaveCount(0)
    await main.getByRole('button', { name: 'Open Today', exact: true }).click()
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(fixtures.today[0]!.title)
    expect(saved(d)).toBe(false)
    expect(await sent(d)).toEqual([])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('sharing: turned off, it stays off when setup moves on by itself', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => { w.env.DAYLENS_TEST_USAGE = usage })
  try {
    await hold(d)
    const main = d.window.getByRole('main')
    const toggle = main.getByRole('switch', { name: LABEL })
    await expect(main.getByRole('img', { name: 'Allowed' })).toBeVisible()
    await toggle.click()
    // As on Windows, where the helper says a moment later that no permission is needed.
    await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('shell', {
      login_item: false, appearance: 'system', onboarded: false, bench: false, sharing: null,
      helper: { running: true, accessibility: 'not_applicable', titles: 'ok', windows: true },
    }))
    await expect(main.getByRole('button', { name: 'Open Today', exact: true })).toBeVisible()
    await expect(toggle).not.toBeChecked()
    await main.getByRole('button', { name: 'Open Today', exact: true }).click()
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(fixtures.today[0]!.title)
    expect(saved(d)).toBe(false)
    await crash(d)
    await d.window.waitForTimeout(1000)
    expect(await sent(d)).toEqual([])
  } finally {
    await close(d)
  }
})
