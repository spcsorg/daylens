// Settings › Assistants draws each assistant with its own icon: a command-line one with its maker's mark, never a terminal.
import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { close, launch, screen } from './daylens.ts'

test('Claude Code and Gemini CLI show their makers’ marks in Assistants', async () => {
  const d = await launch({}, (world) => {
    writeFileSync(path.join(world.home, '.claude.json'), '{}\n')
    mkdirSync(path.join(world.home, '.gemini'), { recursive: true })
  })
  try {
    await screen(d.window, 'Settings')
    const main = d.window.getByRole('main')
    await main.getByRole('tab', { name: 'Assistants', exact: true }).click()
    for (const name of ['Claude Code', 'Gemini CLI']) {
      const row = main.locator('.settings-row').filter({ has: d.window.locator('.settings-row-label', { hasText: new RegExp(`^${name}$`) }) })
      const mark = row.locator('img.app-icon')
      await expect(mark, name).toBeVisible()
      expect(await mark.getAttribute('src'), name).not.toMatch(/^daylens-icon:/)
      await expect.poll(() => mark.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth), { message: name }).toBeGreaterThan(0)
    }
    expect(d.errors).toEqual([])
  } finally {
    await close(d)
  }
})
