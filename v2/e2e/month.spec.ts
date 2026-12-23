import { test, expect } from '@playwright/test'
import { Store } from '../capture/store.ts'
import { close, launch, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

const VISITS: [string, string][] = [
  ['Riverside loop – Trailmap', 'https://trailmap.example/routes/riverside-loop'],
  ['Weather – Riverside', 'https://weather.example/riverside'],
]

test('a day known only from browser history shows no time in the month', async ({}, info) => {
  // Sunday 2 March, a day with nothing else recorded.
  const sunday = Date.parse(fixtures.now) - 55.5 * 3_600_000
  const d = await launch({}, (world) => {
    const store = new Store(world.data)
    for (const [i, [title, url]] of VISITS.entries())
      store.insertObservation({
        run: 'history-sunday', seq: i, boot: 'history', platform: 'macos', source: 'browser_history', kind: 'visit', event_wall_ms: sunday + i * 60_000, event_mono_us: 0,
        tz: fixtures.zone, tz_offset_min: -420, app_id: 'com.google.Chrome', app_name: 'Google Chrome', app_path: null, pid: null,
        window: null, title, title_raw: null, title_state: 'ok', state: null, detail: null, url,
      })
    store.close()
  })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    await d.window.getByRole('button', { name: 'Month', exact: true }).click()
    const day = (name: RegExp) => main.locator('.day-folder').filter({ has: d.window.getByRole('button', { name }) })
    await expect(day(/^Sunday, 2 March/)).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('month.png'), animations: 'disabled' })
    await expect(day(/^Sunday, 2 March$/).locator('.df-label')).toHaveText('2')
    await expect(day(/^Monday, 3 March/).locator('.df-label')).toHaveText('38h')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('an app or a site in the month opens in place to its own days and pages, and a day in its chart opens that day', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    await d.window.getByRole('button', { name: 'Month', exact: true }).click()
    await d.window.getByRole('button', { name: 'Previous month' }).click()
    const section = main.locator('.time-by-app')
    const tile = section.locator('.tba-tile').filter({ has: d.window.locator('.app-icon') }).first()
    const list = section.locator('.tba-list').last()
    await expect(tile).toHaveAccessibleName('Cursor, 21h')
    await expect(list.getByRole('button', { name: 'Google Sheets, 7h 20m' })).toBeVisible()
    // A browser is only where the pages were.
    await expect(section).not.toContainText('Google Chrome')
    // Folders have the colours in the key.
    expect(await main.locator('.day-folder').evaluateAll((all) => new Set(all.map((e) => e.getAttribute('data-project'))).size)).toBeGreaterThan(1)
    await expect(main.locator('.work-key [data-project]').first()).toContainText('Documents')
    const height = await section.evaluate((e) => e.clientHeight)
    // A day with nothing recorded is only its date.
    await expect(main.getByRole('button', { name: '3', exact: true })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    // The month's name goes up with its days, never over them.
    await section.evaluate((e) => e.scrollIntoView({ block: 'end' }))
    await expect(main.getByRole('heading', { level: 1 })).not.toBeInViewport()

    await tile.click()
    await expect(tile).toHaveAttribute('aria-pressed', 'true')
    await expect(section.getByRole('heading', { name: 'Cursor' })).toBeVisible()
    await expect(list).toContainText('usage-meter.ts')
    await expect(section.locator('.tba-list')).toHaveCount(1)
    await expect(list.getByRole('button')).toHaveCount(0)
    expect(await section.evaluate((e) => e.clientHeight)).toBe(height)
    await d.window.screenshot({ path: info.outputPath('month-app.png'), animations: 'disabled' })

    const closed = async () => {
      await expect(tile).toHaveAttribute('aria-pressed', 'false')
      await expect(section.getByRole('heading', { name: 'Every day' })).toBeVisible()
    }
    await d.window.keyboard.press('Escape')
    await closed()
    await list.getByRole('button', { name: 'Google Sheets, 7h 20m' }).click()
    await expect(list).toContainText('Q2 budget')
    await section.getByRole('button', { name: 'Close' }).click()
    await closed()
    await tile.click()
    await tile.click()
    await closed()

    await section.getByRole('button', { name: 'Tuesday, 18 February, 6h' }).click()
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('Tuesday, 18 February')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
