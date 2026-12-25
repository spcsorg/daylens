import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, sized, takeErrors } from './daylens.ts'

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

test('holding over another project offers a merge, Escape cancels it and Undo separates the projects', async () => {
  const d = await launch({}, world => {
    const db = new Database(path.join(world.data, DB_FILE))
    db.prepare("UPDATE intervals SET title = 'pricing-tiers.tsx — orchard-site' WHERE title = 'pricing-tiers.tsx — larkspur-web'").run()
    db.close()
  })
  try {
    await sized(d)
    const w = d.window
    await w.getByRole('button', { name: 'Week', exact: true }).click()
    await w.getByRole('button', { name: 'Previous week' }).click()
    const source = w.locator('.week-session', { hasText: 'Pricing tiers component' }).last()
    const target = w.locator('.week-session', { hasText: 'Usage meter for billing' }).last()
    const hold = async () => {
      await source.hover()
      await w.mouse.down()
      const box = (await target.boundingBox())!
      await w.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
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
