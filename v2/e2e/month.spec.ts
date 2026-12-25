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

for (const size of [fixtures.window, { width: 1440, height: 640 }])
  test(`sweeping across Month leaves folders still, pausing fans the cards out and hovering brings one forward, ${size.width} wide`, async ({}, info) => {
    const d = await launch()
    try {
      await sized(d, size)
      const main = d.window.getByRole('main')
      await d.window.getByRole('button', { name: 'Month', exact: true }).click()
      // Saturday 1 March, in the first row, right under "Sat".
      const saturday = main.locator('.month-day').filter({ has: d.window.getByRole('button', { name: /^Saturday, 1 March/ }) })
      await expect(saturday).toBeVisible()
      // Time stands still unless run, so the sweep takes no time at all however slow the machine.
      await d.window.clock.install()
      await d.window.clock.pauseAt(await d.window.evaluate(() => Date.now() + 1000))
      const grid = (await main.locator('.month').boundingBox())!
      const lifted = await d.window.evaluateHandle(() => {
        const seen = new Set<Element>()
        new MutationObserver((ms) => ms.forEach((m) => (m.target as Element).hasAttribute('data-lifted') && seen.add(m.target as Element))).observe(document.querySelector('.month')!, { subtree: true, attributeFilter: ['data-lifted'] })
        return seen
      })
      await d.window.mouse.move(grid.x, grid.y)
      await d.window.mouse.move(grid.x + grid.width, grid.y + grid.height, { steps: 40 })
      await d.window.mouse.move(grid.x, grid.y + grid.height / 2, { steps: 40 })
      expect(await lifted.evaluate((seen) => seen.size)).toBe(0)

      const folder = saturday.locator('.day-folder')
      const cell = (await saturday.boundingBox())!
      await d.window.mouse.move(cell.x + cell.width / 2, cell.y + cell.height * 0.7)
      await d.window.clock.runFor(100)
      await expect(folder).not.toHaveAttribute('data-lifted')
      await d.window.clock.runFor(40)
      await expect(folder).toHaveAttribute('data-lifted')
      await d.window.clock.runFor(1500)
      await expect(folder).toHaveAttribute('data-open')
      await d.window.screenshot({ path: info.outputPath('month-open-first-row.png'), animations: 'disabled' })

      const head = (await main.locator('.month-head').boundingBox())!
      for (const card of await folder.locator('.df-card').all())
        expect((await card.boundingBox())!.y).toBeGreaterThanOrEqual(head.y + head.height)

      // Monday has three pieces of work, even in a narrow window.
      await d.window.mouse.move(cell.x + cell.width / 2, head.y - 20)
      await d.window.clock.runFor(1500)
      const monday = main.locator('.month-day').filter({ has: d.window.getByRole('button', { name: /^Monday, 3 March/ }) })
      const mon = (await monday.boundingBox())!
      await d.window.mouse.move(mon.x + mon.width / 2, mon.y + mon.height * 0.8)
      await d.window.clock.runFor(1500)
      await expect(monday.locator('.day-folder')).toHaveAttribute('data-open')
      const cards = monday.locator('.df-card')
      await expect(monday.locator('.df-card[tabindex="0"]')).toHaveCount(3)
      await expect(monday).toHaveCSS('z-index', '2')
      await d.window.clock.runFor(650)
      const poses = await cards.evaluateAll((els) => els.map((el) => {
        const m = new DOMMatrix(getComputedStyle(el).transform)
        const unit = el.parentElement!.getBoundingClientRect().width / 367
        return [Math.round(m.e / unit), Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI)]
      }))
      expect(poses).toEqual([[-71, -11], [0, 0], [71, 11]])
      await d.window.screenshot({ path: info.outputPath('month-open.png'), animations: 'disabled' })

      // Enter the exposed edge outside the cell. The back card should now win the overlap with both other cards.
      const back = cards.first()
      const before = (await back.boundingBox())!
      // Its lower edge must still be under the pointer after it lifts, or the card keeps dropping and rising.
      const edge = { x: mon.x - mon.width * 0.015, y: mon.y + mon.width * 0.4 }
      await d.window.mouse.move(edge.x, edge.y)
      await d.window.clock.runFor(700)
      await expect(back).toHaveCSS('z-index', '10')
      const raised = (await back.boundingBox())!
      expect(raised.y).toBeLessThan(before.y)
      expect(raised.x).toBeGreaterThanOrEqual((await main.locator('.month-page').boundingBox())!.x)
      expect(await back.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), edge)).toBe(true)
      expect(await back.evaluate((el, { x, y, width }) => el.contains(document.elementFromPoint(x + width / 2, y)), mon)).toBe(true)
      const label = (await monday.locator('.df-n').boundingBox())!
      expect(label.y + label.height).toBeLessThanOrEqual(mon.y + mon.height)

      await d.window.mouse.move(mon.x, head.y - 20)
      await d.window.clock.runFor(600)
      await expect(monday.locator('.day-folder')).not.toHaveAttribute('data-open')
      await expect(cards.first()).toHaveCSS('z-index', '0')
      await expect(monday).toHaveCSS('transition-delay', '0.62s')
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })
