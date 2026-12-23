import { test, expect, type Page } from '@playwright/test'
import { close, launch, openSearch, screen, shows, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

// Records each toast's entrance as it starts: 'rise' from the row that changed, or the CSS animation's name.
async function watchToastEntrances(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { toastEntrances: seen })
    document.addEventListener('animationstart', (e) => {
      if ((e.target as Element).classList.contains('toast')) seen.push(e.animationName)
    })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
      if (this.classList.contains('toast')) seen.push('rise')
      return animate.apply(this, args)
    }
  })
}

const toastEntrances = (page: Page) => page.evaluate(() => (window as Window & { toastEntrances?: string[] }).toastEntrances)

test('with reduced motion the Undo toast fades in where it settles', async () => {
  const d = await launch()
  try {
    await sized(d)
    await d.window.emulateMedia({ reducedMotion: 'reduce' })
    await screen(d.window, 'Today')
    await d.window.getByText(fixtures.hour.open, { exact: true }).click()
    const card = d.window.locator('.session-card')
    await card.getByRole('button', { name: 'Edit', exact: true }).click()
    await card.getByLabel('What were you doing?').fill('Planned the bakery deliveries')
    await watchToastEntrances(d.window)
    await card.getByRole('button', { name: 'Save', exact: true }).click()
    const toast = d.window.locator('.toast', { hasText: 'Session updated' })
    await expect(toast).toBeVisible()
    await expect(toast).not.toHaveClass(/\brisen\b/)
    await expect.poll(() => toastEntrances(d.window)).toEqual(['toast-in'])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

for (const failure of ['reply', 'throw'] as const) test(`a Save ${failure} failure remains visible after leaving the session`, async () => {
  const d = await launch()
  try {
    await sized(d)
    await d.app.evaluate(({ ipcMain }, { failure, title }) => {
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async (_event, action) => {
        if (action.a !== 'edit_hour') return { ok: true }
        if (action.title !== title || action.summary !== 'Changed just the summary.') throw new Error('Expected the new note under the same title')
        return new Promise((resolve, reject) => {
          (globalThis as { finishSave?: () => void }).finishSave = () => failure === 'reply' ? resolve({ ok: false, error: 'capture_stopped' }) : reject(new Error('save failed'))
        })
      })
    }, { failure, title: fixtures.hour.open })
    await d.window.getByText(fixtures.hour.open, { exact: true }).click()
    const card = d.window.locator('.session-card')
    await card.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(card.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
    await card.getByLabel('Anything to add?').fill('Changed just the summary.')
    await card.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => d.app.evaluate(() => typeof (globalThis as { finishSave?: () => void }).finishSave)).toBe('function')
    await d.window.keyboard.press('Escape')
    await d.window.mouse.click(5, 300)
    await screen(d.window, 'Settings')
    await d.app.evaluate(() => (globalThis as { finishSave?: () => void }).finishSave!())
    await expect(d.window.getByText(failure === 'reply' ? 'Daylens isn’t recording right now, so that couldn’t be saved. Restart recording and try again.' : 'Couldn’t save the session. Try again.', { exact: true })).toBeVisible()
  } finally {
    await close(d)
  }
})

test('edit a session, find it everywhere, reopen it and undo the edit', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d)
    await screen(d.window, 'Chat')
    await d.window.getByPlaceholder('Ask Daylens').fill('What did I do this afternoon?')
    await d.window.getByRole('main').getByRole('button', { name: 'Send', exact: true }).click()
    await shows(d.window.locator('.ask-exchange'), [fixtures.hour.open])
    await screen(d.window, 'Today')
    await d.window.getByText(fixtures.hour.open, { exact: true }).click()
    const card = d.window.locator('.session-card')
    await card.getByRole('button', { name: 'Edit', exact: true }).click()
    await card.getByLabel('What were you doing?').fill('Planned the bakery deliveries')
    await card.getByLabel('Anything to add?').fill('Agreed the delivery route.')
    await watchToastEntrances(d.window)
    await card.getByRole('button', { name: 'Save', exact: true }).click()
    await shows(card, ['Planned the bakery deliveries', 'Agreed the delivery route.', 'Undo edit'])
    // The Undo toast rises from the session it changed, and only that entrance plays.
    await expect(d.window.locator('.toast', { hasText: 'Session updated' })).toHaveClass(/\brisen\b/)
    expect(await toastEntrances(d.window)).toEqual(['rise'])
    await d.window.screenshot({ path: info.outputPath('edited-session.png'), animations: 'disabled' })
    await d.window.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    await openSearch(d)
    const search = d.window.getByRole('dialog', { name: 'Search' })
    await search.getByRole('textbox').fill('bakery deliveries')
    await shows(search, ['Planned the bakery deliveries'])
    await d.window.keyboard.press('Escape')
    await screen(d.window, 'Chat')
    await expect(d.window.getByText('Your record changed. Ask again.', { exact: false })).toBeVisible()
    await expect(d.window.locator('.ask-exchange').getByText(fixtures.hour.open, { exact: true })).toHaveCount(0)
    await d.window.getByRole('button', { name: 'Try again', exact: true }).click()
    await shows(d.window.locator('.ask-exchange'), ['Planned the bakery deliveries'])
    await d.window.reload()
    await screen(d.window, 'Today')
    await d.window.getByText('Planned the bakery deliveries', { exact: true }).click()
    await card.getByRole('button', { name: 'Undo edit', exact: true }).click()
    await shows(card, [fixtures.hour.open])
    await expect(card.getByRole('button', { name: 'Undo edit' })).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
