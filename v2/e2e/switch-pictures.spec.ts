import { expect, test } from '@playwright/test'
import { close, launch, openSearch, sized, type Daylens } from './daylens.ts'
import { installOther } from './otherDaylens.ts'
import { attach, fakeServices, member, returning } from './work.ts'

const WORK = process.env.VITE_DAYLENS_ENTERPRISE === '1'
const size = { width: 1280, height: 680 }
const lio = { ...member, name: 'Lio Hart', email: 'lio@example.com', orgName: 'Lake & Linden' }
async function both(d: Daylens, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await d.window.emulateMedia({ colorScheme })
    await d.window.waitForTimeout(600)
    await attach(d, name + '-' + colorScheme)
  }
}

test('from personal Daylens', async () => {
  test.skip(WORK)
  const d = await launch({}, (w) => installOther(w, 'enterprise'))
  try {
    await sized(d, size)
    await openSearch(d)
    const field = d.window.getByRole('dialog', { name: 'Search' }).getByRole('textbox')
    await field.fill('Enterprise')
    for (let i = 0; i < 3; i++) await field.press('Enter')
    await both(d, '1-search')
  } finally { await close(d) }
})

test('from Enterprise', async () => {
  test.skip(!WORK)
  const d = await launch({}, (w) => { returning({ sawFirm: true })(w); installOther(w, 'personal') })
  try {
    await fakeServices(d, false, lio)
    await sized(d, size)
    await expect(d.window.getByRole('button', { name: 'Open personal Daylens' })).toBeVisible()
    await both(d, '2-sign-in')
    await sized(d, { width: 880, height: 560 })
    await both(d, '3-sign-in-smallest')
    await sized(d, size)
    await d.window.getByRole('textbox', { name: 'Work email' }).fill(lio.email)
    await d.window.getByRole('button', { name: 'Continue', exact: true }).click()
    await d.window.locator('input[autocomplete="one-time-code"]').fill('424242')
    await d.window.getByRole('navigation').getByRole('button', { name: /, account$/ }).click()
    await expect(d.window.getByRole('menuitem', { name: 'Open personal Daylens' })).toBeVisible()
    await both(d, '4-menu')
  } finally { await close(d) }
})
