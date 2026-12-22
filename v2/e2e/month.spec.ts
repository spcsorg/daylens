import { test, expect } from '@playwright/test'
import { Store } from '../capture/store.ts'
import { close, launch, screen, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

const VISITS: [string, string][] = [
  ['Riverside loop – Trailmap', 'https://trailmap.example/routes/riverside-loop'],
  ['Weather – Riverside', 'https://weather.example/riverside'],
]

test('a day known only from browser history shows no time in the month, and an app’s share names no whole', async ({}, info) => {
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
    await main.getByRole('button', { name: 'Month', exact: true }).click()
    const day = (name: RegExp) => main.locator('.day-folder').filter({ has: d.window.getByRole('button', { name }) })
    await expect(day(/^Sunday, 2 March/)).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('month.png'), animations: 'disabled' })
    await expect(day(/^Sunday, 2 March$/).locator('.df-label')).toHaveText('2')
    await expect(day(/^Monday, 3 March/).locator('.df-label')).toHaveText('38h')

    await screen(d.window, 'Apps')
    const share = main.locator('.app-row-detail').first()
    await expect(share).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('apps.png'), animations: 'disabled' })
    await expect(share).toHaveText(/^\d+%$/)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
