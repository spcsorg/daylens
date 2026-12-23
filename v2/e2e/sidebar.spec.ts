// The personal window's frame: four places in the sidebar, which folds to icons and stays folded, and each screen's
// controls in the title bar.
import { expect, test } from '@playwright/test'
import { close, launch, screen, sized, takeErrors } from './daylens.ts'

test('the sidebar has four places, folds to icons and stays folded', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d)
    const { window } = d
    const places = window.getByRole('navigation').getByRole('button')
    await expect(places).toHaveText(['Today', 'Apps', 'Chat3', 'Settings'])
    await expect(window.getByRole('navigation').getByRole('button', { name: 'Chat, 3 waiting on you', exact: true })).toBeVisible()
    const width = () => window.getByRole('navigation').evaluate((nav) => nav.getBoundingClientRect().width)
    expect(await width()).toBe(232)
    await window.screenshot({ path: info.outputPath('sidebar.png'), animations: 'disabled' })

    await window.getByRole('button', { name: 'Hide sidebar', exact: true }).click()
    await expect.poll(width).toBe(56)
    // Folded, every place still opens its screen from its icon.
    await screen(window, 'Apps')
    await expect(window.getByRole('main').getByRole('heading', { level: 1 })).toHaveText('Tuesday, 4 March')
    await window.screenshot({ path: info.outputPath('sidebar-folded.png'), animations: 'disabled' })

    await window.reload()
    await expect(window.getByRole('navigation')).toBeVisible()
    expect(await width()).toBe(56)
    await window.getByRole('button', { name: 'Show sidebar', exact: true }).click()
    await expect.poll(width).toBe(232)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('the toggle shows whether the sidebar is open, and folds it in about 200ms', async () => {
  const d = await launch()
  try {
    await sized(d)
    const { window } = d
    await window.emulateMedia({ reducedMotion: 'no-preference' })
    const pane = () => window.locator('.sidebar-toggle-pane').evaluate((p) => new DOMMatrix(getComputedStyle(p).transform).a)
    const hide = window.getByRole('button', { name: 'Hide sidebar', exact: true })
    await expect(hide).toHaveAttribute('aria-expanded', 'true')
    expect(await pane()).toBe(1)
    expect(await window.getByRole('navigation').evaluate((nav) => getComputedStyle(nav).transitionDuration)).toBe('0.22s, 0.22s')
    await hide.click()
    const show = window.getByRole('button', { name: 'Show sidebar', exact: true })
    await expect(show).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(pane).toBe(0)
    await show.click()
    await expect.poll(pane).toBe(1)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('folded, the pause icon is the Resume button', async () => {
  const d = await launch()
  try {
    await sized(d)
    const { window } = d
    const nav = window.getByRole('navigation')
    await window.evaluate(() => (window as unknown as { daylens: { action(a: { a: 'pause'; until: 'until_resumed' }): Promise<unknown> } }).daylens.action({ a: 'pause', until: 'until_resumed' }))
    await expect(nav.getByText('Paused', { exact: true })).toBeVisible()
    await window.getByRole('button', { name: 'Hide sidebar', exact: true }).click()
    await expect(nav.getByText('Paused', { exact: true })).toBeHidden()
    const resume = nav.getByRole('button', { name: 'Resume', exact: true })
    await expect.poll(() => resume.evaluate((b) => Math.round(b.getBoundingClientRect().width))).toBe(36)
    await resume.click()
    await expect(resume).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('the title bar steps through days and weeks, and Today comes back', async () => {
  const d = await launch()
  try {
    await sized(d)
    const { window } = d
    const title = window.getByRole('main').getByRole('heading', { level: 1 })
    const bar = window.getByRole('banner')
    await bar.getByRole('button', { name: 'Previous day', exact: true }).click()
    await expect(title).toHaveText('Monday, 3 March')
    await bar.getByRole('button', { name: 'Today', exact: true }).click()
    await expect(title).toHaveText('Tuesday, 4 March')
    await expect(bar.getByRole('button', { name: 'Next day', exact: true })).toBeDisabled()
    await bar.getByRole('button', { name: 'Week', exact: true }).click()
    await expect(title).toHaveText('3–9 March')
    await bar.getByRole('button', { name: 'Search', exact: true }).click()
    await expect(window.getByRole('dialog', { name: 'Search' })).toBeVisible()
    // Windows draws its caption buttons over the title bar's right end, so nothing of Daylens may sit under them.
    if (process.platform === 'win32') {
      const under = await window.evaluate(() => {
        const area = (navigator as unknown as { windowControlsOverlay: { getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay.getTitlebarAreaRect()
        return [...document.querySelectorAll('.topbar button')].filter((b) => b.getBoundingClientRect().right > area.right).length
      })
      expect(under).toBe(0)
    }
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
