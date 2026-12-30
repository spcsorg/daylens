import { expect, test } from '@playwright/test'
import type { Approvals, MyWeek, Review } from '../app/shared/firm.ts'
import { answers, firmOf } from './firm.ts'
import { close, launch, sized, takeErrors } from './daylens.ts'
import { attach, fakeServices, member, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

const reason = 'Move the stock count to the right project.'

test('an employee can ask for a correction and retry offline without losing the message', async () => {
  const d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await fakeServices(d, false, { ...member, role: 'employee' })
    const week = { ...answers['my-week'] as MyWeek, status: 'submitted', version: 2 }
    await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers: { 'my-week': week } })
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
    await d.window.getByRole('navigation').getByRole('button', { name: 'My timesheet' }).click()
    await d.window.getByRole('button', { name: 'Request a change' }).click()
    const send = d.window.getByRole('button', { name: 'Send request' })
    const note = d.window.getByRole('textbox', { name: 'What needs to change' })
    await expect(send).toBeDisabled()
    await note.fill(reason)
    await attach(d, 'request-change')
    await service.evaluate((s) => void (s.offline = true))
    await send.click()
    await expect(d.window.getByRole('dialog').getByRole('alert')).toBeVisible()
    await expect(note).toHaveValue(reason)
    await attach(d, 'request-offline')
    await service.evaluate((s) => void (s.offline = false))
    await send.click()
    await expect(d.window.getByText('Change requested')).toBeVisible()
    await expect(d.window.getByText(reason)).toBeVisible()
    await expect(d.window.getByRole('button', { name: 'Request a change' })).toHaveCount(0)
    await attach(d, 'request-sent')
    expect(await service.evaluate((s) => s.changes.at(-1))).toEqual({ change: 'request-change', body: { weekStart: week.weekStart, version: week.version, reason } })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a reviewer sees the correction and cannot accidentally approve the week', async () => {
  const d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await fakeServices(d, false, { ...member, role: 'admin' })
    const data = structuredClone(answers)
    const row = (data.approvals as Approvals).people[0]!
    row.changeRequested = true
    const review = data['approval ' + row.sheet!.id] as Review
    review.changeRequest = reason
    await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('admin'), answers: data })
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
    await d.window.getByRole('navigation').getByRole('button', { name: /^Approvals/ }).click()
    await expect(d.window.getByText(reason)).toBeVisible()
    await expect(d.window.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled()
    await expect(d.window.getByRole('button', { name: 'Send back' })).toBeEnabled()
    await attach(d, 'request-review')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
