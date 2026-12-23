// Daylens Enterprise's desktop (Figma 06, 08, 09 and 09b): the rail, the profile menu, Today and Settings. Only an
// Enterprise build has them, so a personal build skips this file.
import { expect, test, type Locator } from '@playwright/test'
import { close, launch, openSearch, sized, takeErrors, type Daylens } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1', 'needs an Enterprise build: VITE_DAYLENS_ENTERPRISE=1 npm run app:build')

interface Bridge {
  daylens: { query(q: { q: 'recording' }): Promise<{ pause: { until_ms: number | null } | null }> }
}

let d: Daylens
const benchmark = process.platform === 'win32' && !process.env.DAYLENS_E2E_APP
let coldTodayMs = 0

const workingSetKiB = () => d.app.evaluate(({ app }) => app.getAppMetrics().reduce((sum, p) => sum + p.memory.workingSetSize, 0))

// Measure in the renderer so the Playwright round trip isn't counted as part of the click.
async function clickToPaint(button: Locator, content: string, control: string) {
  if (!benchmark) return button.click()
  await button.evaluate((element, { content, control }) => {
    performance.clearMeasures('enterprise-click')
    element.addEventListener('click', (event) => {
      if (!event.isTrusted) return
      const check = () => {
        const item = document.querySelector(content)
        if (!item?.textContent?.trim() || !item.checkVisibility() || !document.querySelector(control)?.checkVisibility()) {
          requestAnimationFrame(check)
          return
        }
        requestAnimationFrame(() => performance.measure('enterprise-click', { start: event.timeStamp }))
      }
      requestAnimationFrame(check)
    }, { once: true, capture: true })
  }, { content, control })
  await button.click()
  const measure = await d.window.waitForFunction(() => performance.getEntriesByName('enterprise-click')[0]?.duration ?? 0)
  return Math.round(await measure.jsonValue())
}

test.beforeAll(async () => {
  let start = 0
  d = await launch({}, () => { start = performance.now() }) // After seeding, immediately before Electron launch.
  if (benchmark) {
    await d.window.waitForFunction(() => document.querySelector('.ent-block:enabled .ent-block-title:not(:empty)')?.checkVisibility())
    await d.window.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    coldTodayMs = Math.round(performance.now() - start)
  }
})

test.afterAll(async () => {
  await close(d)
})

// Each test starts just wide enough for the full rail and ends with no console error in the window.
test.beforeEach(async () => {
  await sized(d, { width: 1000, height: 640 })
  expect(takeErrors(d)).toEqual([])
})

test.afterEach(async () => {
  expect(takeErrors(d)).toEqual([])
})

const rail = () => d.window.getByRole('navigation')
const main = () => d.window.getByRole('main')
const titlebar = () => d.window.getByRole('banner')
const settings = () => d.window.getByRole('dialog', { name: 'Settings' })
const pause = () => d.window.evaluate(async () => (await (window as unknown as Bridge).daylens.query({ q: 'recording' })).pause)

test('the rail: Today and Week, a profile row with no made-up name, and a collapse button', async () => {
  await expect(rail().getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(rail().getByRole('button', { name: 'Week', exact: true })).toBeVisible()
  await expect(rail().getByRole('button', { name: /^(Apps|Ask|Settings)$/ })).toHaveCount(0)
  await expect(rail().getByRole('button', { name: 'Profile and settings' })).toHaveText(/Not signed in/)
  await expect(rail().getByRole('button', { name: 'Resume' })).toHaveCount(0)

  const week = rail().getByRole('button', { name: 'Week', exact: true })
  await week.hover()
  const ink = await rail().getByRole('button', { name: 'Today', exact: true }).evaluate((el) => getComputedStyle(el).color)
  await expect(week).toHaveCSS('color', ink)

  const width = () => rail().evaluate((el) => el.getBoundingClientRect().width)
  expect(await width()).toBe(232)
  // An icon's name is never a class another style owns, so each one draws at its own size.
  const icons = await d.window.locator('.ent-icon').evaluateAll((els) => els.map((el) => [el.className, el.getBoundingClientRect().width, el.getBoundingClientRect().height]))
  expect(icons.length).toBeGreaterThan(3)
  for (const [name, w, h] of icons) expect([name, w, h]).toEqual([name, expect.any(Number), w])
  for (const [name, w] of icons) expect([name, w]).toEqual([name, name.endsWith('small') ? 14 : 16])
  await titlebar().getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect.poll(width).toBe(56)
  await titlebar().getByRole('button', { name: 'Expand sidebar' }).click()
  await expect.poll(width).toBe(232)
})

test('a narrow window shows the rail as icons, opens it on request and keeps the chosen width', async () => {
  const width = () => rail().evaluate((el) => Math.round(el.getBoundingClientRect().width))
  await sized(d, { width: 900, height: 640 })
  await expect.poll(width).toBe(56)
  await titlebar().getByRole('button', { name: 'Expand sidebar' }).click()
  await expect.poll(width).toBe(232)
  await titlebar().getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect.poll(width).toBe(56)
  await sized(d, { width: 1000, height: 640 })
  await expect.poll(width).toBe(232)
  expect(await d.window.evaluate(() => localStorage.getItem('daylens.railCollapsed'))).not.toBe('1')
})

test('Today: the day as a timeline up to now, the day switcher, Week, and Ask Daylens', async () => {
  const day = fixtures.today[0]!
  await expect(main().getByRole('heading', { level: 1 })).toHaveText(day.title)
  const timeline = main().getByRole('region', { name: 'Timeline' })
  await expect(timeline.getByRole('img', { name: 'Now' })).toBeVisible()
  await expect(timeline).toContainText('Answered the Thursday review notes')
  // An app's initial stands in for its icon, so like the icon it stays out of the hour's accessible name.
  await expect(timeline.locator('.app-icon.blank').first()).toBeVisible()
  await expect(timeline.locator('.app-icon.blank:not([aria-hidden="true"])')).toHaveCount(0)

  await titlebar().getByRole('button', { name: 'Previous day' }).click()
  await expect(main().getByRole('heading', { level: 1 })).not.toHaveText(day.title)
  await titlebar().getByRole('button', { name: 'Today', exact: true }).click()
  await expect(main().getByRole('heading', { level: 1 })).toHaveText(day.title)

  const week = fixtures.today.find((f) => f.scope === 'Week')!
  if (benchmark) await d.window.waitForTimeout(3000)
  const idleKiB = benchmark ? await workingSetKiB() : 0
  const weekMs = await clickToPaint(rail().getByRole('button', { name: 'Week', exact: true }), '.week-block:enabled', '.week-head:enabled')
  await expect(rail().getByRole('button', { name: 'Week', exact: true })).toHaveAttribute('aria-current', 'page')
  for (let i = 0; i < week.back; i++) await titlebar().getByRole('button', { name: 'Previous week' }).click()
  await expect(main().getByRole('heading', { level: 1 })).toHaveText(week.title)
  await expect(main()).toContainText(week.expect[0]!)

  const todayMs = await clickToPaint(rail().getByRole('button', { name: 'Today', exact: true }), '.ent-sub', '.ent-block:enabled')
  const askMs = await clickToPaint(titlebar().getByRole('button', { name: 'Ask Daylens', exact: true }), '.ask-suggestion:enabled', '.ask-field:enabled')
  const panel = d.window.getByRole('complementary', { name: 'Ask Daylens' })
  await expect(panel.getByRole('textbox', { name: 'Ask Daylens' })).toBeVisible()
  if (benchmark) console.log('DAYLENS_ENTERPRISE_PERF ' + JSON.stringify({ coldTodayMs, weekMs, todayMs, askMs, idleKiB, activeKiB: await workingSetKiB() }))
  await expect(rail().getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
  await panel.getByRole('button', { name: 'Close Ask Daylens' }).click()
  await expect(panel).toHaveCount(0)
  await expect(main().getByRole('heading', { level: 1 })).toHaveText(day.title)
})

test('the rail and Ask drag to a new width, give a little past their limits, settle inside them and keep it', async () => {
  const drag = async (name: string, by: number) => {
    const edge = d.window.getByRole('separator', { name })
    const box = (await edge.boundingBox())!
    await d.window.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await d.window.mouse.down()
    await d.window.mouse.move(box.x + box.width / 2 + by, box.y + box.height / 2, { steps: 8 })
    return edge
  }
  const railWidth = () => rail().evaluate((el) => Math.round(el.getBoundingClientRect().width))

  await drag('Resize sidebar', 48)
  await d.window.mouse.up()
  await expect.poll(railWidth).toBe(280)
  expect(await d.window.evaluate(() => localStorage.getItem('daylens.railWidth'))).toBe('280')

  // Past 320 the rail gives a fifth of the overshoot while held, then settles back to 320.
  await drag('Resize sidebar', 140)
  expect(await railWidth()).toBeGreaterThan(320)
  expect(await railWidth()).toBeLessThanOrEqual(344)
  await d.window.mouse.up()
  await expect.poll(railWidth).toBe(320)

  await d.window.getByRole('separator', { name: 'Resize sidebar' }).dblclick()
  await expect.poll(railWidth).toBe(232)

  const panel = d.window.getByRole('complementary', { name: 'Ask Daylens' })
  await openSearch(d)
  await d.window.keyboard.press(process.platform === 'darwin' ? 'Meta+J' : 'Control+J')
  await expect(d.window.getByRole('dialog', { name: 'Search' })).toHaveCount(0)
  await expect(panel).toBeVisible()
  await expect(titlebar().getByRole('button', { name: 'Ask Daylens', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await drag('Resize Ask Daylens', -60)
  await d.window.mouse.up()
  await expect.poll(() => panel.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(420)
  await d.window.keyboard.press(process.platform === 'darwin' ? 'Meta+J' : 'Control+J')
  await expect(panel).toHaveCount(0)

  // Docked, releasing a resize keeps the dock's width instead of replaying its opening animation from zero.
  await sized(d, { width: 1280, height: 800 })
  await d.window.keyboard.press(process.platform === 'darwin' ? 'Meta+J' : 'Control+J')
  const dock = d.window.locator('.ask-dock')
  const growing = () => dock.evaluate((el) => el.getAnimations().filter((a) => a instanceof CSSAnimation && a.animationName === 'ask-grow').length)
  await expect.poll(growing).toBe(0)
  await drag('Resize Ask Daylens', -20)
  await d.window.mouse.up()
  expect(await growing()).toBe(0)
  await d.window.keyboard.press(process.platform === 'darwin' ? 'Meta+J' : 'Control+J')
  await expect(panel).toHaveCount(0)
  await d.window.evaluate(() => localStorage.removeItem('daylens.askWidth'))
})

test('the profile menu opens Profile and Settings; Escape and Ctrl+, behave', async () => {
  const row = rail().getByRole('button', { name: 'Profile and settings' })
  const menu = d.window.getByRole('menu', { name: 'Profile' })
  await row.click()
  await expect(menu.getByRole('menuitem')).toHaveText(['Pause recording', 'Profile', 'Personalization', /^Settings/, 'Help'])
  await d.window.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(row).toBeFocused()

  await row.click()
  await menu.getByRole('menuitem', { name: /^Settings/ }).click()
  await expect(settings().getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true')
  await expect(settings().getByRole('tabpanel', { name: 'General' })).toContainText('Appearance')
  await d.window.keyboard.press('Shift+Tab')
  await expect(settings().getByRole('button', { name: 'Close settings' })).toBeFocused()
  await d.window.keyboard.press('Tab')
  await expect(settings().getByRole('tab', { name: 'General' })).toBeFocused()
  await settings().getByRole('button', { name: 'Close settings' }).click()
  await expect(settings()).toHaveCount(0)

  await row.click()
  await menu.getByRole('menuitem', { name: 'Personalization' }).click()
  await settings().getByRole('button', { name: 'Dark' }).click()
  await expect(settings().getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-expanded', 'false')
  await settings().getByRole('button', { name: 'Dark' }).click()
  await settings().getByRole('button', { name: 'System' }).click()
  await d.window.keyboard.press('Escape')

  await row.click()
  await menu.getByRole('menuitem', { name: 'Help' }).click()
  const help = d.window.getByRole('dialog', { name: 'Daylens help' })
  await expect(help).toContainText('Ask Daylens')
  await help.getByRole('button', { name: 'Close' }).click()

  await row.click()
  await menu.getByRole('menuitem', { name: 'Profile' }).click()
  await expect(settings().getByRole('tab', { name: 'Account' })).toHaveAttribute('aria-selected', 'true')
  await expect(settings()).toContainText('Not signed in on this computer.')
  await d.window.keyboard.press('Escape')
  await expect(settings()).toHaveCount(0)

  await d.window.keyboard.press('Control+Comma')
  await expect(settings().getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true')
  await settings().getByRole('button', { name: 'Close settings' }).click()
  await expect(settings()).toHaveCount(0)
})

test('Settings moves focus with the vertical tabs and clicking an open select closes it', async () => {
  await d.window.keyboard.press('Control+Comma')
  await expect(settings().getByRole('tab', { name: 'General' })).toBeFocused()
  for (const [key, name] of [['ArrowUp', 'Account'], ['ArrowDown', 'General'], ['End', 'Account'], ['Home', 'General'], ['ArrowDown', 'Recording']] as const) {
    await d.window.keyboard.press(key)
    const tab = settings().getByRole('tab', { name })
    await expect(tab).toBeFocused()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(settings().locator('[role="tab"][tabindex="0"]')).toHaveText(name)
    await expect(settings().getByRole('tabpanel', { name })).toHaveAttribute('id', (await tab.getAttribute('aria-controls'))!)
  }
  const choose = settings().getByRole('button', { name: 'Not paused' })
  await choose.click()
  await expect(choose).toHaveAttribute('aria-expanded', 'true')
  await choose.click()
  await expect(choose).toHaveAttribute('aria-expanded', 'false')
  await d.window.keyboard.press('Escape')
})

for (const name of ['Settings', 'Search']) {
  test(`Opening ${name} closes the profile menu and Open Today dismisses ${name}`, async () => {
    const row = rail().getByRole('button', { name: 'Profile and settings' })
    const menu = rail().getByRole('menu', { name: 'Profile' })
    await row.click()
    await expect(menu).toBeVisible()
    if (name === 'Settings') await d.window.keyboard.press('Control+Comma')
    else await openSearch(d)
    const dialog = d.window.getByRole('dialog', { name })
    await expect(dialog).toBeVisible()
    await expect(menu).toHaveCount(0)
    await expect(row).toHaveAttribute('aria-expanded', 'false')
    await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('navigate', 'today'))
    await expect(dialog).toHaveCount(0)
    await expect(rail().getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
  })
}

test('Escape in Never record cancels adding an exclusion and leaves Recording open', async () => {
  await d.window.keyboard.press('Control+Comma')
  await settings().getByRole('tab', { name: 'Recording' }).click()
  await settings().locator('.ent-row', { hasText: 'Never record' }).getByRole('button').click()
  const add = settings().getByRole('button', { name: 'Add an app or site' })
  await add.click()
  const field = settings().getByPlaceholder('An app or a site')
  await field.fill('example.test')
  await field.press('Escape')
  await expect(field).toHaveCount(0)
  await expect(add).toBeVisible()
  await d.window.keyboard.press('Escape')
  await expect(settings()).toHaveCount(0)
})

test('Account shows the AI choice and what goes to AI, and Search replaces Settings', async () => {
  await rail().getByRole('button', { name: 'Profile and settings' }).click()
  await d.window.getByRole('menu', { name: 'Profile' }).getByRole('menuitem', { name: 'Profile' }).click()
  await expect(settings().getByRole('tab')).toHaveText(['General', 'Recording', 'Account'])
  const account = settings().getByRole('tabpanel', { name: 'Account' })
  await expect(account.getByRole('radiogroup', { name: 'AI for summaries and Ask' }).getByRole('radio')).toHaveCount(4)
  await expect(account).toContainText('What goes to AI')

  await openSearch(d)
  await expect(settings()).toHaveCount(0)
  const field = d.window.getByRole('dialog', { name: 'Search' }).getByRole('textbox', { name: 'Search everything you saw' })
  await expect(field).toBeFocused()
  await d.window.keyboard.press('Escape')
  await expect(d.window.getByRole('dialog', { name: 'Search' })).toHaveCount(0)
})

test('General remembers the first day of the week and the local retention period', async () => {
  await rail().getByRole('button', { name: 'Week', exact: true }).click()
  await d.window.keyboard.press('Control+Comma')
  const general = settings().getByRole('tabpanel', { name: 'General' })
  await expect(general.getByText('English')).toBeVisible()
  await general.getByRole('button', { name: 'Monday' }).click()
  await general.getByRole('button', { name: 'Sunday' }).click()
  await expect(main().getByRole('heading', { level: 1 })).toHaveText('2–8 March')
  const keep = general.locator('.ent-row', { hasText: 'Keep days on this computer' })
  await expect(keep).toContainText('Shorter deletes older days.')
  await keep.getByRole('button', { name: 'Forever' }).click()
  await keep.getByRole('button', { name: '90 days' }).click()
  await expect(keep.getByRole('button')).toHaveText('90 days')
  await settings().getByRole('tab', { name: 'Recording' }).click()
  await expect(settings()).not.toContainText('Keep days on this computer')
  await d.window.keyboard.press('Escape')

  await d.window.keyboard.press('Control+Comma')
  await keep.getByRole('button', { name: '90 days' }).click()
  await keep.getByRole('button', { name: 'Forever' }).click()
  await general.getByRole('button', { name: 'Sunday' }).click()
  await general.getByRole('button', { name: 'Monday' }).click()
  await expect(main().getByRole('heading', { level: 1 })).toHaveText('3–9 March')
  await d.window.keyboard.press('Escape')
  await rail().getByRole('button', { name: 'Today', exact: true }).click()
})

test('Settings › Recording: pausing shows Paused in the rail only while paused, and Resume ends it', async ({}, info) => {
  const shot = (name: string) => d.window.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', scale: 'css' })
  const pauseToasts = d.window.locator('.toast', { hasText: /Paused|Recording again/ })
  await expect(main().locator('.ent-block-title').first()).toBeVisible()
  await shot('before-pause')
  await d.window.keyboard.press('Control+Comma')
  await settings().getByRole('tab', { name: 'Recording' }).click()
  await expect(rail().getByRole('button', { name: 'Resume' })).toHaveCount(0)

  await settings().getByRole('button', { name: 'Not paused' }).click()
  await settings().getByRole('button', { name: 'For an hour' }).click()
  await expect.poll(pause).toEqual(expect.objectContaining({ until_ms: expect.any(Number) }))
  await expect(settings()).toContainText('Paused until ')
  await expect(rail().getByRole('button', { name: 'Resume' })).toBeVisible()

  await settings().getByRole('button', { name: 'Resume' }).click()
  await expect.poll(pause).toBeNull()
  await expect(rail().getByRole('button', { name: 'Resume' })).toHaveCount(0)
  await expect(settings().getByRole('button', { name: 'Not paused' })).toBeVisible()
  expect(await pauseToasts.count()).toBe(0)

  await settings().locator('.ent-row', { hasText: 'Never record' }).getByRole('button').click()
  await expect(settings()).toContainText('Password managers')
  await settings().getByRole('button', { name: 'Not paused' }).click()
  await settings().getByRole('button', { name: 'Until you resume' }).click()
  await expect.poll(pause).toEqual(expect.objectContaining({ until_ms: null }))
  await expect(settings()).toContainText('Paused until you resume.')
  await settings().getByRole('button', { name: 'Close settings' }).click()
  await expect(settings()).toHaveCount(0)
  const resume = rail().getByRole('button', { name: 'Resume' })
  await expect(resume).toBeVisible()
  await shot('paused')
  await titlebar().getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect.poll(() => rail().evaluate((el) => el.clientWidth)).toBe(56)
  await expect(resume).toBeVisible()
  await expect(resume).toBeInViewport({ ratio: 1 })
  await resume.click()
  await expect.poll(pause).toBeNull()
  await expect(resume).toHaveCount(0)
  // An auto-retrying assertion would pass when the stale success toast expires.
  expect(await pauseToasts.count()).toBe(0)
  await titlebar().getByRole('button', { name: 'Expand sidebar' }).click()
  await expect.poll(() => rail().evaluate((el) => el.clientWidth)).toBe(232)
  await shot('resumed')
})

// Figma Kit "Hour card", 06g and 06j: the card opens beside its block, never over it, and nothing else on the page moves.
test('an hour opens in a card beside its block on Today and the week, and Esc, a click outside, Close and the block close it', async () => {
  await rail().getByRole('button', { name: 'Today', exact: true }).click()
  const hour = main().locator('button.hour', { hasText: fixtures.hour.open })
  const card = d.window.getByRole('dialog', { name: fixtures.hour.open })
  // The hour in progress grows with the clock, so it is left out.
  const page = () => main().locator('.ent-block:not([data-current="true"]), .ent-hour, .ent-header').evaluateAll((els) => els.map((el) => JSON.stringify(el.getBoundingClientRect())))
  const apart = async (block: Locator) => {
    const [a, b] = [(await block.boundingBox())!, (await card.boundingBox())!]
    return a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
  }
  await hour.scrollIntoViewIfNeeded()
  const before = await page()
  await hour.click()
  await expect(hour).toHaveAttribute('aria-expanded', 'true')
  await expect(card.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
  for (const text of fixtures.hour.expect) await expect(card).toContainText(text)
  expect(await page()).toEqual(before)
  expect(await apart(hour)).toBe(true)

  // Edit and Cancel swap what the card shows; neither closes it.
  await card.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(card.getByLabel('What were you doing?')).toBeVisible()
  await card.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()

  await d.window.keyboard.press('Escape')
  await expect(card).toHaveCount(0)
  await expect(hour).toHaveAttribute('aria-expanded', 'false')
  await expect(hour).toBeFocused()

  await hour.click()
  await expect(card).toBeVisible()
  await main().locator('.ent-header').click()
  await expect(card).toHaveCount(0)

  await hour.click()
  await card.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(card).toHaveCount(0)

  await hour.click()
  await expect(card).toBeVisible()
  await hour.click()
  await expect(card).toHaveCount(0)
  expect(await page()).toEqual(before)

  await rail().getByRole('button', { name: 'Week', exact: true }).click()
  const block = main().getByTitle(fixtures.hour.open, { exact: true })
  await block.click()
  await expect(block).toHaveAttribute('aria-expanded', 'true')
  for (const text of fixtures.hour.expect) await expect(card).toContainText(text)
  expect(await apart(block)).toBe(true)
  await d.window.keyboard.press('Escape')
  await expect(card).toHaveCount(0)
  await expect(titlebar().getByRole('group', { name: 'Week' })).toBeVisible()
})

test('Today keeps adjacent hours accessible and advances Now past a stopped recording', async () => {
  await rail().getByRole('button', { name: 'Week', exact: true }).click()
  await expect(titlebar().getByRole('group', { name: 'Week' })).toBeVisible()
  // A quiet reader: the clock advances without another activity update.
  await d.app.evaluate(({ BrowserWindow, MessageChannelMain }, now) => {
    const hour = 3_600_000
    const start = Math.floor(now / hour) * hour
    const facts = { apps: [{ id: 'browser', name: 'Browser', ms: 0 }], titles: ['Budget notes'] }
    const hours = [-3, -2, -1, 0].map((i) => ({
      start_ms: start + i * hour, end_ms: start + (i + 1) * hour, current: i === 0,
      title: i === -1 ? null : i === 0 ? 'Project review' : 'Budget notes',
      summary: i === -2 ? 'Updated the estimate' : null, edited: i === -2, from_history: i === -1,
      facts, gap: null, recorded_until_ms: i === 0 ? start + 18 * 60_000 : null,
    }))
    const { port1, port2 } = new MessageChannelMain()
    port1.on('message', ({ data: { id, query } }) => {
      if (query.q === 'day') port1.postMessage({ id, ok: true, result: { date: query.date, today: query.date, hours, total_ms: 0, first_day: query.date } })
    })
    port1.start()
    BrowserWindow.getAllWindows()[0]!.webContents.postMessage('reader-port', null, [port2])
  }, Date.parse(fixtures.now))
  try {
    const clock = await d.window.evaluateHandle((time) => {
      const schedule = (window as Window).setInterval.bind(window)
      let tick: (() => void) | undefined
      Date.now = () => time
      Object.assign(window, {
        setInterval(callback: TimerHandler, delay?: number, ...args: unknown[]) {
          if (delay !== 60_000 || typeof callback !== 'function') return schedule(callback, delay, ...args)
          tick = () => callback(...args)
          return -1
        },
      })
      return {
        ready: () => !!tick,
        advance: () => {
          time += 60_000
          tick!()
        },
      }
    }, Date.parse(fixtures.now))
    await rail().getByRole('button', { name: 'Today', exact: true }).click()
    const current = main().locator('button.hour', { hasText: 'Project review' })
    await expect(current).toBeVisible()
    const hourHeight = await main().locator('.ent-hour').first().evaluate((el) => el.clientHeight)
    const now = main().getByRole('img', { name: 'Now' })
    const position = () => now.evaluate((el) => parseFloat((el as HTMLElement).style.top))
    await expect.poll(() => clock.evaluate((c) => c.ready())).toBe(true)
    const before = await position()
    await clock.evaluate((c) => c.advance())
    await expect.poll(async () => (await position()) - before).toBeCloseTo(hourHeight / 60, 1)
    expect((await current.boundingBox())!.height).toBeCloseTo(hourHeight * 18 / 60, 1)
    const repeated = main().locator('button.hour', { has: d.window.locator('.ent-block-title', { hasText: /^Budget notes$/ }) })
    await expect(repeated).toHaveCount(3)
    await expect(repeated.nth(1)).toContainText('Edited')
    await expect(repeated.nth(1)).toContainText('Updated the estimate')
    await expect(repeated.nth(2)).toContainText('from browser history')
    await repeated.nth(1).click()
    await expect(repeated.nth(1)).toHaveAttribute('aria-expanded', 'true')
  } finally {
    // A fresh renderer restores both the normal reader port and the app's own clock.
    await d.window.reload()
  }
})
