// Adding the firm's Daylens to a person's own Claude: one button in Account, then Claude's page in the browser.
import { expect, test } from '@playwright/test'
import { close, launch, sized, takeErrors } from './daylens.ts'
import { answers, firmOf } from './firm.ts'
import { attach, fakeServices, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

test('Account connects Claude in the browser, and says so once it is', async () => {
  const url = 'https://claude.ai/customize/connectors?connectorName=Daylens'
  const d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await fakeServices(d)
    const firm = (connected: boolean) => service.evaluate((s, firm) => void (s.firm = firm), { firm: { ...firmOf('employee'), claude: { url, connected } }, answers })
    await firm(false)
    await sized(d, { width: 1093, height: 576 })
    await signIn(d)
    const account = async () => {
      await d.window.getByRole('navigation').getByRole('button', { name: /, account$/ }).click()
      await d.window.getByRole('menuitem', { name: 'What Example Firm sees' }).click()
    }
    await account()
    const row = d.window.locator('.settings-row').filter({ has: d.window.locator('.settings-row-label', { hasText: /^Claude$/ }) })
    await expect(row).toBeVisible()
    await attach(d, 'claude-connect')
    await row.getByRole('button', { name: 'Connect' }).click()
    await expect.poll(() => service.evaluate((s) => s.opened)).toContain(url)

    await firm(true)
    await d.window.reload()
    await account()
    await expect(row).toContainText('Connected')
    await expect(row.getByRole('button')).toHaveCount(0)
    await attach(d, 'claude-connected')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
