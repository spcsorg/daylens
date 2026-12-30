import { expect, test } from '@playwright/test'
import type { ShellState } from '../app/shared/types.ts'
import { close, launch, sized, takeErrors } from './daylens.ts'
import { attach, fakeServices, member } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

test('a browser sign-in can be cancelled, then returns directly to the welcome with recording off', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => { w.env.DAYLENS_TEST_WORK_ACCOUNT = '1' })
  try {
    const service = await fakeServices(d)
    const page = d.window
    const shell = () => page.evaluate(() => (window as unknown as { daylens: { shell(): Promise<ShellState> } }).daylens.shell())
    await sized(d, { width: 1280, height: 680 })
    const browser = page.getByRole('button', { name: 'Sign in with your browser' })
    await expect(browser).toBeVisible()
    await attach(d, 'browser-sign-in')
    await browser.click()
    await expect.poll(() => service.evaluate((s) => s.opened.length)).toBe(1)
    await expect(page.getByRole('heading', { name: 'Check your browser' })).toBeVisible()
    await attach(d, 'browser-waiting')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(browser).toBeEnabled()
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(await shell()).toMatchObject({ capture: 'stopped', workAccount: { member: null } })

    await browser.click()
    await expect.poll(() => service.evaluate((s) => s.opened.length)).toBe(2)
    const opened = await service.evaluate((s) => s.opened)
    expect(opened[0]).not.toBe(opened[1])
    const { origin, pathname, searchParams } = new URL(opened[1]!)
    expect(origin + pathname).toBe('https://work.example.com/sign-in/desktop')
    const back = new URL('http://127.0.0.1:' + searchParams.get('port') + '/sign-in')
    back.searchParams.set('code', 'x'.repeat(43))
    expect((await fetch(back)).status).toBe(404)
    back.searchParams.set('state', searchParams.get('state')!)
    const returned = await d.app.evaluateHandle(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!
      let minimized = true
      const original = win.isMinimized.bind(win)
      const restore = win.restore.bind(win)
      win.isMinimized = () => minimized
      win.restore = () => {
        minimized = false
        win.isMinimized = original
        win.restore = restore
      }
      return () => !minimized
    })
    const result = await fetch(back)
    expect(result.status).toBe(200)
    const confirmation = await result.text()
    expect(confirmation).not.toContain('x'.repeat(43))
    expect(confirmation).toContain('You can close this tab')
    await expect.poll(() => returned.evaluate(check => check())).toBe(true)
    await expect.poll(shell).toMatchObject({ capture: 'stopped', helper: { running: false }, workAccount: { member } })
    await expect(page.getByRole('heading', { name: 'Welcome, Example' })).toBeVisible()
    expect(await service.evaluate((s) => s.reads)).toBe(0)
    expect(JSON.stringify(await shell()) + await page.content()).not.toMatch(/fixture-(client|session)-token|fixture-sign-in-ticket/)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
