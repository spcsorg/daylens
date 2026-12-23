import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

test.skip(process.platform === 'win32', 'no Windows test build or stand-in helper launch [G-3] [O-18]')

test('a night an agent worked through is not a session, on the day or in the week', async ({}, info) => {
  const d = await launch({}, (world) => {
    const db = new Database(path.join(world.data, DB_FILE))
    try {
      const midnight = Date.parse(fixtures.now) - 17.5 * 3_600_000
      const insert = db.prepare(`INSERT INTO hours (start_wall_ms, end_wall_ms, tz, status, title, summary, sources, updated_wall_ms)
        VALUES (?, ?, ?, 'written', 'Hour not recorded', 'Nothing was recorded. A Claude Code session ran in that time.', '[{"agent":"claude_code","session":"overnight"}]', ?)`)
      for (let h = 0; h < 7; h++) {
        const start = midnight + h * 3_600_000
        insert.run(start, start + 3_600_000, fixtures.zone, start)
      }
    } finally {
      db.close()
    }
  })
  try {
    await sized(d)
    const first = d.window.locator('.session').first()
    await expect(first).toContainText('Hacker News and Stripe’s pricing docs')
    await d.window.screenshot({ path: info.outputPath('overnight.png'), animations: 'disabled' })
    await expect(d.window.getByRole('main').getByText('Hour not recorded', { exact: true })).toHaveCount(0)
    await d.window.getByRole('button', { name: 'Week', exact: true }).click()
    await expect(d.window.locator('.week-calendar').getByText('Hacker News and Stripe’s pricing docs', { exact: true })).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('week.png'), animations: 'disabled' })
    await expect(d.window.locator('.week-calendar').getByText('Hour not recorded', { exact: true })).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
