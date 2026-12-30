import { expect, test } from '@playwright/test'
import { close, launch, sized, takeErrors } from './daylens.ts'
import { fakeClaude } from './fakeClaude.ts'
import { firmOf } from './firm.ts'
import { attach, fakeServices, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

test('Claude setup rechecks policy, retries without recording and never asks for a key', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => {
    w.env.DAYLENS_TEST_WORK_ACCOUNT = '1'
    fakeClaude(w, { signedIn: false })
  })
  try {
    const service = await fakeServices(d)
    const folders = { ai: 'claude', departments: [], clients: [], selected: { departmentId: null, clientIds: [] } }
    await service.evaluate((s, firm) => { s.firm = firm }, { firm: { ...firmOf('employee'), ai: 'claude' as const }, answers: { folders } })
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
    const p = d.window
    const connect = p.getByRole('button', { name: 'Connect Claude Code' })
    const start = p.getByRole('button', { name: 'Start Daylens' })
    await expect(connect).toBeVisible()
    await expect(start).toBeInViewport({ ratio: 1 })
    await attach(d, 'claude-before')
    await service.evaluate((s) => { (s.firm!.answers.folders as { ai: string | null }).ai = null })
    await connect.click()
    await expect(p.getByRole('alert')).toContainText('hasn’t chosen')
    await service.evaluate((s) => { (s.firm!.answers.folders as { ai: string | null }).ai = 'claude' })
    await connect.click()
    await expect(p.getByText('Claude Code is connected')).toBeVisible()
    await expect(p.getByRole('textbox')).toHaveCount(0)
    expect(await service.evaluate((s) => [s.reads, s.asked])).toEqual([0, []])
    await attach(d, 'claude-connected')
    await start.click()
    await p.getByRole('navigation').getByRole('button', { name: /^Chat/ }).click()
    await expect(p.getByRole('textbox', { name: 'Ask anything' })).toBeVisible()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
