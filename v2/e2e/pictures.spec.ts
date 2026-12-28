import { test } from '@playwright/test'
import { close, launch, sized } from './daylens.ts'

test('pictures of Choose an AI', async () => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d, { width: 1120, height: process.platform === 'darwin' ? 680 : 720 })
    const main = d.window.getByRole('main')
    await main.getByRole('button', { name: 'Continue', exact: true }).click()
    await main.getByRole('button', { name: 'Open Today' }).waitFor()
    await d.window.waitForTimeout(2000)
    for (const colorScheme of ['light', 'dark'] as const) {
      await d.window.emulateMedia({ colorScheme })
      await d.window.waitForTimeout(800)
      await d.window.screenshot({ path: 'build/pictures/' + process.env.PHASE + '-' + colorScheme + '.png', animations: 'disabled' })
      console.log('LAYOUT', process.env.PHASE, colorScheme, JSON.stringify(await d.window.evaluate(() =>
        Array.from(document.querySelectorAll('.onboarding h1, .ob-rows, .chat-choice, .chat-choice .btn, .chat-choice-mark, .ob-actions, .ob-privacy'), (el) => {
          const r = el.getBoundingClientRect()
          const s = getComputedStyle(el)
          return [el.className || el.tagName, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), s.borderRadius, s.boxShadow === 'none' ? 'no shadow' : 'shadow']
        }))))
    }
    console.log('MOTION reduced', await d.window.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches))
  } finally {
    await close(d)
  }
})
