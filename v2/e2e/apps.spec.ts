// Apps, where a browser's pages couldn't be timed, and where a site and an app are one.
import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'
import { DB_FILE, Store } from '../capture/store.ts'
import { close, launch, screen, shows, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

// Saturday 1 March, 10 AM.
const SATURDAY = Date.parse(fixtures.now) - 79.5 * 3_600_000
const VISITS: [string, string][] = [
  ['Riverside loop – Trailmap', 'https://trailmap.example/routes/riverside-loop'],
  ['Hill loop – Trailmap', 'https://trailmap.example/routes/hill-loop'],
  ['Weather – Riverside', 'https://weather.example/riverside'],
  // Another site of the same name.
  ['Shoes – Trailmap', 'https://trailmap.test/shoes'],
  ['Maps – Trailmap', 'https://trailmap.test/maps'],
]

test('Apps: time on pages nothing names is Other pages, with the browser’s history under it, a site to a row', async ({}, info) => {
  const d = await launch({}, (world) => {
    // The browser never said which pages these were.
    const db = new Database(path.join(world.data, DB_FILE))
    const day = [SATURDAY - 9 * 3_600_000, SATURDAY + 12 * 3_600_000]
    db.prepare("DELETE FROM observations WHERE kind = 'page' AND event_wall_ms BETWEEN ? AND ?").run(...day)
    db.prepare('UPDATE intervals SET url = NULL, site = NULL, title = NULL WHERE url IS NOT NULL AND start_wall_ms BETWEEN ? AND ?').run(...day)
    db.close()
    const store = new Store(world.data)
    for (const [i, [title, url]] of VISITS.entries())
      store.insertObservation({
        run: 'history-saturday', seq: i, boot: 'history', platform: 'macos', source: 'browser_history', kind: 'visit', event_wall_ms: SATURDAY + i * 60_000, event_mono_us: 0,
        tz: fixtures.zone, tz_offset_min: -420, app_id: 'com.google.Chrome', app_name: 'Google Chrome', app_path: null, pid: null,
        window: null, title, title_raw: null, title_state: 'ok', state: null, detail: null, url,
      })
    store.close()
  })
  try {
    await sized(d)
    await screen(d.window, 'Apps')
    const main = d.window.getByRole('main')
    for (let i = 0; i < 3; i++) await d.window.getByRole('button', { name: 'Previous day' }).click()
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('Saturday, 1 March')
    await main.locator('.app-row', { hasText: 'Other pages' }).click()
    const detail = main.locator('.app-detail')
    await expect(detail.getByRole('heading', { level: 2 })).toHaveText('Other pages')
    await expect(main).not.toContainText('Google Chrome')
    // It has no address or app to remove by.
    await expect(detail.getByRole('button', { name: /^Remove Other pages/ })).toHaveCount(0)
    const site = detail.getByRole('button', { name: /^trailmap\.example 2 pages/ })
    await expect(site).toHaveAttribute('aria-expanded', 'false')
    await site.click()
    await expect(site).toHaveAttribute('aria-expanded', 'true')
    const pages = detail.locator('.source-pages[data-open]')
    await expect(pages).toHaveCount(1)
    await shows(pages, ['Riverside loop', 'Hill loop'])
    await expect(detail.getByRole('button', { name: /^trailmap\.test 2 pages/ })).toHaveAttribute('aria-expanded', 'false')
    // A click scrolls the clipped list for itself; a person can't, so the menu must already show.
    await pages.getByRole('button', { name: 'More' }).last().click()
    await expect(pages.getByRole('button', { name: /^Remove from/ })).toBeInViewport()
    await d.window.keyboard.press('Escape')
    await expect(detail).toContainText('Weather · 10:02 AM')
    await d.window.screenshot({ path: info.outputPath('other-pages.png'), animations: 'disabled' })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('Apps: removing Claude for a day removes its app and its site', async () => {
  const d = await launch({}, (world) => {
    const db = new Database(path.join(world.data, DB_FILE))
    // Half of the day's time on Claude's site was in its app.
    const ids = db.prepare("SELECT rowid FROM intervals WHERE site = 'claude.ai' AND start_wall_ms > ? ORDER BY rowid").pluck().all(Date.parse(fixtures.now) - 17.5 * 3_600_000) as number[]
    expect(ids.length).toBeGreaterThan(1)
    db.prepare("UPDATE intervals SET app_id = 'com.anthropic.claudefordesktop', app_name = 'Claude', url = NULL, site = NULL WHERE rowid = ?").run(ids[0])
    db.close()
  })
  try {
    await sized(d)
    await screen(d.window, 'Apps')
    const main = d.window.getByRole('main')
    const claude = main.locator('.app-row', { hasText: 'Claude' })
    await expect(claude).toHaveCount(1)
    await expect(claude).toContainText('40m')
    await claude.click()
    await main.locator('.app-detail').getByRole('button', { name: 'Remove Claude from 4 March' }).click()
    await d.window.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(claude).toHaveCount(0)
    await expect(main).toContainText('Notion')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
