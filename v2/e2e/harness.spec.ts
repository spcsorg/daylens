import { expect } from '@playwright/test'
import { shows } from './daylens.ts'
import { test } from './shared.ts'

test('hidden hour content cannot satisfy a screen check', async ({ window }) => {
  await window.evaluate(() => {
    const sheet = document.createElement('section')
    sheet.id = 'hidden-hour'
    sheet.hidden = true
    sheet.textContent = 'Invented hour detail'
    document.body.append(sheet)
  })
  await expect(shows(window.locator('#hidden-hour'), ['Invented hour detail'])).rejects.toThrow()
})

test('a run nobody asked to see keeps its window off the screen, and the page draws and keeps time as if it were on', async ({ daylens, window }) => {
  const at = daylens.world.env.DAYLENS_WINDOW_AT
  test.skip(at !== 'hidden', 'its window was asked for, or this is GitHub')
  const { frames, ticks, state } = await window.evaluate(async () => {
    let frames = 0
    let ticks = 0
    const frame = () => void (frames++, requestAnimationFrame(frame))
    requestAnimationFrame(frame)
    const timer = setInterval(() => ticks++, 50)
    await new Promise((resolve) => setTimeout(resolve, 2000))
    clearInterval(timer)
    return { frames, ticks, state: document.visibilityState }
  })
  // A window in the background gets one tick a second and no frames.
  expect(ticks).toBeGreaterThan(10)
  expect(frames).toBeGreaterThan(20)
  expect(state).toBe('visible')
})
