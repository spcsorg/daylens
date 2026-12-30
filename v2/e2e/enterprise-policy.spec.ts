import { expect, test } from '@playwright/test'
import { close, launch, sized, takeErrors } from './daylens.ts'
import { attach, fakeServices, member, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

test('a firm exclusion is present at first recording and has no personal remove button', async () => {
  const d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await fakeServices(d, false, { ...member, appRules: [{ name: 'Sample vault', from: 1 }] })
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
    await d.window.getByRole('button', { name: member.name + ', account' }).click()
    await d.window.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(d.window.getByRole('tab', { name: 'Recording & privacy' })).toHaveAttribute('aria-selected', 'true')
    const row = d.window.locator('.settings-row').filter({ hasText: 'Sample vault' })
    await expect(row).toContainText('Excluded by your firm')
    await expect(row.getByRole('button')).toHaveCount(0)
    await row.scrollIntoViewIfNeeded()
    await expect.poll(() => service.evaluate((s) => s.reads)).toBeGreaterThan(0)
    await attach(d, 'recording-firm-rule')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
