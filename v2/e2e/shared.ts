// One Daylens on the pricing world for every test that leaves the record as it found it, each starting on a freshly loaded
// window. A failed test restarts the app for the next one.
import { test as base, expect, type Page } from '@playwright/test'
import { close, launch, sized, takeErrors, type Daylens } from './daylens.ts'

// Each call is its own app: tests share one by sharing what this returns.
export const oneDaylens = () => base.extend<{ window: Page }, { daylens: Daylens }>({
  daylens: [
    async ({}, use) => {
      const d = await launch()
      await use(d)
      await close(d)
    },
    { scope: 'worker' },
  ],
  // Each test starts at the fixtures' window size, and starts and ends with no console error in the window.
  window: [
    async ({ daylens }, use) => {
      const { window } = daylens
      await window.emulateMedia({ reducedMotion: 'no-preference' })
      await window.evaluate(() => localStorage.clear())
      await window.reload()
      await sized(daylens)
      expect(takeErrors(daylens)).toEqual([])
      await use(window)
      expect(takeErrors(daylens)).toEqual([])
    },
    { auto: true },
  ],
})

export const test = oneDaylens()
