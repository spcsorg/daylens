import { test, expect } from '@playwright/test'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { makeWorld } from '../app/tools/world.ts'
import { launch, close, sized, openSearch, takeErrors } from './daylens.ts'
import { switchDir } from './otherDaylens.ts'
import { returning, fakeServices, signIn, attach } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

for (const work of [true, false]) test('reviewing history after switching to ' + (work ? 'Enterprise' : 'Individual'), async () => {
  const d = await launch({ world: 'empty' }, w => {
    const folder = 'a'.repeat(64)
    if (work) { mkdirSync(w.data, { recursive: true }); returning({ sawFirm: true })(w) }
    const source = makeWorld({ now: w.env.DAYLENS_TEST_NOW, zone: w.env.TZ })
    const dest = work ? w.data : path.join(w.shell, 'Enterprise', 'members', folder)
    mkdirSync(path.dirname(dest), { recursive: true })
    renameSync(source.data, dest)
    rmSync(source.root, { recursive: true, force: true, maxRetries: 10 })
    const dir = w.env.DAYLENS_SWITCH_DIR = switchDir(w)
    mkdirSync(dir, { recursive: true })
    const at = Date.parse(w.env.DAYLENS_TEST_NOW!)
    writeFileSync(path.join(dir, 'open.json'), JSON.stringify({ open: work ? 'enterprise' : 'personal', pid: 0, at, bounds: { x: 0, y: 0, width: 1152, height: 720 }, review: work ? 'personal' : folder }))
    const name = work ? 'Daylens.exe' : 'Daylens Enterprise.exe'
    writeFileSync(path.join(dir, name), '')
    writeFileSync(path.join(dir, work ? 'personal.json' : 'enterprise.json'), JSON.stringify({ path: path.join(dir, name) }))
  })
  try {
    if (work) { await fakeServices(d); await signIn(d) }
    await sized(d)
    const dest = work ? 'enterprise' : 'individual'
    const modal = d.window.getByRole('dialog', { name: 'Review history' })
    await expect(modal).toBeVisible()
    await attach(d, dest + '-history')
    await modal.getByRole('button', { name: 'Check history' }).click()
    await expect(modal.getByText(/activity record/)).toBeVisible()
    await attach(d, dest + '-preview')
    await modal.getByRole('button', { name: 'Add history' }).click()
    await expect(modal).toHaveCount(0)
    await expect(d.window.getByText('History added.')).toBeVisible()
    await attach(d, dest + '-added')
    await expect(d.window.getByText('History added.')).toHaveCount(0, { timeout: 9000 })
    await openSearch(d)
    const field = d.window.getByRole('dialog', { name: 'Search' }).getByRole('textbox')
    await field.fill(work ? 'Individual' : 'Enterprise')
    await expect(d.window.getByRole('button', { name: /Switch to/ })).toBeVisible()
    await attach(d, dest + '-command')
    await field.press('Enter')
    await expect(d.window.getByRole('button', { name: 'Review history' })).toBeVisible()
    await attach(d, dest + '-choice')
    await d.window.getByRole('button', { name: 'Cancel' }).click()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
