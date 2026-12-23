// Every screen and query in fixtures.json, in one Daylens on the pricing world at the test time. A failed test restarts
// the app for the next one.
import { test as base, expect, type Page } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, openSearch, screen, shows, sized, takeErrors, type Daylens } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

const test = base.extend<{ window: Page }, { daylens: Daylens }>({
  daylens: [
    async ({}, use) => {
      const d = await launch()
      await use(d)
      await close(d)
    },
    { scope: 'worker' },
  ],
  // Each test starts and ends at the fixtures' window size with no console error in the window.
  window: async ({ daylens }, use) => {
    await sized(daylens)
    expect(takeErrors(daylens)).toEqual([])
    await use(daylens.window)
    expect(takeErrors(daylens)).toEqual([])
  },
})

test.afterEach(async ({ window }, info) => {
  const file = info.outputPath('screen.png')
  await window.screenshot({ path: file, animations: 'disabled' })
  await info.attach('screen', { path: file, contentType: 'image/png' })
})

const HOUR_MS = 3_600_000
const main = (window: Page) => window.getByRole('main')

async function step(window: Page, scope: string, back: number): Promise<void> {
  await window.getByRole('button', { name: scope, exact: true }).click()
  for (let i = 0; i < back; i++) await window.getByRole('button', { name: `Previous ${scope.toLowerCase()}` }).click()
}

test('Daylens runs from the build it was given: the packaged test build, or from source', async ({ daylens }) => {
  expect(await daylens.app.evaluate(({ app }) => app.isPackaged)).toBe(process.env.DAYLENS_E2E_APP !== undefined)
})

test('Daylens runs sandboxed', async ({ daylens }) => {
  expect(await daylens.app.evaluate(({ app }) => app.commandLine.hasSwitch('no-sandbox'))).toBe(false)
})

test('an error is caught however much the window logs after it', async ({ daylens, window }) => {
  await window.evaluate(() => {
    console.error('a deliberate error')
    for (let i = 0; i < 250; i++) console.log(`line ${i}`)
  })
  await expect.poll(() => daylens.errors.length).toBe(1)
  expect(takeErrors(daylens)).toEqual([expect.stringMatching(/^console: a deliberate error /)])
})

test('the stand-in helper and the capture service record at the test time', async ({ daylens, window }) => {
  await expect(main(window).locator('[data-current="true"]')).toBeVisible()
  const db = new Database(path.join(daylens.world.data, DB_FILE), { readonly: true, fileMustExist: true })
  try {
    const read = () => db.prepare(`SELECT event_wall_ms, recorded_wall_ms FROM observations WHERE source = 'demo' AND kind = 'focus' ORDER BY id LIMIT 1`).get() as { event_wall_ms: number; recorded_wall_ms: number } | undefined
    await expect.poll(read, { timeout: 30_000 }).toBeTruthy()
    const focus = read()!
    const hour = Math.floor(Date.parse(fixtures.now) / HOUR_MS) * HOUR_MS
    for (const ms of [focus.event_wall_ms, focus.recorded_wall_ms]) expect(Math.floor(ms / HOUR_MS) * HOUR_MS, new Date(ms).toISOString()).toBe(hour)
  } finally {
    db.close()
  }
})

for (const f of fixtures.today)
  test(`Today: ${f.name}`, async ({ window }) => {
    await screen(window, 'Today')
    await step(window, f.scope, f.back)
    await expect(main(window).getByRole('heading', { level: 1 })).toHaveText(f.title)
    await shows(main(window), f.sessions)
    // Today's own total grows while Daylens records, so only a day that is over has one here.
    if (f.total !== undefined) await expect(main(window).locator('.session-total')).toHaveText(f.total)
  })

const row = (window: Page, title: string) => main(window).locator('.session', { hasText: title })

test('Today: a session opens over the dimmed page with what was in it, and Escape puts it back', async ({ window }, info) => {
  await screen(window, 'Today')
  await expect(main(window)).not.toContainText('Where you left off')
  await row(window, fixtures.hour.open).click()
  const card = window.getByRole('dialog', { name: fixtures.hour.open })
  await shows(card, fixtures.hour.session)
  await expect(window.locator('.session-scrim')).toHaveCSS('opacity', '1')
  await window.screenshot({ path: info.outputPath('session.png'), animations: 'disabled' })
  await window.keyboard.press('Escape')
  await expect(card).toHaveCount(0)
  await expect(row(window, fixtures.hour.open)).toBeFocused()

  // The page behind it can't be reached; pressing it closes the session.
  await row(window, 'Hacker News and Stripe’s pricing docs').click()
  const history = window.getByRole('dialog', { name: 'Hacker News and Stripe’s pricing docs' })
  await shows(history, ['7:40 AM – 8:30 AM', 'Usage-based pricing – Stripe Docs'])
  await window.mouse.click(5, 300)
  await expect(history).toHaveCount(0)
})

test('Today: a title or summary too long for its card ends after a whole word, with an ellipsis', async ({ daylens, window }) => {
  await screen(window, 'Today')
  await sized(daylens, { width: 880, height: 640 })
  try {
    const cut = await main(window).locator('.session .clamp').evaluateAll((all) =>
      all.flatMap((el) => {
        // What shows is the first words and the "…" CSS draws; the words cut off stay in the element, hidden.
        if (!el.hasAttribute('data-cut')) return []
        const shown = `${el.firstChild!.textContent}…`
        const whole = el.textContent!
        return [{ shown, whole, fits: el.scrollHeight <= el.clientHeight + 1 }]
      }),
    )
    expect(cut.length).toBeGreaterThan(0)
    for (const { shown, whole, fits } of cut) {
      expect(shown).toMatch(/[^\s,;:.–—-]…$/u)
      expect(whole.startsWith(shown.slice(0, -1))).toBe(true)
      expect(whole[shown.length - 1], `${shown} cuts a word`).toMatch(/[\s,;:.–—-]/u)
      expect(fits, shown).toBe(true)
    }
    // The whole text is on the page once, and clicking it opens what it names.
    await main(window).getByText(cut[0]!.whole, { exact: true }).click({ trial: true })
  } finally {
    await sized(daylens)
  }
})

test('Today: new activity redraws the session going on now, and none of the others', async ({ window }) => {
  await screen(window, 'Today')
  await window.locator('.topbar-today').click()
  await expect(main(window).locator('.session[data-current]')).toBeVisible()
  const drawn = await window.evaluate(async () => {
    const drawn = { current: 0, others: 0 }
    const watch = new MutationObserver((ms) => ms.forEach((m) => {
      const row = (m.target instanceof Element ? m.target : m.target.parentElement)?.closest('.session')
      if (row) drawn[row.hasAttribute('data-current') ? 'current' : 'others']++
    }))
    // A row render refits its words. Icons can finish loading independently.
    for (const text of document.querySelectorAll('.session-day .clamp')) watch.observe(text, { childList: true })
    for (let i = 0; i < 150 && drawn.current === 0; i++) await new Promise((r) => setTimeout(r, 200))
    watch.disconnect()
    return drawn
  })
  expect(drawn.current).toBeGreaterThan(0)
  expect(drawn.others).toBe(0)
})

test('Today: type is the system face, every time is set in even-width digits, and titles keep proportional digits', async ({ window }) => {
  await screen(window, 'Today')
  const type = (where: ReturnType<Page['locator']>) => where.evaluate((e) => [getComputedStyle(e).fontFamily.split(',')[0]!.trim(), getComputedStyle(e).fontVariantNumeric])
  expect(await type(main(window).getByText('7:40 AM – 8:30 AM', { exact: true }))).toEqual(['-apple-system', 'tabular-nums'])
  expect(await type(main(window).locator('h1').first())).toEqual(['-apple-system', 'proportional-nums'])
})

test('Today: a session grows out of its row, and only fades when motion is reduced', async ({ window }) => {
  await screen(window, 'Today')
  const opening = async () => {
    const target = row(window, fixtures.hour.open)
    await target.scrollIntoViewIfNeeded()
    const moved = target.evaluate(async (el: HTMLElement) => {
      const seen = new Promise<string[]>((resolve) => {
        const animate = Element.prototype.animate
        Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
          if (this.classList.contains('session-card')) {
            Element.prototype.animate = animate
            resolve(Object.keys((args[0] as Keyframe[])[0]!))
          }
          return animate.apply(this, args)
        }
      })
      el.click()
      return seen
    })
    const keys = await moved
    await window.keyboard.press('Escape')
    await expect(window.locator('.session-card')).toHaveCount(0)
    return keys
  }
  expect(await opening()).toEqual(expect.arrayContaining(['width', 'height', 'transform']))
  await window.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect(await opening()).toEqual(['opacity'])
  } finally {
    await window.emulateMedia({ reducedMotion: null })
  }
})

test('Week: a session is as tall as it was long, and opens where it is', async ({ window }) => {
  await screen(window, 'Today')
  await step(window, 'Week', 1)
  const block = main(window).locator('.week-session', { hasText: 'Usage meter for billing' }).first()
  await expect(block).toHaveAccessibleName('Usage meter for billing, 10 AM – 11:40 AM · 1h 40m')
  const { height } = (await block.boundingBox())!
  expect(Math.round((height / 62) * 60)).toBeGreaterThan(95)
  expect(Math.round((height / 62) * 60)).toBeLessThanOrEqual(100)
  await block.click()
  await shows(window.getByRole('dialog', { name: 'Usage meter for billing' }), ['1h 40m', 'Larkspur web'])
  await window.keyboard.press('Escape')
  await expect(main(window).getByRole('heading', { level: 1 })).toHaveText('24 February – 2 March')
})

test('Week: pages known only from browser history stand out from the page in Light and Dark', async ({ daylens, window }) => {
  await screen(window, 'Today')
  await window.getByRole('button', { name: 'Week', exact: true }).click()
  const block = main(window).locator('.week-session[data-untimed]').first()
  await expect(block).toBeVisible()
  const was = await daylens.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)
  // Playwright shows every page in light unless told not to; the app's own setting decides.
  await window.emulateMedia({ colorScheme: null })
  try {
    for (const look of ['light', 'dark'] as const) {
      await daylens.app.evaluate(({ nativeTheme }, look) => void (nativeTheme.themeSource = look), look)
      await expect.poll(() => window.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(look === 'dark')
      // How far its stronger stripe is from the page behind it, in RGB, read from the colours it paints.
      const apart = await block.evaluate((el) => {
        const rgb = (css: string) => {
          const [kind, ...n] = css.match(/^color\(srgb|[\d.]+/g)!
          return kind === 'color(srgb' ? n.slice(0, 3).map((x) => Number(x) * 255) : [kind, ...n].slice(0, 3).map(Number)
        }
        const probe = document.createElement('i')
        probe.style.background = 'var(--bg-window)'
        el.append(probe)
        const page = rgb(getComputedStyle(probe).backgroundColor)
        probe.remove()
        const stops = getComputedStyle(el).backgroundImage.match(/(?:rgba?|color)\([^)]*\)/g) ?? []
        return Math.max(0, ...stops.map(rgb).map((c) => Math.hypot(c[0]! - page[0]!, c[1]! - page[1]!, c[2]! - page[2]!)))
      })
      expect(apart, look).toBeGreaterThan(12)
    }
  } finally {
    await daylens.app.evaluate(({ nativeTheme }, was) => void (nativeTheme.themeSource = was), was)
    await window.emulateMedia({ colorScheme: 'light' })
  }
})

test('Today: Ask about this takes the session to Chat', async ({ window }) => {
  // An AI already picked, so there is a box for the question; nothing is sent.
  await window.evaluate(() => localStorage.setItem('daylens.chatPick', JSON.stringify({ harness: 'claude', model: 'opus', effort: null, name: 'Opus' })))
  await window.reload()
  await screen(window, 'Today')
  await row(window, fixtures.hour.open).click()
  await window.getByRole('dialog').getByRole('button', { name: 'Ask about this', exact: true }).click()
  await expect(window.getByPlaceholder('Ask anything')).toHaveValue('What was I doing 1–2 PM today?')
  await window.evaluate(() => localStorage.removeItem('daylens.chatPick'))
  await window.reload()
})

for (const f of fixtures.search)
  test(`Search: ${f.query}`, async ({ daylens, window }, info) => {
    await openSearch(daylens)
    const search = window.getByRole('dialog', { name: 'Search' })
    await search.getByRole('textbox').fill(f.query)
    await shows(search, f.expect)
    const file = info.outputPath('search.png')
    await window.screenshot({ path: file, animations: 'disabled' })
    await info.attach('search', { path: file, contentType: 'image/png' })
    await window.keyboard.press('Escape')
    await expect(search).toBeHidden()
  })

test('Search: the keyboard picks an hour and opens its session in Today', async ({ daylens, window }) => {
  const f = fixtures.searchKeyboard
  await screen(window, 'Settings')
  await openSearch(daylens)
  const search = window.getByRole('dialog', { name: 'Search' })
  await window.keyboard.type(f.query)
  const selected = search.locator('[aria-selected="true"]')
  // Results for an earlier keystroke stay dimmed until the last one's arrive, and only those can be opened.
  await expect(search).toContainText(f.open)
  await expect(search.locator('.search-results')).not.toHaveClass(/stale/)
  for (let i = 0; i < 10 && !(await selected.innerText()).includes(f.open); i++) await window.keyboard.press('ArrowDown')
  await expect(selected).toContainText(f.open)
  await window.keyboard.press('Enter')
  await expect(search).toBeHidden()
  const card = window.getByRole('dialog', { name: fixtures.hour.open })
  await shows(card, f.expect)
  await window.keyboard.press('Escape')
  await expect(card).toHaveCount(0)
})

for (const f of fixtures.apps)
  test(`Apps: ${f.name}`, async ({ window }) => {
    await screen(window, 'Apps')
    await step(window, f.scope, f.back)
    await expect(main(window).getByRole('heading', { level: 1 })).toHaveText(f.title)
    await shows(main(window), f.expect)
    await expect(main(window).locator('.apps-total')).toHaveText(f.total)
  })

test('Apps: a browser is the sites in it, never itself, and Search narrows a site’s pages', async ({ window }) => {
  await screen(window, 'Apps')
  await step(window, 'Day', 0)
  await window.locator('.topbar-today').click()
  await expect(main(window)).not.toContainText('Google Chrome')
  const detail = main(window).locator('.app-detail')
  await main(window).locator('.app-row', { hasText: 'Google Docs' }).click()
  await expect(detail.getByRole('heading', { level: 2 })).toHaveText('Google Docs')
  await expect(detail.locator('.source-title')).toHaveText(['Spring pricing memo', 'Review notes'])
  await detail.getByPlaceholder('Search', { exact: true }).fill('memo')
  await expect(detail.locator('.source-title')).toHaveText(['Spring pricing memo'])
  await detail.getByPlaceholder('Search', { exact: true }).fill('zebra crossing')
  await expect(detail).toContainText('Nothing matches “zebra crossing”.')
  // Sheets shares its address with Docs, so removing one removes both, and says so.
  await main(window).locator('.app-row', { hasText: 'Google Sheets' }).click()
  await detail.getByRole('button', { name: 'Remove Google Sheets and Google Docs from 4 March' }).click()
  await shows(window.getByRole('dialog'), ['Remove Google Sheets and Google Docs from 4 March?', 'Never record docs.google.com again'])
  await window.keyboard.press('Escape')
  await expect(window.getByRole('dialog')).toHaveCount(0)
})

test('Chat with no AI chosen asks which to use', async ({ window }) => {
  await screen(window, 'Chat')
  await shows(main(window), ['Choose an AI', 'Claude Code', 'Codex'])
})

for (const f of fixtures.settings)
  test(`Settings: ${f.tab}`, async ({ window }) => {
    await screen(window, 'Settings')
    await main(window).getByRole('tab', { name: f.tab, exact: true }).click()
    await expect(main(window).getByRole('tab', { name: f.tab, exact: true })).toHaveAttribute('aria-selected', 'true')
    await shows(main(window), f.expect)
  })

test('Settings: sections are a list beside one pane, whose controls share its right edge at one height', async ({ daylens, window }) => {
  // Wide enough for the pane's column to sit in space on both sides; the fixtures' height fits every CI screen.
  await sized(daylens, { width: 1200, height: fixtures.window.height })
  await screen(window, 'Settings')
  await expect(main(window).getByRole('tablist', { name: 'Settings' })).toHaveAttribute('aria-orientation', 'vertical')
  for (const f of fixtures.settings) {
    await main(window).getByRole('tab', { name: f.tab, exact: true }).click()
    await shows(main(window), f.expect)
    await expect(main(window).getByRole('heading', { level: 1 })).toHaveText(f.tab)
    const column = main(window).locator('.settings-stack')
    const [box, pane] = await Promise.all([column.boundingBox(), main(window).locator('.settings-pane').boundingBox()])
    expect(box!.width).toBe(600)
    expect(Math.abs(box!.x - pane!.x - (pane!.x + pane!.width - box!.x - box!.width))).toBeLessThanOrEqual(16)
    if (f.tab === 'General') continue
    await expect(column.locator('.settings-row .btn').first()).toBeVisible()
    const buttons = await column.locator('.settings-row .btn').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { h: r.height, right: Math.round(r.right) } }))
    expect(new Set(buttons.map((b) => b.h))).toEqual(new Set([24]))
    expect(new Set(buttons.map((b) => b.right)).size).toBe(1)
  }
  await sized(daylens)
})

test('Settings: Copy setup confirms by turning its icon into a check, with no toast', async ({ window }) => {
  await screen(window, 'Settings')
  await main(window).getByRole('tab', { name: 'Assistants', exact: true }).click()
  const button = main(window).getByRole('button', { name: 'Copy setup' })
  // The check fades in where the copy icon was, every copy is announced, a second one too, and no toast ever shows.
  await window.evaluate(() => {
    const seen = { fades: 0, said: 0, toasts: 0 }
    Object.assign(globalThis, { copySeen: seen })
    document.addEventListener('transitionrun', (e) => {
      if ((e.target as Element).classList.contains('icon-check') && e.propertyName === 'opacity') seen.fades++
    })
    new MutationObserver((changes) => {
      for (const c of changes) if (c.target instanceof HTMLElement && c.target.matches('[role="status"]') && c.target.textContent === 'Copied') seen.said++
    }).observe(document.querySelector('main')!, { subtree: true, childList: true })
    new MutationObserver((changes) => {
      for (const c of changes) for (const n of c.addedNodes) if (n instanceof Element && (n.matches('.toast') || n.querySelector('.toast'))) seen.toasts++
    }).observe(document.body, { subtree: true, childList: true })
  })
  const seen = () => window.evaluate(() => (globalThis as unknown as { copySeen: { fades: number; said: number; toasts: number } }).copySeen)
  await button.click()
  await expect(main(window).getByRole('status').filter({ hasText: /^Copied$/ })).toHaveCount(1)
  await expect(button.locator('.icon-check')).toHaveAttribute('data-on', 'true')
  expect((await seen()).fades).toBeGreaterThan(0)
  await expect.poll(async () => (await seen()).said).toBe(1)
  await button.click()
  await expect.poll(async () => (await seen()).said).toBe(2)
  await expect(button.locator('.icon-check')).toHaveAttribute('data-on', 'false')
  expect((await seen()).toasts).toBe(0)
})

test('Settings: Daylens never turns on open at login by itself', async ({ daylens, window }) => {
  await screen(window, 'Settings')
  await main(window).getByRole('tab', { name: 'General', exact: true }).click()
  await expect(main(window).getByRole('switch', { name: 'Open at login' })).toHaveAttribute('aria-checked', 'false')
  expect(await daylens.app.evaluate(({ app }) => app.getLoginItemSettings().openAtLogin)).toBe(false)
})

test('Settings: a switch that is off keeps a knob lighter than its track, in Light and in Dark, as macOS draws it', async ({ window }) => {
  await screen(window, 'Settings')
  await main(window).getByRole('tab', { name: 'General', exact: true }).click()
  const off = main(window).getByRole('switch', { name: 'Open at login' })
  await expect(off).toHaveAttribute('aria-checked', 'false')
  const was = await window.evaluate(() => document.documentElement.dataset.theme)
  await window.addStyleTag({ content: '.toggle, .toggle::after { transition: none !important }' })
  const lightness = (rgb: string) => rgb.match(/[\d.]+/g)!.slice(0, 3).reduce((sum, c) => sum + Number(c), 0)
  for (const theme of ['light', 'dark']) {
    await window.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
    const [knob, track] = await off.evaluate((el) => [getComputedStyle(el, '::after').backgroundColor, getComputedStyle(el).backgroundColor])
    expect(lightness(knob) - lightness(track), theme).toBeGreaterThan(100)
  }
  await window.evaluate((t) => (document.documentElement.dataset.theme = t), was)
})

test('Settings: open at login that macOS holds for approval opens Login Items', async ({ daylens, window }) => {
  test.skip(process.platform !== 'darwin', 'Login Items approval is macOS only')
  await screen(window, 'Settings')
  await main(window).getByRole('tab', { name: 'General', exact: true }).click()
  await daylens.app.evaluate(({ app, shell, BrowserWindow }) => {
    const g = globalThis as unknown as { realLogin: typeof app.getLoginItemSettings; realOpen: typeof shell.openExternal; opened: string[] }
    Object.assign(g, { realLogin: app.getLoginItemSettings, realOpen: shell.openExternal, opened: [] })
    app.getLoginItemSettings = () => ({ ...g.realLogin.call(app), status: 'requires-approval', openAtLogin: false })
    shell.openExternal = async (url) => void g.opened.push(url)
    BrowserWindow.getAllWindows()[0]!.emit('focus')
  })
  try {
    await expect(main(window).getByRole('switch', { name: 'Open at login' })).toHaveCount(0)
    await shows(main(window), ['Off in System Settings'])
    await main(window).getByRole('button', { name: 'Open Login Items' }).click()
    await expect.poll(() => daylens.app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(['x-apple.systempreferences:com.apple.LoginItems-Settings.extension'])
  } finally {
    await daylens.app.evaluate(({ app, shell, BrowserWindow }) => {
      const g = globalThis as unknown as { realLogin: typeof app.getLoginItemSettings; realOpen: typeof shell.openExternal }
      app.getLoginItemSettings = g.realLogin
      shell.openExternal = g.realOpen
      BrowserWindow.getAllWindows()[0]!.emit('focus')
    })
  }
  await expect(main(window).getByRole('switch', { name: 'Open at login' })).toBeVisible()
})
