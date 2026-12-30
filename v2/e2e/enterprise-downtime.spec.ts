import { test, expect } from '@playwright/test'
import { Store } from '../capture/store.ts'
import { close, launch, sized, takeErrors } from './daylens.ts'
import { attach } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

test('a long stop explains a missed Sunday and can be dismissed on Today', async () => {
  const d = await launch({}, (world) => {
    const store = new Store(world.data)
    try {
      const now = Date.parse(world.env.DAYLENS_TEST_NOW!)
      store.database.prepare(`INSERT INTO capture_gaps(reason,scope,start_wall_ms,end_wall_ms,detail)
        VALUES('service_down','all',?,?,'{"clean_stop":true}')`).run(now - 70 * 3_600_000, now - 34 * 3_600_000)
    } finally {
      store.close()
    }
  })
  try {
    await sized(d)
    const p = d.window
    const notice = p.getByText(/^Daylens wasn’t running from/)
    await expect(notice).toBeVisible()
    if (process.platform === 'linux') await expect(p.getByRole('button', { name: 'Open at login' })).toHaveCount(0)
    await attach(d, 'long-stop')
    await p.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await expect(notice).toHaveCount(0)
    await p.reload()
    await p.getByRole('button', { name: 'Pick a day' }).click()
    await p.getByRole('button', { name: /^2031-03-02/ }).click()
    await expect(p.getByText('Daylens wasn’t running', { exact: true })).toBeVisible()
    await attach(d, 'missed-day')
    await p.getByRole('button', { name: 'Today', exact: true }).last().click()
    await expect(p.getByRole('heading', { name: 'Tuesday, 4 March' })).toBeVisible()
    await expect(notice).toHaveCount(0)
    await attach(d, 'dismissed')
    expect(takeErrors(d)).toEqual([])
  } finally { await close(d) }
})
