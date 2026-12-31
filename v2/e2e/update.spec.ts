// An update inside the app: what it says while it looks, downloads and fails, and the person choosing when to restart.
import { expect, test } from '@playwright/test'
import type { UpdateView } from '../app/shared/update.ts'
import { close, launch, openSettings, openSearch, sized, takeErrors, type Daylens } from './daylens.ts'

// Runs from source never update, so main tells the window how one is going, as a release build would.
async function update(d: Daylens, view: UpdateView) {
  const shell = await d.window.evaluate(() => (window as unknown as { daylens: { shell(): Promise<object> } }).daylens.shell())
  await d.app.evaluate(({ BrowserWindow }, state) => BrowserWindow.getAllWindows()[0]!.webContents.send('shell', state), { ...shell, version: '2.0.0-beta.4', update: view })
}

const ready: UpdateView & { notes: string[] } = { state: 'ready', version: '2.0.0-beta.5', notes: ['Approvals are easier to read on a laptop.', 'Your week opens where you left it.'] }

test('an update says what’s new once, waits for Later, and is in Settings until it goes in', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d, { width: 1093, height: 576 })
    const { window } = d
    const dialog = window.getByRole('dialog', { name: /2\.0 beta 5 is ready$/ })
    // Never over something else the person is doing.
    await openSearch(d)
    await update(d, ready)
    await window.waitForTimeout(1500)
    await expect(dialog).toHaveCount(0)
    await window.keyboard.press('Escape')
    // The app says how it is whenever the recorder changes, and from source that has no update in it.
    const comes = () => expect.poll(async () => {
      if (!await dialog.count()) await update(d, ready)
      return dialog.count()
    }, { intervals: [1500] }).toBe(1)
    await comes()
    await expect(dialog.getByRole('listitem')).toHaveText(ready.notes)
    await expect(dialog.getByRole('button', { name: 'Later' })).toBeFocused()
    // Tab goes round the two buttons and never behind them.
    for (let i = 0; i < 4; i++) {
      await window.keyboard.press('Tab')
      expect(await window.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('[role="dialog"]'))).toBe(true)
    }
    for (const colorScheme of ['light', 'dark'] as const) {
      await window.emulateMedia({ colorScheme })
      await window.screenshot({ path: info.outputPath(`update-${colorScheme}.png`), animations: 'disabled' })
    }
    // Search opens over it, takes the keys, and leaves it as it was.
    await openSearch(d)
    await window.keyboard.type('invoice')
    await expect(window.getByRole('textbox', { name: 'Search everything you saw' })).toHaveValue('invoice')
    await window.keyboard.press('Escape')
    await expect(window.getByRole('dialog', { name: 'Search' })).toHaveCount(0)
    await comes()
    await dialog.getByRole('button', { name: 'Later' }).click()
    await expect(dialog).toHaveCount(0)
    await window.reload()
    await expect(window.getByRole('navigation')).toBeVisible()
    await update(d, ready)
    await window.waitForTimeout(1500)
    await expect(dialog).toHaveCount(0)

    await openSettings(window)
    await window.getByRole('tab', { name: 'General' }).click()
    await update(d, ready)
    const main = window.getByRole('main')
    await expect(main.getByText('2.0 beta 5 is ready')).toBeVisible()
    await main.getByRole('button', { name: 'Update…' }).click()
    await expect(dialog).toBeVisible()
    await window.keyboard.press('Escape')
    await d.app.evaluate(({ shell }) => { shell.openExternal = async (url) => void Object.assign(globalThis, { e2eMail: url }) })
    await main.getByRole('button', { name: 'Report a problem' }).click()
    const mail = () => d.app.evaluate(() => (globalThis as { e2eMail?: string }).e2eMail ?? '')
    await expect.poll(mail).toMatch(/^mailto:/)
    expect(new URL(await mail()).searchParams.get('body')!.trim()).toMatch(/^Daylens \d[\w. ]*, (Windows|macOS|Linux) \d\S*$/)
    const says: [UpdateView, string, string | null][] = [
      [{ state: 'idle' }, 'Daylens', 'Check for updates'],
      [{ state: 'current' }, 'Up to date', 'Check for updates'],
      [{ state: 'downloading', version: '2.0.0-beta.5', percent: 45 }, 'Downloading 2.0 beta 5 · 45%', null],
      [{ state: 'failed', failed: 'check' }, 'Couldn’t check for updates. Daylens will try again.', 'Try again'],
      [{ state: 'failed', failed: 'download' }, 'The download stopped. Daylens will carry on with it.', 'Try again'],
      [{ state: 'failed', failed: 'space' }, 'There isn’t enough space on this computer for the update.', 'Try again'],
    ]
    for (const [view, text, button] of says) {
      await update(d, view)
      await expect(main.getByText(text).first()).toBeVisible()
      if (button) await expect(main.getByRole('button', { name: button })).toBeEnabled()
      else await expect(main.getByRole('button', { name: /updates|again|Update/ })).toHaveCount(0)
      await window.screenshot({ path: info.outputPath(`settings-${view.state}-${view.failed ?? ''}.png`), animations: 'disabled' })
    }
    await expect(main.getByText(/^Daylens (Enterprise )?2\.0 beta 4$/)).toBeVisible()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
