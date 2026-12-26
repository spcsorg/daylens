import { test, expect } from '@playwright/test'
import { close, launch, sized, takeErrors } from './daylens.ts'

for (const scope of ['Day', 'Week', 'Month'])
  test(`the calendar opens, closes on a second click and goes to the day picked in ${scope}`, async ({}, info) => {
    const d = await launch()
    try {
      await sized(d)
      const button = d.window.getByRole('button', { name: 'Pick a day' })
      const calendar = d.window.locator('.calendar')
      const title = d.window.getByRole('main').getByRole('heading', { level: 1 })
      await d.window.getByRole('button', { name: scope, exact: true }).click()
      await expect(button).toHaveAttribute('aria-expanded', 'false')
      await button.click()
      await expect(calendar).toBeVisible()
      await expect(button).toHaveAttribute('aria-expanded', 'true')
      await d.window.screenshot({ path: info.outputPath(`calendar-${scope}.png`), animations: 'disabled' })
      await button.click()
      await expect(calendar).toHaveCount(0)

      await button.click()
      await title.click({ position: { x: 4, y: 4 } })
      await expect(calendar).toHaveCount(0)

      await button.click()
      await calendar.getByRole('button', { name: 'Previous month' }).click()
      await calendar.getByRole('button', { name: /^2031-02-18/ }).click()
      await expect(calendar).toHaveCount(0)
      await expect(title).toHaveText('Tuesday, 18 February')
      await expect(d.window.getByRole('button', { name: 'Day', exact: true })).toHaveAttribute('aria-pressed', 'true')
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })
