// A firm's Daylens, signed in: the same places as personal Daylens, with the person's own button in place of Settings.
import { expect, test, type Locator } from '@playwright/test'
import { close, launch, screen, sized, takeErrors, type Daylens } from './daylens.ts'
import { attach, fakeServices, member, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

let d: Daylens
let service: Awaited<ReturnType<typeof fakeServices>>

test.beforeAll(async () => {
  d = await launch({}, returning({ sawFirm: true }))
  service = await fakeServices(d, false, { ...member, role: 'admin' })
  // A firm with Chat on, and none of its own pages here.
  await service.evaluate((s) => void (s.firm = { firm: { pages: [], waiting: 0, chat: true, me: null, timeZone: null }, answers: {} }))
  await signIn(d)
  await expect(nav()).toBeVisible()
})

test.afterAll(() => close(d))

test.beforeEach(() => sized(d, { width: 1280, height: 680 }))

test.afterEach(async () => {
  expect(takeErrors(d)).toEqual([])
  expect(await service.evaluate((s) => s.opened), 'nothing opens a browser').toEqual([])
})

const nav = () => d.window.getByRole('navigation')
const account = () => nav().getByRole('button', { name: `${member.name}, account`, exact: true })
const menu = () => d.window.getByRole('menu', { name: 'Account' })

test('the sidebar has the personal places and the person’s name, with no recording light', async () => {
  await expect(nav().getByRole('button')).toHaveText(['Today', 'Apps', /^Chat/, new RegExp(`${member.name}$`)])
  await expect(nav()).not.toContainText('Recording')
  // Setup's own look is gone once the app opens.
  expect(await d.window.evaluate(() => document.documentElement.dataset.edition)).toBeUndefined()
})

test('the account menu opens Settings and what the firm sees, and closes on Escape, a click outside and Search', async () => {
  await account().click()
  await expect(menu().getByRole('menuitem')).toHaveText(['Settings', 'What Example Firm sees', 'Sign out'])
  await expect(menu().getByRole('menuitem', { name: 'Settings' })).toBeFocused()
  await attach(d, 'account-menu')
  await d.window.keyboard.press('Escape')
  await expect(menu()).toHaveCount(0)
  await expect(account()).toBeFocused()

  await account().click()
  await d.window.getByRole('main').click({ position: { x: 5, y: 5 } })
  await expect(menu()).toHaveCount(0)

  await account().click()
  await d.window.getByRole('menuitem', { name: 'What Example Firm sees' }).click()
  await expect(d.window.getByRole('tab', { name: 'Account' })).toHaveAttribute('aria-selected', 'true')
  await expect(d.window.getByRole('heading', { name: 'What stays off the dashboard' })).toBeVisible()
  await expect(d.window.getByRole('main')).toContainText('server passes the conversation and relevant activity to Anthropic')
  await expect(d.window.getByRole('main')).toContainText('Daylens supportCan open your firm’s dashboard to help')
  await expect(account()).toHaveAttribute('aria-current', 'page')
  await attach(d, 'settings-account')

  // Already on Settings, the menu's Settings still goes to its first page.
  await account().click()
  await d.window.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await expect(d.window.getByRole('tab')).toHaveText(['Recording & privacy', 'General', 'Account'])
  await expect(d.window.getByRole('tab', { name: 'Recording & privacy' })).toHaveAttribute('aria-selected', 'true')
  await expect(d.window.getByRole('main').getByRole('button', { name: 'Pause…' })).toBeVisible()

  // Folded, the menu still opens in full beside the sidebar.
  await d.window.getByRole('button', { name: 'Hide sidebar', exact: true }).click()
  await account().click()
  await expect(menu().getByRole('menuitem', { name: 'Sign out' })).toBeInViewport({ ratio: 1 })
  await d.window.keyboard.press('Escape')
  await d.window.getByRole('button', { name: 'Show sidebar', exact: true }).click()
})

// From the click to the frame that shows the new screen, timed in the page so the test's own round trip isn't in it.
async function clickToPaint(button: Locator, content: string): Promise<number> {
  await button.evaluate((element, content) => {
    performance.clearMeasures('click')
    element.addEventListener('click', (event) => {
      const check = () => {
        const shown = document.querySelector(content)
        if (!shown?.textContent?.trim() || !shown.checkVisibility()) return void requestAnimationFrame(check)
        requestAnimationFrame(() => performance.measure('click', { start: event.timeStamp }))
      }
      requestAnimationFrame(check)
    }, { once: true, capture: true })
  }, content)
  await button.click()
  const measure = await d.window.waitForFunction(() => performance.getEntriesByName('click')[0]?.duration ?? 0)
  return Math.round(await measure.jsonValue())
}

test('every screen opens in light and dark', async () => {
  const bar = d.window.getByRole('banner')
  const place = (name: string | RegExp) => nav().getByRole('button', { name })
  const ms: Record<string, number> = {}
  for (const colorScheme of ['light', 'dark'] as const) {
    await d.window.emulateMedia({ colorScheme })
    await screen(d.window, 'Apps')
    const go = async (name: string, button: Locator, content: string) => {
      const took = await clickToPaint(button, content)
      ms[name] ??= took
      await attach(d, `${name}-${colorScheme}`)
    }
    await go('today', place('Today'), '.session')
    await go('week', bar.getByRole('button', { name: 'Week', exact: true }), '.week-session')
    await go('month', bar.getByRole('button', { name: 'Month', exact: true }), '.month, .df-card-title')
    await go('chat', place(/^Chat/), '.chat-hello, .chat-composer')
    await go('apps', place('Apps'), '.apps-layout')
  }
  await d.window.emulateMedia({ colorScheme: null })
  console.log('DAYLENS_ENTERPRISE_PERF ' + JSON.stringify(ms))
})
