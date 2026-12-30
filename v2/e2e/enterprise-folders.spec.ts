import { expect, test } from '@playwright/test'
import { close, launch, sized, takeErrors } from './daylens.ts'
import { firmOf } from './firm.ts'
import { attach, fakeServices, openAccount, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

const folders = {
  departments: [{ id: 'tax', name: 'Tax' }, { id: 'audit', name: 'Audit' }],
  clients: [
    { id: 'birch', name: 'Birch & Finch', code: 'BIR', departments: ['tax'] },
    { id: 'corner', name: 'Corner Café', code: 'CAF', departments: ['audit'] },
    { id: 'elm', name: 'Elm Works', code: 'ELM', departments: ['audit'] },
  ],
  selected: { departmentId: null, clientIds: [] },
}

test('picks only assigned folders, retries a failed save and keeps recording off until Start', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => { w.env.DAYLENS_TEST_WORK_ACCOUNT = '1' })
  try {
    const service = await fakeServices(d)
    await service.evaluate((s, firm) => { s.firm = firm; s.firmMs = 600 }, { firm: firmOf('employee'), answers: { folders } })
    await sized(d, { width: 1280, height: 680 })
    const page = d.window
    await signIn(d)
    await expect(page.getByRole('status')).toContainText('Loading your folders')
    const department = page.getByRole('radio', { name: 'Audit' })
    const client = page.getByRole('checkbox', { name: 'Corner Café' })
    const next = page.getByRole('button', { name: 'Continue', exact: true })
    await department.click()
    await expect(department).toBeChecked()
    await expect(page.getByRole('checkbox').first()).toHaveAccessibleName('Corner Café')
    await client.evaluate((el) => el.addEventListener('click', (e) => {
      requestAnimationFrame(() => requestAnimationFrame(() => performance.measure('pick', { start: e.timeStamp })))
    }, { once: true }))
    await client.click()
    await expect(client).toBeChecked()
    console.log('DAYLENS_FOLDER_PICK_MS', Math.round(await (await page.waitForFunction(() => performance.getEntriesByName('pick')[0]?.duration ?? 0)).jsonValue()))
    await expect(next).toBeInViewport({ ratio: 1 })
    await attach(d, 'folders')
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
    await client.press('Space')
    await expect(client).not.toBeChecked()
    await client.press('Space')
    await expect(client).toBeChecked()
    expect(await client.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
    await attach(d, 'folders-dark')
    await service.evaluate((s) => { s.firmMs = 0; s.offline = true })
    await next.click()
    await expect(page.getByRole('alert')).toContainText('couldn’t save')
    await expect(client).toBeChecked()
    await attach(d, 'folders-offline')
    await service.evaluate((s) => { s.offline = false })
    await next.click()
    const start = page.getByRole('button', { name: 'Start Daylens' })
    await expect(start).toBeVisible()
    expect(await service.evaluate((s) => [s.changes, s.reads, s.accepted])).toEqual([
      [{ change: 'folders', body: { departmentId: 'audit', clientIds: ['corner'] } }], 0, [],
    ])
    expect(await page.evaluate(() => (window as unknown as { daylens: { shell(): Promise<unknown> } }).daylens.shell())).toMatchObject({ capture: 'stopped' })
    await start.click()
    const account = await openAccount(d)
    await account.getByRole('button', { name: 'Edit folders' }).click()
    await expect(client).toBeChecked()
    await attach(d, 'account-folders')
    await page.keyboard.press('Escape')
    await expect(client).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a long list fits a laptop and keeps choices through filtering and assignment changes', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => { w.env.DAYLENS_TEST_WORK_ACCOUNT = '1' })
  try {
    const service = await fakeServices(d, true)
    const clients = Array.from({ length: 200 }, (_, i) => ({ id: String(i), name: 'Workshop ' + (i % 100), code: 'WS' + i, departments: [] }))
    const data = { ...folders, departments: folders.departments.slice(0, 1), clients }
    await service.evaluate((s, firm) => { s.firm = firm }, { firm: firmOf('employee'), answers: { folders: data } })
    await sized(d, { width: 1100, height: 650 })
    const page = d.window
    await signIn(d)
    await expect(page.getByRole('alert')).toContainText('couldn’t load')
    await service.evaluate((s) => { s.offline = false })
    await page.getByRole('button', { name: 'Try again' }).click()
    const search = page.getByRole('searchbox')
    const next = page.getByRole('button', { name: 'Continue', exact: true })
    await expect(page.getByRole('radio')).toBeChecked()
    await attach(d, 'folders-many')
    await expect(next).toBeInViewport({ ratio: 1 })
    await search.fill('Unknown')
    await expect(page.getByRole('status')).toHaveText('No clients match your search.')
    await search.fill('Workshop 99')
    await expect(page.getByRole('checkbox')).toHaveCount(2)
    await page.getByRole('checkbox', { name: 'Workshop 99 · WS199' }).check()
    await search.fill('WS7')
    await page.getByRole('checkbox', { name: 'Workshop 7 · WS7', exact: true }).check()
    await service.evaluate((s, data) => {
      s.refuse = 'Your assignments changed. Refresh your folders and try again.'
      s.firm!.answers.folders = data
    }, { ...data, clients: clients.slice(0, 100) })
    await next.click()
    await expect(page.getByRole('alert')).toContainText('assignments changed')
    await service.evaluate((s) => { s.refuse = null })
    await page.getByRole('button', { name: 'Refresh' }).click()
    await search.fill('WS7')
    await expect(page.getByRole('checkbox', { name: 'Workshop 7', exact: true })).toBeChecked()
    await next.click()
    await expect(page.getByRole('button', { name: 'Start Daylens' })).toBeVisible()
    expect(await service.evaluate((s) => s.changes)).toEqual([{ change: 'folders', body: { departmentId: 'tax', clientIds: ['7'] } }])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
