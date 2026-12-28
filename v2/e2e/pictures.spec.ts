import { test } from '@playwright/test'
import { close, launch, sized } from './daylens.ts'

for (const page of ['permission', 'ai'] as const) {
  test('pictures of ' + page, async () => {
    test.skip(page === 'permission' && process.platform !== 'darwin')
    const d = await launch({ world: 'empty', onboarded: false }, w => { if (page === 'permission') w.env.DEMO_ACCESSIBILITY = 'denied' })
    try {
      await sized(d, { width: 1120, height: process.platform === 'darwin' ? 680 : 720 })
      const main = d.window.getByRole('main')
      if (page === 'ai') {
        await main.getByRole('button', { name: 'Continue', exact: true }).click()
        await main.getByRole('button', { name: 'Open Today' }).waitFor()
      } else await main.getByRole('button', { name: 'Open System Settings' }).waitFor()
      await d.window.waitForTimeout(2000)
      for (const colorScheme of ['light', 'dark'] as const) {
        const name = process.env.PHASE + '-' + page + '-' + colorScheme
        await d.window.emulateMedia({ colorScheme })
        await d.window.waitForTimeout(800)
        await d.window.screenshot({ path: 'build/pictures/' + name + '.png', animations: 'disabled' })
        console.log('LAYOUT', name, JSON.stringify(await d.window.evaluate(() =>
          Array.from(document.querySelectorAll('.daylight-brand, .onboarding h1, .lead, .ob-rows, .chat-card, .chat-card-title, .chat-card-detail, .chat-logo, .chat-choice .btn, .chat-choice-mark, .ob-detail, .ob-actions, .ob-actions .btn, .ob-privacy'), (el) => {
            const r = el.getBoundingClientRect()
            const s = getComputedStyle(el)
            return [el.className || el.tagName, r.x, r.y, r.width, r.height, s.padding, s.borderRadius, s.borderTopWidth, s.boxShadow, s.font, s.color, s.backgroundColor]
          }))))
      }
      console.log('MOTION reduced', await d.window.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches))
    } finally {
      await close(d)
    }
  })
}
