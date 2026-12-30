import { expect, test } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { close, launch, screen, sized, takeErrors } from './daylens.ts'

const volunteer = process.env.DAYLENS_E2E_VOLUNTEER === '1'
const title = 'Share labelled blocks'
const options = { onboarded: false, sharing: null }

test('a normal build cannot opt into the study through settings or IPC', async () => {
  test.skip(volunteer || process.env.VITE_DAYLENS_ENTERPRISE === '1')
  const d = await launch(options)
  try {
    await expect(d.window.getByRole('switch', { name: 'Share crash reports and usage' })).toBeVisible()
    await expect(d.window.getByRole('switch', { name: title })).toHaveCount(0)
    const results = await d.window.evaluate(async () => {
      const bridge = (window as unknown as { daylens: { action(a: unknown): Promise<unknown>; query(q: unknown): Promise<unknown> } }).daylens
      const date = '2031-03-04'
      return Promise.all([
        bridge.action({ a: 'study_choice', on: true }),
        bridge.action({ a: 'study_preview', date, start: 1 }),
        bridge.action({ a: 'study_label', block: 'test', label: 'P1' }),
        bridge.query({ q: 'sessions', date, study: true }).then(() => 'allowed', e => e.message),
      ])
    })
    expect(results).toMatchObject([{ ok: false }, { ok: false }, { ok: false }, 'denied'])
    expect(existsSync(path.join(d.world.shell, 'study.json'))).toBe(false)
    console.log('Initial paint (ms)', await d.window.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0]?.startTime))
  } finally {
    await close(d)
  }
})

test('off at first open stays off', async () => {
  test.skip(!volunteer)
  const d = await launch(options)
  try {
    const page = d.window
    const toggle = page.getByRole('switch', { name: title })
    await expect(toggle).not.toBeChecked()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(toggle).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Let Daylens see your windows' })).toBeVisible()
    expect((await page.evaluate(() => (window as unknown as { daylens: { shell(): Promise<{ study?: unknown }> } }).daylens.shell())).study).toEqual({ phase: 'off' })
    expect(existsSync(path.join(d.world.shell, 'study-inbox.json'))).toBe(false)
  } finally {
    await close(d)
  }
})

for (const appearance of ['light', 'dark'] as const) test(`study preview, correction and deletion in ${appearance}`, async ({}, info) => {
  test.skip(!volunteer)
  const d = await launch({ ...options, appearance })
  const page = d.window
  const file = path.join(d.world.shell, 'study-inbox.json')
  const rows = () => JSON.parse(readFileSync(file, 'utf8')).rows
  const picture = (name: string) => page.screenshot({ path: info.outputPath(`${name}-${appearance}.png`), animations: 'disabled' })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const toggle = page.getByRole('switch', { name: title })
  try {
    await sized(d)
    await expect(toggle).not.toBeChecked()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await expect(page.getByText('Share crash reports and usage')).toHaveCount(0)
    console.log('Initial paint (ms)', await page.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0]?.startTime))
    await picture('welcome')
    expect(existsSync(path.join(d.world.shell, 'study.json'))).toBe(false)
    expect(existsSync(file)).toBe(false)
    await d.app.evaluate(() => {
      const now = Date.now
      Date.now = () => now() - 10 * 3600_000
      Object.assign(globalThis, { realNow: now })
    })
    await button('Continue').click()
    await expect(toggle).toHaveCount(0)
    await d.app.evaluate(() => { Date.now = (globalThis as unknown as { realNow: typeof Date.now }).realNow })
    await button('Continue').click()
    await expect(button('Import history')).toHaveCount(0)
    await button('Open Today').click()
    await expect(button('Label time')).toBeVisible()
    await picture('day')
    await button('Label time').click()
    const dialog = page.getByRole('dialog', { name: 'Label time' })
    const block = dialog.getByRole('button', { name: /Zoom/ }).first()
    await block.click()
    await button('P2').click()
    await picture('preview')
    expect(existsSync(file)).toBe(false)
    await button('Save label').click()
    await expect(dialog).toHaveCount(0)
    expect(rows()).toEqual([{ study: expect.any(String), block: expect.any(String), day: 1, category: 'Meeting', seconds: 2700, label: 'P2' }])
    const original = rows()[0]
    await button('Label time').click()
    await block.click()
    await expect(button('P2')).toHaveAttribute('aria-pressed', 'true')
    await button('P1').click()
    await button('Save label').click()
    await expect(dialog).toHaveCount(0)
    expect(rows()).toEqual([{ ...original, label: 'P1' }])
    await screen(page, 'Settings')
    await page.getByRole('tab', { name: 'Recording & privacy', exact: true }).click()
    await expect(button('Import history')).toHaveCount(0)
    await toggle.click()
    await expect(button('Stop and delete')).toBeVisible()
    await picture('withdraw')
    await button('Stop and delete').click()
    await expect(toggle).not.toBeChecked()
    expect(existsSync(file)).toBe(false)
    await screen(page, 'Today')
    await expect(page.getByText('Pricing review with Dana').first()).toBeVisible()
    await expect(button('Label time')).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
