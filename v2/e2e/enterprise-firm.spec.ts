// The firm's pages inside Daylens: each one opens at once on what the server last said, changes go to the server, and
// nobody is offered a page their rights don't give them.
import { expect, test } from '@playwright/test'
import type { Approvals, MyWeek, Review } from '../app/shared/firm.ts'
import { answers, firmOf } from './firm.ts'
import { close, launch, open, sized, takeErrors, type Daylens } from './daylens.ts'
import { attach, fakeServices, member, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

const PLACES = ['My timesheet', 'Approvals', 'Clients', 'People', 'Reports']
const nav = (d: Daylens) => d.window.getByRole('navigation')
const place = (d: Daylens, name: string) => nav(d).getByRole('button', { name: new RegExp(`^${name}`) })
const main = (d: Daylens) => d.window.getByRole('main')

async function start(role: 'admin' | 'approver' | 'employee', older = false) {
  const d = await launch({}, returning({ sawFirm: true }))
  const service = await fakeServices(d, false, { ...member, role })
  if (!older) await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf(role), answers })
  await sized(d, { width: 1280, height: 680 })
  await signIn(d)
  await expect(place(d, 'Today')).toBeVisible()
  return { d, service }
}

async function done(d: Daylens, service: Awaited<ReturnType<typeof fakeServices>>) {
  expect(takeErrors(d)).toEqual([])
  expect(await service.evaluate((s) => s.opened), 'nothing opens a browser').toEqual([])
}

/** From the click to the frame that shows the page's own content. */
async function click(d: Daylens, name: string, content: string): Promise<number> {
  await d.window.evaluate((content) => {
    performance.clearMeasures('firm')
    addEventListener('click', (event) => {
      const check = () => {
        if (!document.querySelector(content)?.textContent?.trim()) return void requestAnimationFrame(check)
        requestAnimationFrame(() => performance.measure('firm', { start: event.timeStamp }))
      }
      requestAnimationFrame(check)
    }, { once: true, capture: true })
  }, content)
  await place(d, name).click()
  return Math.round(await (await d.window.waitForFunction(() => performance.getEntriesByName('firm')[0]?.duration ?? 0)).jsonValue())
}

test('an admin’s pages open at once while the server takes two seconds, in light and dark', async () => {
  const { d, service } = await start('admin')
  try {
    for (const name of PLACES) await expect(place(d, name)).toBeVisible()
    await expect(place(d, 'Approvals')).toHaveAccessibleName('Approvals, 2 waiting on you')
    const pages = firmOf('admin').pages
    await d.window.waitForFunction((names) => names.every((page) => performance.getEntriesByName(`firm-ready-${page}`).length), pages)
    const ready = await d.window.evaluate((names) => names.map((page) => performance.getEntriesByName(`firm-ready-${page}`)[0]!.startTime), pages)
    console.log('DAYLENS_FIRM_READY_MS ' + Math.round(Math.max(...ready)))
    await service.evaluate((s) => void (s.firmMs = 2000))
    const took: Record<string, number> = {}
    for (const [name, content] of [['My timesheet', '.firm-day'], ['Approvals', '.firm-row'], ['Clients', '.firm-row'], ['People', '.firm-row'], ['Reports', '.firm-stats']] as const) {
      took[name] = await click(d, name, content)
      expect(took[name], name).toBeLessThan(1000)
    }
    console.log('DAYLENS_FIRM_CLICKS ' + JSON.stringify(took))
    await service.evaluate((s) => void (s.firmMs = 0))
    for (const colorScheme of ['light', 'dark'] as const) {
      await d.window.emulateMedia({ colorScheme })
      for (const name of PLACES) {
        await place(d, name).click()
        if (name === 'Approvals') await expect(main(d).getByRole('table')).toBeVisible()
        if (name === 'People') await expect(main(d).getByRole('heading', { name: 'Work' })).toBeVisible()
        await attach(d, `${name.toLowerCase().replace(' ', '-')}-${colorScheme}`)
      }
    }
    await done(d, service)
  } finally {
    await close(d)
  }
})

for (const setup of ['none', 'internal', 'client']) {
  test(`client time without a project is visible with ${setup} assigned`, async () => {
    const d = await launch({}, returning({ sawFirm: true }))
    try {
      const service = await fakeServices(d, false, { ...member, role: 'employee' })
      const week = structuredClone(answers['my-week'] as MyWeek)
      week.lines = []
      week.projects = week.projects.filter(p => setup === 'client' || (setup === 'internal' && !p.billable))
      week.tracked = week.tracked.map(({ date }, i) => ({ date, seconds: i === 1 ? 300 : 0, unassignedSeconds: i === 1 ? 300 : 0, projects: [] }))
      await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers: { 'my-week': week } })
      await sized(d, { width: 1280, height: 680 })
      await signIn(d)
      await place(d, 'My timesheet').click()
      const tuesday = main(d).getByRole('region', { name: 'Tuesday 4 March' })
      await expect(tuesday.getByText('5m without a project')).toBeVisible()
      await expect(tuesday.getByRole('button', { name: /Add entry/ })).toHaveCount(setup === 'none' ? 0 : 1)
      await expect(main(d).getByRole('button', { name: 'Send for approval' })).toHaveCount(0)
      await attach(d, `unassigned-time-${setup}`)
    } finally {
      await close(d)
    }
  })
}

test('an uncached week shows progress during the first read and a retry, then the empty result', async () => {
  const { d, service } = await start('admin')
  try {
    await place(d, 'People').click()
    await expect(main(d).getByRole('heading', { name: 'Work' })).toBeVisible()
    await expect(main(d).getByRole('heading', { name: 'Clients' })).toBeVisible()
    await service.evaluate((s) => {
      s.offline = true
      s.firmMs = 1200
      s.firm!.answers.people = []
    })
    const previous = d.window.getByRole('button', { name: 'Previous week' })
    const progress = main(d).getByRole('status', { name: 'Loading the people' })
    await previous.press('Enter')
    await expect(progress).toBeVisible()
    const retry = main(d).getByRole('button', { name: 'Try again' })
    await expect(retry).toBeVisible()
    await service.evaluate((s) => void (s.offline = false))
    await retry.click()
    await expect(progress).toBeVisible()
    await expect(retry).toHaveCount(0)
    await expect(main(d).getByText('No one has joined yet.')).toBeVisible()
    await done(d, service)
  } finally {
    await close(d)
  }
})

test('an approver can see who still needs to send a week without changing anyone’s hours', async () => {
  const { d, service } = await start('approver')
  try {
    await place(d, 'Approvals').click()
    const filter = main(d).getByRole('group', { name: 'Timesheet status' })
    await filter.getByRole('button', { name: 'With staff' }).click({ timeout: 3000 })
    const rows = main(d).locator('.firm-row')
    await expect(rows).toHaveCount(3)
    for (const name of ['Elif Brandt', 'Dorian Pike', 'Felix Rowe']) await expect(rows.filter({ hasText: name })).toBeVisible()
    await rows.filter({ hasText: 'Felix Rowe' }).click()
    await expect(main(d).getByText(/hasn’t started/)).toBeVisible()
    await expect(main(d).getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
    await filter.getByRole('button', { name: 'To review' }).click()
    await expect(rows).toHaveCount(2)
    await expect(main(d).getByRole('heading', { name: 'Amara Quill' })).toBeVisible()
    await filter.getByRole('button', { name: 'Approved' }).click()
    await expect(rows).toHaveCount(1)
    await expect(main(d).getByRole('heading', { name: 'Cleo Marsh' })).toBeVisible()
    await filter.getByRole('button', { name: 'All' }).click()
    await expect(rows).toHaveCount(6)
    expect(await service.evaluate((s) => s.changes)).toEqual([])
    await done(d, service)
  } finally {
    await close(d)
  }
})

test('a slow approval stays busy when switching status filters', async () => {
  const { d, service } = await start('approver')
  try {
    await place(d, 'Approvals').click()
    const approve = main(d).getByRole('button', { name: 'Approve', exact: true })
    await expect(approve).toBeEnabled()
    await service.evaluate((s) => void (s.firmMs = 2500))
    await approve.click()
    const filter = main(d).getByRole('group', { name: 'Timesheet status' })
    await filter.getByRole('button', { name: 'With staff' }).click()
    await filter.getByRole('button', { name: 'To review' }).click()
    await expect(approve).toBeDisabled({ timeout: 800 })
    await expect(main(d).getByRole('heading', { name: 'Benno Hale' })).toBeVisible({ timeout: 10000 })
    expect(await service.evaluate((s) => s.changes.length)).toBe(1)
  } finally {
    await close(d)
  }
})

test('an approver approves a week, sends one back with a reason, and moves on without the browser', async () => {
  const { d, service } = await start('approver')
  try {
    await expect(place(d, 'Approvals')).toBeVisible()
    for (const name of ['Clients', 'People', 'Reports']) await expect(place(d, name)).toHaveCount(0)
    await place(d, 'Approvals').click()
    await expect(main(d).getByRole('heading', { name: 'Amara Quill' })).toBeVisible()
    await main(d).getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(d.window.getByText('Approved Amara Quill’s week.')).toBeVisible()
    await main(d).getByRole('button', { name: /^Benno Hale/ }).click()
    // They entered time of their own that stayed on their computer: nothing to question.
    await expect(main(d).getByText(/than Daylens recorded/)).toHaveCount(0)
    await main(d).getByRole('button', { name: 'Send back', exact: true }).click()
    const dialog = d.window.getByRole('dialog', { name: 'Send back' })
    await expect(dialog.getByRole('button', { name: 'Send back' })).toBeDisabled()
    await dialog.getByRole('textbox').fill('Tuesday looks too long.')
    // The updated sheet arrives before the queue, while Send back is still busy.
    await service.evaluate((s) => void (s.holdApprovals = Promise.withResolvers<void>()))
    await dialog.getByRole('button', { name: 'Send back' }).click()
    await expect(main(d).getByText('Tuesday looks too long.')).toBeAttached()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await service.evaluate((s) => s.holdApprovals!.resolve())
    await expect(dialog).toHaveCount(0)
    await expect(main(d).getByText('Tuesday looks too long.')).toBeVisible()
    await expect(place(d, 'Approvals')).toHaveAccessibleName('Approvals')
    expect(await service.evaluate((s) => s.changes)).toEqual([
      { change: 'approve', body: { sheets: [{ id: 'sheet-p1', version: 3 }] } },
      { change: 'send-back', body: { sheet: { id: 'sheet-p2', version: 3 }, comment: 'Tuesday looks too long.' } },
    ])
    // Only an owner or admin reopens a week.
    await main(d).getByRole('button', { name: /^Cleo Marsh/ }).click()
    await expect(main(d).getByText(/^Approved by you/)).toBeVisible()
    await expect(main(d).getByRole('button', { name: 'Reopen' })).toHaveCount(0)
    await done(d, service)
  } finally {
    await close(d)
  }
})

for (const queueFirst of [true, false]) test(`a refused send-back keeps the note but cannot retry it on a resubmission (queue first: ${queueFirst})`, async () => {
  const { d, service } = await start('approver')
  try {
    await place(d, 'Approvals').click()
    await main(d).getByRole('button', { name: 'Send back' }).click()
    const dialog = d.window.getByRole('dialog', { name: 'Send back' })
    await dialog.getByRole('textbox').fill('Check Tuesday.')
    await service.evaluate((s, first) => {
      const answers = s.firm!.answers
      const review = answers['approval sheet-p1'] as Review
      review.version += 4
      review.rows[1]!.descriptions = ['Corrected Tuesday']
      const queue = answers.approvals as Approvals
      queue.people.find((p) => p.sheet?.id === review.id)!.hours = 99
      if (first) {
        queue.people.find((p) => p.sheet?.id === review.id)!.sheet!.version = review.version
        s.holdReview = Promise.withResolvers<void>()
      }
      s.refuse = 'The week changed.'
    }, queueFirst)
    const submit = dialog.getByRole('button', { name: 'Send back' })
    await submit.click()
    if (queueFirst) {
      await expect(main(d).getByRole('button', { name: /^Amara Quill.*99h/ })).toBeVisible()
      await expect(dialog.getByRole('textbox')).toHaveValue('Check Tuesday.')
      await service.evaluate((s) => s.holdReview!.resolve())
    }
    await expect(main(d).getByText('Corrected Tuesday')).toBeAttached()
    if (!queueFirst) await expect(main(d).getByText(/99h entered/)).toHaveCount(0)
    await service.evaluate((s) => void (s.refuse = null))
    await expect(dialog.getByRole('alert')).toHaveText('This week changed. Cancel and check it again.')
    await expect(dialog.getByRole('textbox')).toHaveValue('Check Tuesday.')
    await expect(submit).toBeDisabled()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await main(d).getByRole('button', { name: 'Send back' }).click()
    await dialog.getByRole('textbox').fill('Check Friday.')
    await submit.click()
    await expect(dialog).toHaveCount(0)
    expect(await service.evaluate((s) => s.changes)).toEqual([
      { change: 'send-back', body: { sheet: { id: 'sheet-p1', version: 7 }, comment: 'Check Friday.' } },
    ])
  } finally {
    await close(d)
  }
})

test('someone fills in their week, keeps it while they look elsewhere, and sends it', async () => {
  const { d, service } = await start('employee')
  try {
    for (const name of PLACES.slice(1)) await expect(place(d, name)).toHaveCount(0)
    await place(d, 'My timesheet').click()
    // Six minutes round to no quarter hour. A project they no longer have isn't theirs to enter.
    await expect(main(d).getByRole('region', { name: 'Monday 3 March' }).getByText(/^Not entered:/)).toHaveText(/^Not entered: 6m for Larkspur Foods · [^,]+$/)
    const tuesday = main(d).getByRole('region', { name: 'Tuesday 4 March' })
    await tuesday.getByRole('spinbutton').fill('6.5')
    const wednesday = main(d).getByRole('region', { name: 'Wednesday 5 March' })
    await wednesday.getByRole('button', { name: 'Add an entry on Wednesday 5 March' }).click()
    await main(d).getByRole('button', { name: 'Send for approval' }).click()
    await expect(d.window.getByText('Every entry needs a project and its time, in quarter hours.')).toBeVisible()
    expect(await service.evaluate((s) => s.changes)).toEqual([])
    await wednesday.getByRole('button', { name: /^Project for entry 1/ }).click()
    await d.window.getByRole('menuitem', { name: 'Payroll' }).click()
    await wednesday.getByRole('spinbutton').fill('2')
    await attach(d, 'my-timesheet-unsaved')
    await place(d, 'Today').click()
    await place(d, 'My timesheet').click()
    await expect(main(d).getByText('Not saved yet')).toBeVisible()
    await expect(tuesday.getByRole('spinbutton')).toHaveValue('6.5')
    await main(d).getByRole('button', { name: 'Send for approval' }).click()
    await expect(main(d).getByText('Waiting for approval')).toBeVisible()
    await expect(main(d).getByRole('spinbutton')).toHaveCount(0)
    const [sent, ...more] = await service.evaluate((s) => s.changes)
    expect(more).toEqual([])
    expect(sent).toMatchObject({ change: 'my-week', body: { weekStart: '2031-03-03', version: 0, submit: true } })
    expect((sent!.body as { lines: unknown[] }).lines).toContainEqual({ date: '2031-03-05', projectId: 'kestrel-payroll', hours: 2, description: '' })
    await done(d, service)
  } finally {
    await close(d)
  }
})

test('a week never goes without recorded work they haven’t seen', async () => {
  const d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await fakeServices(d, false, { ...member, role: 'employee' })
    const week = structuredClone(answers['my-week'] as MyWeek)
    const [monday, tuesday, wednesday] = week.tracked.map((t) => t.date) as [string, string, string]
    const larkspur = week.projects.find((p) => p.id === 'larkspur-audit')!
    week.projects = week.projects.map((p) => ({ ...p, clientId: p.clientName }))
    week.version = 1
    week.lines = [{ date: monday, projectId: 'harbor-books', hours: 5, description: 'February close' }]
    week.tracked = week.tracked.map(({ date }) => {
      const on = date === monday ? { 'harbor-books': 5 } : date === tuesday ? { 'harbor-books': 3 } : {}
      const open = date === wednesday ? 4 : 0
      return { date, seconds: (Object.values(on).reduce((n, h) => n + h, 0) + open) * 3600, unassignedSeconds: open * 3600, projects: Object.entries(on).map(([projectId, h]) => ({ projectId, seconds: h * 3600 })) }
    })
    week.clientTime = [{ date: wednesday, clientId: larkspur.clientName, clientName: larkspur.clientName, seconds: 4 * 3600 }]
    await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers: { 'my-week': week } })
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
    await place(d, 'My timesheet').click()
    const send = main(d).getByRole('button', { name: 'Send for approval' })
    await send.click()
    await expect(d.window.getByText('Every entry needs a project and its time, in quarter hours.')).toBeVisible()
    await expect(main(d).getByRole('region', { name: 'Tuesday 4 March' }).getByRole('spinbutton')).toHaveValue('3')
    const open = main(d).getByRole('region', { name: 'Wednesday 5 March' })
    await expect(open.getByRole('spinbutton')).toHaveValue('4')
    await expect(open.getByRole('button', { name: /^Project for entry 1/ })).toHaveText(`${larkspur.clientName} · Choose a project`)
    await attach(d, 'left-out-brought-out')
    await send.click()
    expect(await service.evaluate((s) => s.changes), 'still to choose').toEqual([])
    await open.getByRole('button', { name: /^Project for entry 1/ }).click()
    await expect(d.window.getByRole('menu', { name: 'Projects' }).getByRole('group').first()).toHaveAccessibleName(larkspur.clientName)
    await attach(d, 'left-out-their-client-first')
    await d.window.getByRole('menuitem', { name: larkspur.name }).first().click()
    await main(d).getByRole('button', { name: 'Remove entry 1 on Tuesday 4 March' }).click()
    await send.click()
    await expect(main(d).getByText('Waiting for approval')).toBeVisible()
    const sent = await service.evaluate((s) => s.changes)
    expect(sent).toHaveLength(1)
    expect((sent[0]!.body as { lines: unknown[] }).lines).toEqual([week.lines[0], { date: wednesday, projectId: 'larkspur-audit', hours: 4, description: '' }])
    await done(d, service)
  } finally {
    await close(d)
  }
})

test('work after a saved week is still asked about when Daylens has been closed in between', async () => {
  const first = await launch({}, returning({ sawFirm: true }))
  let again: Daylens | undefined
  try {
    const week = structuredClone(answers['my-week'] as MyWeek)
    const day = week.tracked[0]!.date
    const recorded = (hours: number) => week.tracked.map(({ date }) => ({ date, seconds: date === day ? hours * 3600 : 0, unassignedSeconds: 0, projects: date === day ? [{ projectId: 'harbor-books', seconds: hours * 3600 }] : [] }))
    week.lines = [{ date: day, projectId: 'harbor-books', hours: 1, description: 'Monthly books' }]
    week.tracked = recorded(1)
    const enter = async (d: Daylens) => {
      const service = await fakeServices(d, false, { ...member, role: 'employee' })
      await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers: { 'my-week': week } })
      await signIn(d)
      await place(d, 'My timesheet').click()
      return main(d).getByRole('region', { name: 'Monday 3 March' })
    }
    const before = await enter(first)
    await before.getByRole('textbox').fill('February close')
    await main(first).getByRole('button', { name: 'Save', exact: true }).click()
    await expect(main(first).getByText('Not saved yet')).toHaveCount(0)
    Object.assign(week, { version: 1, tracked: recorded(4), lines: [{ ...week.lines[0]!, description: 'February close' }] })
    await first.app.close()
    again = await open(first.world)
    const monday = await enter(again)
    await main(again).getByRole('button', { name: 'Send for approval' }).click()
    await expect(again.window.getByText('There’s more work for this week. Check it, then send.')).toBeVisible()
    await expect(monday.getByRole('spinbutton')).toHaveValue('4')
    await expect(monday.getByRole('textbox')).toHaveValue('February close')
  } finally {
    await close(again ?? first)
  }
})

test('a long list of projects is found by client or project, with its whole names', async () => {
  const d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await fakeServices(d, false, { ...member, role: 'employee' })
    const week = structuredClone(answers['my-week'] as MyWeek)
    const dates = week.projects[0]!.dates
    const long = (n: number) => `Value Added Tax compliance, Withholding tax compliance + ${n} more · S0033${n}`
    week.projects = [
      ...Array.from({ length: 65 }, (_, i) => ({ id: 'c' + i, name: `Statutory audit, Company secretarial + 2 more · S009${i + 10}`, clientId: 'client' + i, clientName: `Example Trading ${i + 1}`, billable: true, dates })),
      { id: 'renamed', name: 'Accounting and Bookkeeping · S00119', otherName: 'S00119 - BSS Projects', clientId: 'old', clientName: 'Fernhill Dairy', billable: true, dates },
      ...[2, 3, 4].map((n) => ({ id: 'same' + n, name: long(n), clientId: 'same', clientName: 'Meadow Ridge Holdings', billable: true, dates })),
    ]
    week.lines = [{ date: dates[0]!, projectId: 'same3', hours: 2, description: 'Returns' }]
    week.tracked = week.tracked.map(({ date }) => ({ date, seconds: 0, unassignedSeconds: 0, projects: [] }))
    await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers: { 'my-week': week } })
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
    await place(d, 'My timesheet').click()
    const box = main(d).getByRole('button', { name: /^Project for entry 1/ })
    const whole = (el: Element) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight
    await expect(box).toHaveText(`Meadow Ridge Holdings · ${long(3)}`)
    expect(await box.locator('.grow').evaluate(whole)).toBe(true)
    await box.click()
    const menu = d.window.getByRole('menu', { name: 'Projects' })
    await expect(menu.getByRole('menuitem')).toHaveCount(68)
    await d.window.keyboard.type('mead 334')
    await expect(menu.getByRole('menuitem')).toHaveText([long(4)])
    expect(await menu.getByRole('menuitem').evaluate(whole)).toBe(true)
    await d.window.getByRole('searchbox').fill('withholding')
    await expect(menu.getByRole('menuitem')).toHaveCount(2)
    await attach(d, 'long-project-names')
    for (const old of ['S00119', 'bss projects']) {
      await d.window.getByRole('searchbox').fill(old)
      await expect(menu.getByRole('menuitem')).toHaveText(['Accounting and Bookkeeping · S00119'])
    }
    await d.window.getByRole('searchbox').fill('nobody')
    await expect(menu.getByText('No projects match your search.')).toBeVisible()
    await d.window.getByRole('searchbox').fill('334')
    await menu.getByRole('menuitem').click()
    await expect(box).toHaveText(`Meadow Ridge Holdings · ${long(4)}`)
    await attach(d, 'long-project-chosen')
    await done(d, service)
  } finally {
    await close(d)
  }
})

test('a week with nothing but time without a project can still be sent', async () => {
  const d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await fakeServices(d, false, { ...member, role: 'employee' })
    const week = structuredClone(answers['my-week'] as MyWeek)
    const larkspur = week.projects.find((p) => p.id === 'larkspur-audit')!
    week.projects = week.projects.map((p) => ({ ...p, clientId: p.clientName }))
    week.lines = []
    week.tracked = week.tracked.map(({ date }, i) => ({ date, seconds: i ? 0 : 7200, unassignedSeconds: i ? 0 : 7200, projects: [] }))
    week.clientTime = [{ date: week.tracked[0]!.date, clientId: larkspur.clientName, clientName: larkspur.clientName, seconds: 7200 }]
    await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers: { 'my-week': week } })
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
    await place(d, 'My timesheet').click()
    const monday = main(d).getByRole('region', { name: 'Monday 3 March' })
    const send = main(d).getByRole('button', { name: 'Send for approval' })
    await send.click()
    await expect(monday.getByRole('spinbutton')).toHaveValue('2')
    await monday.getByRole('button', { name: /^Project for entry 1/ }).click()
    await d.window.getByRole('menuitem', { name: larkspur.name }).first().click()
    await send.click()
    await expect(main(d).getByText('Waiting for approval')).toBeVisible()
    expect((await service.evaluate((s) => s.changes)).map((c) => (c.body as { lines: unknown[] }).lines)).toEqual([[{ date: '2031-03-03', projectId: 'larkspur-audit', hours: 2, description: '' }]])
    await done(d, service)
  } finally {
    await close(d)
  }
})

test('someone with no projects can request one without sending their local work', async () => {
  const { d, service } = await start('employee')
  try {
    await service.evaluate(s => {
      const week = s.firm!.answers['my-week'] as MyWeek
      Object.assign(week, { projectRequest: null, lines: [], projects: [], version: 0 })
    })
    await place(d, 'My timesheet').click()
    const ask = main(d).getByRole('button', { name: 'Request a project' })
    await expect(ask).toBeVisible()
    await attach(d, 'no-projects')
    await ask.click()
    const dialog = d.window.getByRole('dialog', { name: 'Request a project' })
    await expect(dialog.getByRole('button', { name: 'Send request' })).toBeDisabled()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await ask.click()
    await dialog.getByRole('textbox').fill('Quarterly stock count')
    await attach(d, 'request-project')
    await dialog.getByRole('button', { name: 'Send request' }).click()
    await expect(main(d).getByText('Project request with Amara Quill')).toBeVisible()
    expect(await service.evaluate(s => s.changes)).toEqual([{ change: 'request-project', body: { weekStart: '2031-03-03', reason: 'Quarterly stock count' } }])
    await attach(d, 'project-pending')
    await place(d, 'Today').click()
    await service.evaluate(s => { (s.firm!.answers['my-week'] as MyWeek).status = 'approved' })
    await place(d, 'My timesheet').click()
    await expect(main(d).locator('.firm-state')).toContainText('Approved')
    await expect(main(d).getByText('Project request with Amara Quill')).toHaveCount(0)
    await done(d, service)
  } finally {
    await close(d)
  }
})

for (const action of ['forward', 'assign', 'decline'] as const) {
  test(`a lead can ${action} a project request without touching a timesheet`, async () => {
    const { d, service } = await start('approver')
    try {
      await service.evaluate((s, action) => {
        const queue = s.firm!.answers.approvals as Approvals
        queue.projectInbox = {
          requests: [{ id: 'request', weekStart: '2031-03-03', name: 'Cleo Marsh', reason: 'Quarterly stock count', canForward: true }],
          projects: action === 'forward' ? [] : [{ id: 'monthly', client: 'Harbor Studio', name: 'Monthly books' }],
        }
      }, action)
      await place(d, 'Approvals').click()
      const requests = main(d).getByRole('button', { name: 'Project requests · 1' })
      await requests.click()
      const dialog = d.window.getByRole('dialog', { name: 'Project request' })
      await expect(dialog.getByText('Quarterly stock count')).toBeVisible()
      if (action === 'assign') await dialog.getByRole('combobox').selectOption('monthly')
      if (action === 'forward') await expect(dialog.getByRole('combobox')).toHaveCount(0)
      await attach(d, `project-${action}`)
      await dialog.getByRole('button', { name: action === 'forward' ? 'Send to admin' : action === 'assign' ? 'Assign for this week' : 'Decline' }).click()
      await expect(requests).toHaveCount(0)
      expect(await service.evaluate(s => s.changes)).toEqual([{ change: 'review-project', body: { id: 'request', action, ...(action === 'assign' && { projectId: 'monthly' }) } }])
      await done(d, service)
    } finally {
      await close(d)
    }
  })
}

test('a week sent and approved elsewhere shows the firm’s hours without losing local edits', async () => {
  const { d, service } = await start('employee')
  try {
    await place(d, 'My timesheet').click()
    const tuesday = main(d).getByRole('region', { name: 'Tuesday 4 March' })
    await tuesday.getByRole('spinbutton').fill('6.5')
    const refresh = async (status: MyWeek['status']) => {
      await place(d, 'Today').click()
      await service.evaluate((s, status) => {
        const week = s.firm!.answers['my-week'] as MyWeek
        week.version++
        week.status = status
      }, status)
      await place(d, 'My timesheet').click()
    }
    await refresh('submitted')
    await expect(main(d).getByText('Waiting for approval')).toBeVisible()
    await expect(tuesday.getByText('7h 30m', { exact: true })).toBeVisible()
    await refresh('approved')
    const approved = main(d).getByRole('status').filter({ hasText: /^Approved/ })
    await expect(approved.getByRole('button', { name: 'Request a change' })).toBeVisible()
    await expect(main(d).getByText('15h', { exact: true })).toBeVisible()
    await expect(tuesday.getByText('7h 30m', { exact: true })).toBeVisible()
    await refresh('submitted')
    await expect(main(d).getByText('Waiting for approval')).toBeVisible()
    await refresh('rejected')
    await expect(tuesday.getByRole('spinbutton')).toHaveValue('6.5')
    await expect(main(d).locator('.firm-state')).toHaveText('Sent back')
    await service.evaluate(s => { (s.firm!.answers['my-week'] as MyWeek).reviewNote = 'Please check Tuesday.' })
    await refresh('rejected')
    await expect(main(d).locator('.firm-state')).toHaveText('Draft')
    await expect(main(d).locator('.firm-note')).toHaveText('Sent backPlease check Tuesday.')
    await expect(main(d).getByRole('button', { name: 'Send again' })).toBeVisible()
    await expect(main(d).getByText('Not saved yet')).toBeVisible()
    expect(await service.evaluate((s) => s.changes)).toEqual([])
  } finally {
    await close(d)
  }
})

test('changes to a week not saved yet are still there after Daylens closes, however it closes', async () => {
  const { d } = await start('employee')
  let again: Daylens | undefined
  try {
    await place(d, 'My timesheet').click()
    await main(d).getByRole('region', { name: 'Tuesday 4 March' }).getByRole('spinbutton').fill('6.5')
    await expect(main(d).getByText('Not saved yet')).toBeVisible()
    await d.app.close()
    again = await open(d.world)
    const service = await fakeServices(again, false, { ...member, role: 'employee' })
    await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers })
    await signIn(again)
    await place(again, 'My timesheet').click()
    await expect(main(again).getByText('Not saved yet')).toBeVisible()
    const hours = main(again).getByRole('region', { name: 'Tuesday 4 March' }).getByRole('spinbutton')
    await expect(hours).toHaveValue('6.5')
    await main(again).getByRole('button', { name: 'Discard' }).click()
    await expect(hours).toHaveValue('7.5')
    expect(await again.window.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('daylens.timesheets')))).toEqual([])
  } finally {
    await close(again ?? d)
  }
})

test('a slow save goes on while they look elsewhere, and what they change after it is kept', async () => {
  const { d, service } = await start('employee')
  try {
    await place(d, 'My timesheet').click()
    const tuesday = main(d).getByRole('region', { name: 'Tuesday 4 March' })
    await tuesday.getByRole('spinbutton').fill('6.5')
    await service.evaluate((s) => void (s.firmMs = 3000))
    await main(d).getByRole('button', { name: 'Save', exact: true }).click()
    await place(d, 'Today').click()
    await place(d, 'My timesheet').click()
    // Still on its way: nothing can be typed that the answer would then replace.
    await expect(main(d).getByRole('button', { name: 'Send for approval' })).toBeDisabled()
    await expect(main(d).getByRole('spinbutton')).toHaveCount(0)
    await expect(tuesday.getByRole('spinbutton')).toHaveValue('6.5')
    await expect(main(d).getByText('Not saved yet')).toHaveCount(0)
    await service.evaluate((s) => void (s.firmMs = 0))
    await tuesday.getByRole('spinbutton').fill('5')
    await main(d).getByRole('button', { name: 'Save', exact: true }).click()
    await expect(main(d).getByText('Not saved yet')).toHaveCount(0)
    await expect(tuesday.getByRole('spinbutton')).toHaveValue('5')
    const sent = await service.evaluate((s) => s.changes) as { body: { version: number; lines: { date: string; hours: number }[] } }[]
    expect(sent.map(({ body }) => [body.version, body.lines.find((l) => l.date === '2031-03-04')!.hours])).toEqual([[0, 6.5], [1, 5]])
    await done(d, service)
  } finally {
    await close(d)
  }
})

test('a change the firm turns down says why and loses nothing, and a page taken away leaves the sidebar', async () => {
  const { d, service } = await start('admin')
  try {
    await place(d, 'My timesheet').click()
    await main(d).getByRole('spinbutton').first().fill('4')
    await service.evaluate((s) => void (s.refuse = 'This week changed since you opened it. Reload before saving.'))
    await main(d).getByRole('button', { name: 'Save', exact: true }).click()
    await expect(d.window.getByText('This week changed since you opened it. Reload before saving.')).toBeVisible()
    await expect(main(d).getByRole('spinbutton').first()).toHaveValue('4')
    await service.evaluate((s) => {
      s.refuse = null
      s.firm!.firm = { ...s.firm!.firm, pages: ['my-week'], me: null }
      s.closed = ['people']
    })
    await place(d, 'People').click()
    await expect(place(d, 'People')).toHaveCount(0)
    await expect(d.window.getByText('Amara Quill')).toHaveCount(0)
    await expect(place(d, 'Today')).toHaveAttribute('aria-current', 'page')
    await done(d, service)
  } finally {
    await close(d)
  }
})

test('a server from before these pages leaves them out', async () => {
  const { d, service } = await start('admin', true)
  try {
    await expect.poll(() => service.evaluate((s) => s.read)).toContain('')
    for (const name of PLACES) await expect(place(d, name)).toHaveCount(0)
    await done(d, service)
  } finally {
    await close(d)
  }
})

test('a local edit survives a reload and discarding it clears the recovered copy', async () => {
  const { d, service } = await start('employee')
  try {
    await place(d, 'My timesheet').click()
    const hours = main(d).getByRole('region', { name: 'Tuesday 4 March' }).getByRole('spinbutton')
    await hours.fill('6.5')
    await expect(main(d).getByText('Not saved yet')).toBeVisible()
    await d.window.reload()
    await place(d, 'My timesheet').click()
    await expect(hours).toHaveValue('6.5', { timeout: 3000 })
    await main(d).getByRole('button', { name: 'Discard' }).click()
    await d.window.reload()
    await place(d, 'My timesheet').click()
    await expect(hours).toHaveValue('7.5')
    expect(await service.evaluate((s) => s.changes)).toEqual([])
  } finally {
    await close(d)
  }
})

test('weekly hours split across tasks, survive navigation and reach the firm once', async () => {
  const d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await fakeServices(d, false, { ...member, role: 'employee' })
    const week = structuredClone(answers['my-week']) as MyWeek
    week.projects[0]!.tasks = [
      { id: 'invoices', name: 'Check invoices', archived: false },
      { id: 'receipts', name: 'Match receipts', archived: false },
    ]
    await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers: { ...answers, 'my-week': week } })
    await sized(d, { width: 1280, height: 680 })
    await signIn(d)
    await expect(place(d, 'Today')).toBeVisible()
    const took = await click(d, 'My timesheet', '.firm-task')
    console.log('DAYLENS_TASKS_CLICK ' + took)
    const monday = main(d).getByRole('region', { name: 'Monday 3 March' })
    const send = main(d).getByRole('button', { name: 'Send for approval' })
    await send.click()
    await expect(d.window.getByText('Choose a task for each highlighted entry.')).toBeVisible()
    expect(await service.evaluate((s) => s.changes)).toEqual([])
    await monday.getByRole('combobox').selectOption('invoices')
    await monday.getByRole('button', { name: /^Project for entry 1/ }).click()
    await d.window.getByRole('menuitem', { name: 'Monthly books' }).click()
    await expect(monday.getByRole('combobox')).toHaveValue('invoices')
    await monday.getByRole('spinbutton').first().fill('3')
    await monday.getByRole('button', { name: /^Add an entry/ }).click()
    await d.window.getByRole('menuitem', { name: 'Monthly books' }).click()
    const other = monday.getByRole('combobox').last()
    await expect(other).toHaveValue('receipts')
    await expect(other.getByRole('option', { name: 'Check invoices' })).toHaveCount(0)
    await monday.getByRole('spinbutton').last().fill('2')
    await monday.getByRole('textbox').last().fill('Matched expense reports')
    await place(d, 'Today').click()
    await place(d, 'My timesheet').click()
    await expect(other).toHaveValue('receipts')
    await expect(d.window.getByText('Choose a task for each highlighted entry.')).toBeHidden()
    for (const colorScheme of ['light', 'dark'] as const) {
      await d.window.emulateMedia({ colorScheme })
      await attach(d, 'weekly-tasks-' + colorScheme)
    }
    await send.click()
    await expect(main(d).getByText('Waiting for approval')).toBeVisible()
    await expect(monday.getByText(/Monthly books · Check invoices/)).toBeVisible()
    await expect(monday.getByText(/Monthly books · Match receipts/)).toBeVisible()
    await attach(d, 'weekly-tasks-sent')
    const changes = await service.evaluate((s) => s.changes)
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ change: 'my-week', body: { submit: true, lines: expect.arrayContaining([
      expect.objectContaining({ projectId: 'harbor-books', taskId: 'invoices', hours: 3 }),
      expect.objectContaining({ projectId: 'harbor-books', taskId: 'receipts', hours: 2 }),
    ]) } })
    await done(d, service)
  } finally {
    await close(d)
  }
})

for (const setup of ['unassigned', 'assigned', 'saved'] as const) test(`a first week gives the next step for an empty timesheet (${setup})`, async () => {
  const d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await fakeServices(d, false, { ...member, role: 'employee' })
    const week = structuredClone(answers['my-week']) as MyWeek
    week.lines = []
    week.tracked = week.tracked.map(({ date }) => ({ date, seconds: 0, unassignedSeconds: 0 }))
    if (setup === 'unassigned') week.projects = []
    if (setup === 'saved') {
      week.version = 1
      for (const project of week.projects) project.dates = ['2031-03-09']
    }
    await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers: { ...answers, 'my-week': week } })
    await sized(d, { width: 900, height: 600 })
    await signIn(d)
    await expect(place(d, 'My timesheet')).toBeVisible()
    const took = await click(d, 'My timesheet', '.firm-state')
    console.log('DAYLENS_FIRST_WEEK_CLICK ' + took)
    const add = main(d).getByRole('button', { name: /^Add entry on/ })
    const hint = main(d).getByText(/Daylens adds matching client work here/)
    await expect(main(d).getByRole('button', { name: 'Send for approval' })).toHaveCount(0)
    if (setup === 'unassigned') {
      await expect(main(d).getByText('No projects are assigned to you this week. Ask your admin to assign one.')).toBeVisible()
      await expect(main(d).getByRole('button', { name: /^Add/ })).toHaveCount(0)
    } else if (setup === 'saved') {
      await expect(add).toHaveAccessibleName('Add entry on Sunday 9 March')
      await expect(hint).toHaveCount(0)
    } else {
      await expect(hint).toBeVisible()
      await expect(add.first()).toHaveText('Add entry')
    }
    for (const colorScheme of ['light', 'dark'] as const) {
      await d.window.emulateMedia({ colorScheme })
      await attach(d, `first-week-${setup}-${colorScheme}`)
    }
    if (setup === 'assigned') {
      await add.first().click()
      await d.window.getByRole('menuitem', { name: 'Payroll' }).click()
      await expect(hint).toHaveCount(0)
      await expect(main(d).getByRole('spinbutton')).toBeVisible()
      await main(d).getByRole('button', { name: /^Remove entry/ }).click()
      await expect(hint).toBeVisible()
      await expect(main(d).getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
    }
    expect(await service.evaluate((s) => s.changes)).toEqual([])
    await done(d, service)
  } finally {
    await close(d)
  }
})
