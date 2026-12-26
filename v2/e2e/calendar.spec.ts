import { expect, test, type Locator, type Page } from '@playwright/test'
import Database from 'better-sqlite3'
import { once } from 'node:events'
import path from 'node:path'
import type { TimeCorrection } from '../app/shared/sessions.ts'
import type { World } from '../app/tools/world.ts'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, open, sized, takeErrors } from './daylens.ts'
import { test as shared } from './shared.ts'

shared('Day, Week and Month move once as a page, or not at all with reduced motion', async ({ window: w }) => {
  await w.locator('.session-day').waitFor()
  const change = async (key: string, view: string, direction: number) => {
    const result = await w.evaluate(async ({ key, view }) => {
      const root = document.querySelector('main .scroll')!.parentElement!
      const ready = new Promise<void>(resolve => {
        const observer = new MutationObserver(() => {
          if (!root.querySelector(view)) return
          observer.disconnect()
          resolve()
        })
        observer.observe(root, { childList: true, subtree: true })
      })
      if (key === 'Week') Array.from(document.querySelectorAll('button')).find(b => b.textContent === key)!.click()
      else window.dispatchEvent(new KeyboardEvent('keydown', { key }))
      await ready
      const scroll = root.querySelector('.scroll')!
      const top = scroll.scrollTop
      const animations = root.getAnimations({ subtree: true })
      const effect = root.getAnimations()[0]?.effect as KeyframeEffect | undefined
      const first = effect?.getKeyframes()[0]
      await Promise.allSettled(animations.map(a => a.finished))
      return {
        count: animations.length,
        duration: effect?.getTiming().duration,
        x: first ? new DOMMatrix(String(first.transform)).m41 : 0,
        scrolled: scroll.scrollTop !== top,
      }
    }, { key, view })
    expect(result.count).toBe(direction ? 1 : 0)
    expect(Math.sign(result.x)).toBe(direction)
    expect(result.scrolled).toBe(false)
    if (direction) {
      expect(result.duration).toBeGreaterThanOrEqual(150)
      expect(result.duration).toBeLessThanOrEqual(200)
    }
  }
  await change('Week', '.week-calendar', 1)
  await change('m', '.month-page', 1)
  await change('w', '.week-calendar', -1)
  await change('d', '.session-day', -1)
  for (const key of 'wmwdmwdmwm') await w.keyboard.press(key)
  await expect(w.locator('.day-folder').first()).toBeVisible()
  await expect(w.getByRole('button', { name: 'Month', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await w.emulateMedia({ reducedMotion: 'reduce' })
  await change('d', '.session-day', 0)
})

shared('a session can move, stretch, undo and survive a quick change of view', async ({ daylens: d }) => {
  const w = d.window
  const press = (name: string) => w.getByRole('button', { name, exact: true }).click()
  await press('Week')
  await press('Previous week')
  const first = w.locator('.week-session', { hasText: 'Usage meter for billing' }).first()
  await expect(first).toHaveAccessibleName(/10 AM – 11:40 AM/)
  const id = await first.getAttribute('data-hour')
  const block = w.locator(`.week-session[data-hour="${id}"]`)
  const drag = async (part: 'move' | 'end', dx: number, dy: number) => {
    const box = (await block.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + (part === 'move' ? box.height / 2 : box.height - 3)
    await w.mouse.move(x, y)
    await w.mouse.down()
    await w.mouse.move(x + dx, y + dy, { steps: 6 })
    await w.mouse.up()
  }
  const column = w.locator('.week-day').nth(1)
  const dx = (await column.boundingBox())!.x - (await w.locator('.week-day').first().boundingBox())!.x
  await drag('move', dx, 124)
  await expect(column.locator(`[data-hour="${id}"]`)).toHaveAccessibleName(/12 PM – 1:40 PM/)
  await drag('end', 0, 31)
  await expect(block).toHaveAccessibleName(/12 PM – 2:10 PM/)
  await press('Undo')
  await expect(block).toHaveAccessibleName(/12 PM – 1:40 PM/)
  await press('Month')
  await w.locator('.day-folder').first().waitFor()
  await w.keyboard.press('w')
  await expect(block).toBeVisible()
  await expect(w.locator('.month-page')).toHaveCount(0)
  await block.click()
  await press('Restore recorded time')
  await expect(block).toHaveAccessibleName(/10 AM – 11:40 AM/)
  await block.focus()
  await w.keyboard.press('Alt+ArrowDown')
  await expect(w.locator('.session-drag')).toContainText('10:05 AM')
  await w.keyboard.press('Escape')
  await expect(w.locator('.session-drag')).toHaveCount(0)
  await w.keyboard.press('Shift+ArrowUp')
  await w.keyboard.press('Enter')
  await expect(block).toHaveAccessibleName(/10 AM – 11:35 AM/)
  await w.emulateMedia({ reducedMotion: 'reduce' })
  await w.keyboard.press('m')
  await w.locator('.day-folder').first().waitFor()
  await expect(w.locator('.week-calendar')).toHaveCount(0)
  await w.keyboard.press('d')
  await expect(w.locator(`.session[data-hour="${id}"]`)).toContainText('11:35 AM')
  await w.reload()
  await w.locator('.session').first().waitFor()
  await press('Week')
  await press('Previous week')
  await expect(block).toHaveAccessibleName(/10 AM – 11:35 AM/)
})

shared('a day opened from Month stretches a session whose edge is by the bottom of the window', async ({ daylens: d }) => {
  const w = d.window
  await w.getByRole('button', { name: 'Month', exact: true }).click()
  const folder = w.locator('.day-folder.today')
  await folder.locator('.df-glass').click()
  await expect(folder).toHaveAttribute('data-open')
  await folder.locator('.df-base').press('Enter')
  const row = w.locator('.session[data-title="Pricing tiers draft"]').first()
  await expect(row).toBeVisible()
  await expect(row.locator('.session-when')).toContainText('2 PM – 2:25 PM')
  const stretch = async (above: number, dy: number, label: string) => {
    await row.evaluate((el, above) => { el.closest('.scroll')!.scrollTop += el.getBoundingClientRect().bottom - innerHeight + above }, above)
    const box = (await row.boundingBox())!
    // Clear of the message that the last change left in the middle.
    const x = box.x + 30
    const y = box.y + box.height - 3
    await w.mouse.move(x, y)
    await w.mouse.down()
    await w.mouse.move(x, y + dy, { steps: 6 })
    await expect(w.locator('.session-drag > span')).toContainText(label)
    await w.mouse.up()
  }
  await stretch(200, 31, '2 PM – 2:55 PM')
  await expect(row.locator('.session-when')).toContainText('2 PM – 2:55 PM')
  // The pointer ends below the window.
  await stretch(20, 62, '2 PM – 3:55 PM')
  await expect(row.locator('.session-when')).toContainText('2 PM – 3:55 PM')
})

const twoProjects = (world: World) => {
  const db = new Database(path.join(world.data, DB_FILE))
  db.prepare("UPDATE intervals SET title = 'pricing-tiers.tsx — orchard-site' WHERE title = 'pricing-tiers.tsx — larkspur-web'").run()
  db.close()
}
const holdOver = async (w: Page, source: Locator, target: Locator) => {
  await source.hover()
  await w.mouse.down()
  const box = (await target.boundingBox())!
  await w.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
}

test('holding over another project offers a merge, Escape cancels it and Undo separates the projects', async () => {
  const d = await launch({}, twoProjects)
  try {
    await sized(d)
    const w = d.window
    await w.getByRole('button', { name: 'Week', exact: true }).click()
    await w.getByRole('button', { name: 'Previous week' }).click()
    const source = w.locator('.week-session', { hasText: 'Pricing tiers component' }).last()
    const target = w.locator('.week-session', { hasText: 'Usage meter for billing' }).last()
    const hold = async () => {
      await holdOver(w, source, target)
      await expect(w.locator('.session-drag')).toContainText('Merge into Larkspur web')
    }
    await hold()
    await w.keyboard.press('Escape')
    await w.mouse.up()
    await expect(w.locator('.session-drag, .session-card')).toHaveCount(0)
    await hold()
    await w.mouse.up()
    await expect(w.locator('.toast')).toContainText('Orchard site is now part of Larkspur web')
    await w.getByRole('button', { name: 'Undo', exact: true }).click()
    await source.click()
    await expect(w.getByRole('dialog')).toContainText('Orchard site')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a merge the drag offers goes through when the other project was not used that day', async () => {
  const d = await launch({}, twoProjects)
  try {
    await sized(d)
    const w = d.window
    await previousWeek(w)
    await holdOver(w, w.locator('.week-session[data-date="2031-02-26"]', { hasText: 'Usage meter for billing' }), w.locator('.week-session[data-date="2031-02-25"]', { hasText: 'Pricing tiers component' }))
    await expect(w.locator('.session-drag')).toContainText('Merge into Orchard site')
    await w.mouse.up()
    await expect(w.locator('.toast')).toContainText('Larkspur web is now part of Orchard site')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a day offers a merge with a session that came back to it', async () => {
  const d = await launch({}, twoProjects)
  try {
    await sized(d)
    const w = d.window
    await previousWeek(w)
    const block = w.locator('.week-session[data-date="2031-02-25"]', { hasText: 'Pricing tiers component' })
    await block.focus()
    await w.keyboard.press('ArrowRight')
    await w.keyboard.press('Enter')
    await expect(block).toHaveCount(0)
    await w.locator('.week-day-head', { hasText: '25' }).click()
    await expect(w.locator('.session-day')).toBeVisible()
    const row = w.locator('.session', { hasText: 'Pricing tiers component' })
    const other = w.locator('.session[data-title="Larkspur web"]')
    await expect(other).toBeVisible()
    await expect(row).toHaveCount(0)
    await w.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(row).toBeVisible()
    await row.scrollIntoViewIfNeeded()
    await expect(row).toBeInViewport({ ratio: 1 })
    await expect(other).toBeInViewport({ ratio: 1 })
    await holdOver(w, other, row)
    await expect(w.locator('.session-drag')).toContainText('Merge into Orchard site')
    await w.keyboard.press('Escape')
    await w.mouse.up()
  } finally {
    await close(d)
  }
})

async function holdNextSlide(w: Page) {
  await w.locator('.calendar-view').evaluate(el => {
    const observer = new MutationObserver(() => {
      const move = el.getAnimations()[0]
      if (!move) return
      observer.disconnect()
      move.pause()
      move.currentTime = 0
    })
    observer.observe(el, { childList: true })
  })
}

async function pressEdge(w: Page, button: Locator, side: 'left' | 'right') {
  await button.scrollIntoViewIfNeeded()
  await expect(w.locator('.calendar-view')).not.toHaveCSS('transform', 'none')
  const box = (await button.boundingBox())!
  const x = Math.floor(box.x + (side === 'left' ? 2 : box.width - 2))
  const y = Math.floor(box.y + box.height / 2)
  await w.mouse.move(x, y)
  await w.mouse.down()
  return { x, y }
}

for (const side of ['left', 'right'] as const) {
  shared(`a quick press on the ${side} edge of a moving Month day opens that day`, async ({ window: w }) => {
    await holdNextSlide(w)
    await w.keyboard.press('m')
    const button = w.locator('.month-plain:enabled').first()
    const day = await button.innerText()
    await pressEdge(w, button, side)
    await w.mouse.up()
    await expect(w.locator('.session-day h1')).toContainText(`, ${day} `)
  })

  shared(`a quick press on the ${side} edge of a moving Month folder opens its cards`, async ({ window: w }) => {
    await holdNextSlide(w)
    await w.keyboard.press('m')
    const folder = w.locator('.day-folder').first()
    await pressEdge(w, folder.locator('.df-glass'), side)
    await w.mouse.up()
    await w.mouse.move(0, 0)
    await expect(folder).toHaveAttribute('data-open')
  })

  for (const from of ['Day', 'Month']) {
    const enterWeek = async (w: Page) => {
      if (from === 'Month') {
        await w.getByRole('button', { name: 'Month', exact: true }).click()
        await w.locator('.month-page').waitFor()
      }
      await holdNextSlide(w)
      await previousWeek(w)
    }

    shared(`from ${from}, a quick press on the ${side} edge of a moving Week heading opens that day`, async ({ window: w }) => {
      await enterWeek(w)
      await pressEdge(w, w.locator('.week-day-head', { hasText: 'Wed 26' }), side)
      await w.mouse.up()
      await expect(w.locator('.session-day h1')).toHaveText('Wednesday, 26 February')
    })

    shared(`from ${from}, dragging straight down at the ${side} edge of a moving Week session stays on its day`, async ({ window: w }) => {
      await enterWeek(w)
      const block = w.locator('.week-session[data-date="2031-02-26"]', { hasText: 'Usage meter for billing' })
      const { x, y } = await pressEdge(w, block, side)
      await w.mouse.move(x, y + 19, { steps: 5 })
      await expect(w.locator('.session-drag')).toContainText('Wed 26')
      await w.mouse.up()
      await expect(w.locator('.week-session[data-adjusted]')).toHaveAttribute('data-date', '2031-02-26')
    })
  }
}

shared('scrolling a narrow week sideways during a drag keeps the session under the pointer', async ({ daylens: d }) => {
  await sized(d, { width: 880, height: 640 })
  const w = d.window
  const page = w.locator('.calendar-view')
  await holdNextSlide(w)
  await previousWeek(w)
  await expect(page).not.toHaveCSS('transform', 'none')
  const block = w.locator('.week-session[data-date="2031-02-26"]', { hasText: 'Usage meter for billing' })
  await block.hover()
  const box = (await block.boundingBox())!
  await w.mouse.down()
  await expect(page).toHaveCSS('transform', 'none')
  // Near the right edge of Thursday, which scrolling moves away from the pointer.
  const thursday = (await w.locator('.week-day[data-date="2031-02-27"]').boundingBox())!
  const x = thursday.x + thursday.width - 10
  await w.mouse.move(x, box.y + box.height / 2, { steps: 5 })
  await expect(w.locator('.session-drag')).toContainText('Thu 27')
  await w.locator('.week-calendar').evaluate(el => { el.scrollLeft = el.scrollWidth })
  await expect(w.locator('.session-drag')).toContainText('Fri 28')
  const friday = (await w.locator('.week-day[data-date="2031-02-28"]').boundingBox())!
  await expect.poll(async () => Math.abs((await w.locator('.session-drag').boundingBox())!.x - friday.x - 4) < 1).toBe(true)
  await w.mouse.up()
  await expect(w.locator('.week-session[data-adjusted]')).toHaveAttribute('data-date', '2031-02-28')
})

const stored = (w: Page) => w.evaluate(() => JSON.parse(localStorage.getItem('daylens.calendarTimes') ?? '[]') as TimeCorrection[])

async function previousWeek(w: Page) {
  await w.getByRole('button', { name: 'Week', exact: true }).click()
  await w.getByRole('button', { name: 'Previous week' }).click()
  // This week has sessions of the same names.
  await expect(w.locator('.week-day').first()).toHaveAttribute('data-date', '2031-02-24')
  await expect(w.locator('.week-calendar')).toBeVisible()
  return w.locator('.week-session', { hasText: 'Usage meter for billing' }).first()
}

const nudge = async (w: Page, title: string) => {
  const block = w.locator('.week-session', { hasText: title }).first()
  await block.focus()
  await w.keyboard.press('ArrowDown')
  await w.keyboard.press('Enter')
  await expect(block).toHaveAttribute('data-adjusted', 'true')
}

shared('a finger swipe down the day never changes a session time', async ({ daylens: d }) => {
  const w = d.window
  const row = w.locator('.session', { hasText: 'Answered the Thursday review notes' })
  const before = await row.locator('.session-when').textContent()
  const box = (await row.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const cdp = await w.context().newCDPSession(w)
  const touch = (type: string, dy?: number) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: dy === undefined ? [] : [{ x, y: y + dy }] })
  await touch('touchStart', 0)
  for (const dy of [-10, -20, -30, -40, -52]) await touch('touchMove', dy)
  await touch('touchEnd')
  await w.waitForTimeout(300)
  expect({ toast: await w.locator('.toast').allTextContents(), stored: await stored(w), when: await row.locator('.session-when').textContent() })
    .toEqual({ toast: [], stored: [], when: before })
})

shared('Undo still takes the change back after leaving Today and coming back', async ({ daylens: d }) => {
  const w = d.window
  const block = await previousWeek(w)
  await expect(block).toHaveAccessibleName(/10 AM – 11:40 AM/)
  await nudge(w, 'Usage meter for billing')
  await expect(block).toHaveAccessibleName(/10:05 AM – 11:45 AM/)
  await w.locator('.sidebar .nav[title="Apps"]').click()
  await w.locator('.sidebar .nav[title="Today"]').click()
  const again = await previousWeek(w)
  await expect(again).toHaveAccessibleName(/10:05 AM – 11:45 AM/)
  await w.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(again).toHaveAccessibleName(/10 AM – 11:40 AM/, { timeout: 3000 })
})

const remove = async (w: Page, what: object) => {
  const { ok } = await w.evaluate(what => (window as unknown as { daylens: { action(a: unknown): Promise<{ ok: boolean }> } }).daylens.action({ a: 'delete', what }), what)
  expect(ok).toBe(true)
}

test('a deletion takes the corrections of what it removed and no others, and Undo brings none back', async () => {
  const d = await launch()
  try {
    await sized(d)
    const w = d.window
    await previousWeek(w)
    await nudge(w, 'Weekly standup and notes')
    const [first] = await stored(w)
    await nudge(w, 'Usage meter for billing')
    const kept = await stored(w)
    expect(kept).toHaveLength(2)
    // One whose session was deleted while no window was open.
    await w.evaluate(() => {
      const times = JSON.parse(localStorage.getItem('daylens.calendarTimes')!)
      const t = Date.parse('2031-02-03T04:00:00')
      localStorage.setItem('daylens.calendarTimes', JSON.stringify([...times, { recorded: { start_ms: t, end_ms: t + 1 }, start_ms: t, end_ms: t + 2 }]))
    })
    await w.reload()
    await expect.poll(() => stored(w)).toEqual(kept)
    await remove(w, { kind: 'last', ms: 600_000 })
    await w.waitForTimeout(1000)
    expect(await stored(w)).toEqual(kept)
    // Only the first ten minutes of that session.
    const { start_ms } = first!.recorded
    await remove(w, { kind: 'range', from_wall_ms: start_ms, to_wall_ms: start_ms + 600_000 })
    await expect.poll(() => stored(w)).toEqual(kept.slice(1))
    await previousWeek(w)
    await nudge(w, 'Pricing tiers component')
    await remove(w, { kind: 'everything' })
    await expect.poll(() => stored(w)).toEqual([])
    await w.getByRole('button', { name: 'Undo', exact: true }).click()
    await w.waitForTimeout(1000)
    expect(await stored(w)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a drag that ends after a deletion brings no deleted correction back', async () => {
  const d = await launch()
  try {
    await sized(d)
    const w = d.window
    await previousWeek(w)
    await nudge(w, 'Weekly standup and notes')
    const [{ recorded }] = await stored(w) as [TimeCorrection]
    const block = w.locator('.week-session[data-date="2031-02-26"]', { hasText: 'Usage meter for billing' })
    await block.hover()
    const box = (await block.boundingBox())!
    await w.mouse.down()
    await w.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 40, { steps: 4 })
    await remove(w, { kind: 'range', from_wall_ms: recorded.start_ms, to_wall_ms: recorded.end_ms })
    await expect.poll(() => stored(w)).toEqual([])
    await w.mouse.up()
    await expect(block).toHaveAttribute('data-adjusted', 'true')
    expect((await stored(w)).map(t => t.recorded.start_ms)).toEqual([Number(await block.getAttribute('data-hour'))])
  } finally {
    await close(d)
  }
})

test('a deletion while the reader restarts takes its corrections once the reader is back', async () => {
  const d = await launch()
  try {
    await sized(d)
    const w = d.window
    await previousWeek(w)
    await nudge(w, 'Weekly standup and notes')
    const [{ recorded }] = await stored(w) as [TimeCorrection]
    await d.app.evaluate(({ app }) => process.kill(app.getAppMetrics().find(p => [p.name, p.serviceName].includes('Daylens Reader'))!.pid, 'SIGKILL'))
    await remove(w, { kind: 'range', from_wall_ms: recorded.start_ms, to_wall_ms: recorded.end_ms })
    await expect.poll(() => stored(w)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a start in another time zone keeps the corrections for the way home', async () => {
  let d = await launch()
  try {
    await sized(d)
    await previousWeek(d.window)
    await nudge(d.window, 'Weekly standup and notes')
    await nudge(d.window, 'Usage meter for billing')
    const made = await stored(d.window)
    for (const zone of ['Asia/Kolkata', d.world.env.TZ!]) {
      const exited = once(d.app.process(), 'exit')
      await d.app.evaluate(({ app }) => app.quit()).catch(() => {})
      await exited
      d.world.env.TZ = zone
      d = await open(d.world)
      await d.window.locator('.session-day').waitFor()
      await d.window.waitForTimeout(1500)
      expect(await stored(d.window)).toEqual(made)
    }
    await sized(d)
    const block = await previousWeek(d.window)
    await expect(block).toHaveAttribute('data-adjusted', 'true')
  } finally {
    await close(d)
  }
})

shared('scrolling the week during a drag moves the preview and its time together', async ({ daylens: d }) => {
  const w = d.window
  const block = await previousWeek(w)
  const box = (await block.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await w.mouse.move(x, y)
  await w.mouse.down()
  await w.mouse.move(x, y + 62, { steps: 5 })
  const preview = w.locator('.session-drag')
  await expect(preview).toContainText('11 AM – 12:40 PM')
  // How far the preview is drawn from 11 AM's line, an hour under the block's own start.
  const off = async () => Math.abs(await preview.evaluate(el => el.getBoundingClientRect().top) - (await block.boundingBox())!.y - 62)
  await expect.poll(off).toBeLessThan(2)
  await w.mouse.wheel(0, 124)
  await expect(preview).toContainText('1 PM – 2:40 PM')
  await expect.poll(async () => Math.abs(await off() - 124)).toBeLessThan(2)
  await w.mouse.up()
})
