import { expect, test, type Locator, type Page } from '@playwright/test'
import Database from 'better-sqlite3'
import { once } from 'node:events'
import path from 'node:path'
import type { TimeCorrection } from '../app/shared/sessions.ts'
import type { World } from '../app/tools/world.ts'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, open, sized, takeErrors } from './daylens.ts'

test('zoom keeps the session readable and fades a date outside the month in place', async () => {
  const d = await launch()
  try {
    await sized(d, { width: 1280, height: 640 })
    const w = d.window
    await w.getByRole('button', { name: 'Week', exact: true }).click()
    await w.getByRole('button', { name: 'Previous week' }).click()
    await expect(w.locator('[data-flight]')).toHaveCount(0)
    const session = w.locator('.week-session', { hasText: 'Usage meter for billing' }).first()
    const saturday = w.locator('.week-session[data-date="2031-03-01"]').first()
    const id = await session.getAttribute('data-hour')
    const outside = await saturday.getAttribute('data-hour')
    const left = (await saturday.boundingBox())!.x
    const zoom = async (key: string, time: number) => {
      await w.evaluate(time => {
        const observer = new MutationObserver(() => {
          if (!document.querySelector('[data-flight]')) return
          observer.disconnect()
          for (const a of document.querySelector('.calendar-zoom')!.getAnimations({ subtree: true })) {
            a.pause()
            a.currentTime = time
          }
        })
        observer.observe(document.querySelector('.calendar-flights')!, { childList: true })
      }, time)
      await w.keyboard.press(key)
      await w.locator(`[data-flight="${id}"]`).waitFor()
    }
    const finish = async () => {
      await w.evaluate(() => document.querySelector('.calendar-zoom')!.getAnimations({ subtree: true }).forEach(a => a.finish()))
      await expect(w.locator('[data-flight]')).toHaveCount(0)
    }
    const moving = w.locator(`[data-flight="${id}"]`)
    const checkPocket = async (reverse: boolean) => {
      const failures = await w.evaluate(reverse => {
        const root = document.querySelector('.calendar-zoom')!
        const animations = root.getAnimations({ subtree: true })
        const cards = [...root.querySelectorAll<HTMLElement>('[data-flight]')].flatMap(card => {
          const pocket = root.querySelector(`.day-folder[data-date="${card.dataset.date}"]`)
          return pocket ? [{ card, pocket, face: card.querySelector('.flight-week')! }] : []
        })
        if (!cards.length) return ['no cards to check']
        for (let ms = 0; ms <= 480; ms += 10) {
          for (const animation of animations) animation.currentTime = reverse ? 480 - ms : ms
          for (const { card, pocket, face } of cards) {
            const style = getComputedStyle(card)
            const r = card.getBoundingClientRect()
            if (style.opacity !== '1' || style.backgroundColor === 'rgba(0, 0, 0, 0)' || !r.width || !r.height) return [`card lost at ${ms}`]
            if (ms === 0 && getComputedStyle(face).opacity !== '1') return ['missing week text']
            if (ms === 480) {
              const box = pocket.getBoundingClientRect()
              if (getComputedStyle(face).opacity !== '0' || r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.top + box.height * .4) return [`missed ${card.dataset.date}`]
            }
          }
        }
        return []
      }, reverse)
      expect(failures).toEqual([])
    }
    const checkClearance = async () => {
      const collisions = await moving.evaluate(card => {
        const animations = card.getAnimations({ subtree: true })
        const icon = card.querySelector('.flight-day > .app-icon')!
        const times = card.querySelectorAll('.week-session-ms, .session-when')
        const hits: number[] = []
        for (let ms = 0; ms <= 310; ms += 5) {
          for (const animation of animations) animation.currentTime = ms
          const box = icon.getBoundingClientRect()
          for (const time of times) {
            if (getComputedStyle(time).opacity === '0') continue
            const text = time.getBoundingClientRect()
            if (box.right > text.left && box.top < text.bottom && box.bottom > text.top) hits.push(ms)
          }
        }
        return hits
      })
      expect(collisions).toEqual([])
    }
    await zoom('m', 80)
    await expect(moving).toContainText('10 AM – 11:40 AM')
    await expect(moving.locator('.app-icon').first()).toBeVisible()
    expect((await w.locator(`[data-flight="${outside}"]`).boundingBox())!.x).toBeCloseTo(left, 0)
    await expect(w.locator('.month-frame')).toHaveCSS('opacity', '0')
    await w.evaluate(() => {
      for (const animation of document.querySelector('.calendar-zoom')!.getAnimations({ subtree: true })) animation.currentTime = 165
    })
    await expect(moving.locator('.flight-week')).toHaveCSS('opacity', '0')
    await checkPocket(false)
    await finish()
    await zoom('w', 350)
    await expect(moving).toContainText('Usage meter for billing')
    await expect(session).toHaveCSS('opacity', '0')
    await checkPocket(true)
    await finish()
    await zoom('d', 155)
    await expect(moving.locator('.app-icon').first()).toBeVisible()
    await expect(moving).toContainText('Usage meter for billing')
    await checkClearance()
    await finish()
    await zoom('w', 155)
    await checkClearance()
    await finish()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a session can move, stretch, undo and reverse a zoom in flight', async () => {
  const d = await launch()
  try {
    await sized(d)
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
    await w.waitForTimeout(90)
    await expect(w.locator('[data-flight]').first()).toBeVisible()
    await w.keyboard.press('w')
    await expect(block).toBeVisible()
    await expect(w.locator('[data-flight]')).toHaveCount(0)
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
    await expect(w.locator('[data-flight]')).toHaveCount(0)
    await w.keyboard.press('d')
    await expect(w.locator(`.session[data-hour="${id}"]`)).toContainText('11:35 AM')
    await w.reload()
    await w.locator('.session').first().waitFor()
    await press('Week')
    await press('Previous week')
    await expect(block).toHaveAccessibleName(/10 AM – 11:35 AM/)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a day opened from Month stretches a session whose edge is by the bottom of the window', async () => {
  const d = await launch()
  try {
    await sized(d)
    const w = d.window
    await w.getByRole('button', { name: 'Month', exact: true }).click()
    const folder = w.locator('.day-folder.today')
    await folder.locator('.df-glass').click()
    await expect(folder).toHaveAttribute('data-open')
    await folder.locator('.df-base').press('Enter')
    const row = w.locator('.session[data-title="Pricing tiers draft"]').first()
    await expect(w.locator('[data-flight]')).toHaveCount(0)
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
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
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
    await expect(w.locator('[data-flight]')).toHaveCount(0)
    const row = w.locator('.session', { hasText: 'Pricing tiers component' })
    const other = w.locator('.session[data-title="Larkspur web"]')
    await expect(other).toBeVisible()
    await expect(row).toHaveCount(0)
    await w.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(row).toBeVisible()
    await other.evaluate(el => el.scrollIntoView())
    await holdOver(w, other, row)
    await expect(w.locator('.session-drag')).toContainText('Merge into Orchard site')
    await w.keyboard.press('Escape')
    await w.mouse.up()
  } finally {
    await close(d)
  }
})

test('scrolling a narrow week sideways during a drag keeps the session under the pointer', async () => {
  const d = await launch()
  try {
    await sized(d, { width: 880, height: 640 })
    const w = d.window
    await previousWeek(w)
    const block = w.locator('.week-session[data-date="2031-02-26"]', { hasText: 'Usage meter for billing' })
    await block.hover()
    const box = (await block.boundingBox())!
    // Near the right edge of Thursday, which scrolling moves away from the pointer.
    const thursday = (await w.locator('.week-day[data-date="2031-02-27"]').boundingBox())!
    const x = thursday.x + thursday.width - 10
    await w.mouse.down()
    await w.mouse.move(x, box.y + box.height / 2, { steps: 5 })
    await expect(w.locator('.session-drag')).toContainText('Thu 27')
    await w.locator('.week-calendar').evaluate(el => { el.scrollLeft = el.scrollWidth })
    await expect(w.locator('.session-drag')).toContainText('Fri 28')
    const friday = (await w.locator('.week-day[data-date="2031-02-28"]').boundingBox())!
    await expect.poll(async () => Math.abs((await w.locator('.session-drag').boundingBox())!.x - friday.x - 4) < 1).toBe(true)
    await w.mouse.up()
    await expect(w.locator('.week-session[data-adjusted]')).toHaveAttribute('data-date', '2031-02-28')
  } finally {
    await close(d)
  }
})

const stored = (w: Page) => w.evaluate(() => JSON.parse(localStorage.getItem('daylens.calendarTimes') ?? '[]') as TimeCorrection[])

async function previousWeek(w: Page) {
  await w.getByRole('button', { name: 'Week', exact: true }).click()
  await w.getByRole('button', { name: 'Previous week' }).click()
  // This week has sessions of the same names.
  await expect(w.locator('.week-day').first()).toHaveAttribute('data-date', '2031-02-24')
  await expect(w.locator('[data-flight]')).toHaveCount(0)
  return w.locator('.week-session', { hasText: 'Usage meter for billing' }).first()
}

const nudge = async (w: Page, title: string) => {
  const block = w.locator('.week-session', { hasText: title }).first()
  await block.focus()
  await w.keyboard.press('ArrowDown')
  await w.keyboard.press('Enter')
  await expect(block).toHaveAttribute('data-adjusted', 'true')
}

test('a finger swipe down the day never changes a session time', async () => {
  const d = await launch()
  try {
    await sized(d)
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
  } finally {
    await close(d)
  }
})

test('Undo still takes the change back after leaving Today and coming back', async () => {
  const d = await launch()
  try {
    await sized(d)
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
  } finally {
    await close(d)
  }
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

test('scrolling the week during a drag moves the preview and its time together', async () => {
  const d = await launch()
  try {
    await sized(d)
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
  } finally {
    await close(d)
  }
})
