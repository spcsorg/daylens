import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as ipc from '../../app/main/ipc/firm.ts'
import type { Ctx } from '../../app/main/ipc/context.ts'
import type { MyWeek, WeekLine } from '../../app/shared/firm.ts'

// The store asks window.daylens; each question waits here until the test answers it.
type Asked = { a: string; page?: string; query?: Record<string, string>; body?: { version: number; lines: WeekLine[] }; answer: (r: object) => void }
let asked: Asked[] = []
Object.assign(globalThis, { window: { daylens: { action: (a: Asked) => new Promise((answer) => asked.push({ ...a, answer })) } } })
const firm = await import('../../app/renderer/src/lib/firm.ts')
const { bring, bringOut, edit, remove, save, sendable, stateOf } = await import('../../app/renderer/src/screens/firm/week.ts')

const tick = () => new Promise((resolve) => setImmediate(resolve))
const next = async (page?: string) => {
  await tick()
  const at = asked.findIndex((a) => a.page === page)
  assert.notEqual(at, -1, `nothing asked for ${page}`)
  return asked.splice(at, 1)[0]!
}
const line = (hours: number): WeekLine => ({ date: '2031-03-03', projectId: 'p', hours, description: '' })
const week = (version: number, hours: number) => ({ weekStart: '2031-03-03', version, lines: [line(hours)] }) as MyWeek

test('a week being saved can’t be changed until the saved one is shown, and later changes are to that one', async () => {
  firm.prepare('my-week')
  ;(await next('my-week')).answer({ ok: true, result: { data: week(0, 1) } })
  await tick()
  edit(week(0, 1), [line(2)])
  const saved = save(week(0, 1), false)
  const sent = await next()
  assert.deepEqual([sent.a, sent.body!.version, sent.body!.lines], ['firm_change', 0, [line(2)]])
  assert.equal(stateOf('2031-03-03').busy, 'save')
  edit(week(0, 1), [line(9)])
  assert.deepEqual(stateOf('2031-03-03').draft!.lines, [line(2)], 'nothing typed is taken and then lost')
  sent.answer({ ok: true, result: { data: week(1, 2) } })
  assert.equal(await saved, null)
  assert.deepEqual(stateOf('2031-03-03'), { draft: undefined, busy: null })
  const shown = firm.known('my-week')!
  assert.deepEqual([shown.version, shown.lines], [1, [line(2)]])
  edit(shown, [line(3)])
  assert.equal(stateOf('2031-03-03').draft!.version, 1)
  assert.deepEqual(asked, [])
})

test('a save the firm turns down keeps every change', async () => {
  const saved = save(week(1, 2), true)
  const sent = await next()
  assert.equal(stateOf('2031-03-03').busy, 'send')
  sent.answer({ ok: false, error: 'refused', message: 'This week changed.' })
  ;(await next('my-week')).answer({ ok: true, result: { data: week(2, 4) } })
  assert.equal(await saved, 'This week changed.')
  assert.deepEqual(stateOf('2031-03-03').draft!.lines, [line(3)])
  edit(week(2, 4), null)
})

const FRIDAY = '2031-03-14'
/** A saved week, with so many seconds recorded on its days. */
const worked = (lines: WeekLine[], seconds: Record<string, number>) => ({
  weekStart: '2031-03-10', version: 1, lines, projects: [{ id: 'p', name: 'Books', clientName: 'Café', billable: true, dates: ['2031-03-13', FRIDAY] }],
  timeZone: 'UTC', workingDays: [1, 2, 3, 4, 5], status: 'draft', tracked: Object.entries(seconds).map(([date, n]) => ({ date, seconds: n, unassignedSeconds: 0, projects: n ? [{ projectId: 'p', seconds: n }] : [] })),
}) as unknown as MyWeek
const own = (hours: number, description = 'Books', date = FRIDAY): WeekLine => ({ date, projectId: 'p', taskId: undefined, hours, description })
const arrives = async (w: MyWeek | null) => {
  ;(await next()).answer({ ok: true })
  await tick()
  ;(await next('my-week')).answer(w ? { ok: true, result: { data: w } } : { ok: false, error: 'network' })
}

test('sending a week tops up a day only while its entries are as they were recorded', async () => {
  const split = (taskId: string) => ({ ...own(0.5), taskId })
  for (const mine of [[own(0.75)], [], [split('a'), split('b')]]) {
    const before = worked(mine, { [FRIDAY]: 3600 })
    const brought = bring(before, [FRIDAY])
    await arrives(worked(mine, { [FRIDAY]: 4500 }))
    assert.equal(await brought, 'There’s more work for today. Check it, then send.')
    assert.equal(stateOf('2031-03-10').draft, undefined)
  }
  // The task and the words they chose stay on it.
  const mine = { ...own(1, 'Called Ana'), taskId: 'b' }
  const brought = bring(worked([mine], { [FRIDAY]: 3600 }), [FRIDAY])
  await arrives(worked([mine], { [FRIDAY]: 4500 }))
  assert.deepEqual((await brought as { lines: WeekLine[] }).lines, [{ ...mine, hours: 1.25 }])
  edit(worked([], {}), null)
})

test('entries the firm wrote and rounded itself count as they were recorded', async () => {
  const two = (w: MyWeek, seconds: number) => ({ ...w, projects: [w.projects[0]!, { ...w.projects[0]!, id: 'q', name: 'Payroll' }], tracked: [{ date: FRIDAY, seconds: seconds * 2, unassignedSeconds: 0, projects: [{ projectId: 'p', seconds }, { projectId: 'q', seconds }] }] }) as MyWeek
  const mine = [own(1.25, 'Email'), { ...own(1, 'Payroll'), projectId: 'q' }]
  const before = two(worked(mine, {}), 4020)
  const brought = bring(before, [FRIDAY])
  await arrives(two(worked(mine, {}), 7200))
  assert.deepEqual((await brought as { lines: WeekLine[] }).lines.map((l) => [l.projectId, l.hours, l.description]), [['p', 2, 'Email'], ['q', 2, 'Payroll']])
  edit(before, null)
})

test('an untouched week sends today’s work in one press', async () => {
  const at = (seconds: number) => ({ ...worked([own(seconds / 3600)], { [FRIDAY]: seconds }), version: 0 }) as MyWeek
  assert.deepEqual(bringOut(at(3600), at(3600).lines), [])
  const brought = bring(at(3600), [FRIDAY])
  await arrives(at(7200))
  const { week: fresh, lines } = await brought as { week: MyWeek; lines: WeekLine[] }
  assert.deepEqual(bringOut(fresh, lines), [])
  edit(fresh, null)
})

test('a day the firm was given still joins the week when its answer was lost the first time', async () => {
  const before = worked([], { [FRIDAY]: 0 }), after = worked([], { [FRIDAY]: 3600 })
  const first = bring(before, [FRIDAY])
  await arrives(null)
  assert.match(await first as string, /couldn’t reach your firm/)
  const again = bring(after, [])
  await tick()
  ;(await next('my-week')).answer({ ok: true, result: { data: after } })
  assert.deepEqual((await again as { lines: WeekLine[] }).lines, [own(1)])
  edit(after, null)
})

test('every day still waiting goes with the week', async () => {
  const brought = bring(worked([], { '2031-03-13': 0, [FRIDAY]: 0 }), ['2031-03-13', FRIDAY])
  ;(await next()).answer({ ok: true })
  await arrives(worked([], { '2031-03-13': 1800, [FRIDAY]: 3600 }))
  assert.deepEqual((await brought as { lines: WeekLine[] }).lines, [own(0.5, 'Books', '2031-03-13'), own(1)])
  edit(worked([], {}), null)
})

test('work after the week was first stopped is not sent as the hours it had then', async () => {
  const open = (seconds: number) => ({ ...worked([own(1)], { [FRIDAY]: seconds }), version: 0, clientTime: [{ date: FRIDAY, clientId: 'y', clientName: 'Yard', seconds: 3600 }] }) as unknown as MyWeek
  const withY = (w: MyWeek) => ({ ...w, tracked: w.tracked.map((d) => ({ ...d, seconds: d.seconds + 3600, unassignedSeconds: 3600 })) }) as MyWeek
  const before = withY(open(3600)), after = withY(open(4 * 3600))
  const [y] = bringOut(before, before.lines)
  assert.equal(y!.clientId, 'y')
  assert.deepEqual(bringOut(after, stateOf(after.weekStart).draft!.lines).map((l) => l.hours), [4])
  assert.deepEqual(stateOf(after.weekStart).draft!.lines.map((l) => l.hours), [4, 1])
  assert.deepEqual(bringOut(after, stateOf(after.weekStart).draft!.lines), [])
  edit(after, null)
})

test('the only entry taken off a new week stays off', () => {
  const w = { ...worked([], { [FRIDAY]: 3600 }), version: 0 } as MyWeek
  const [more] = bringOut(w, [])
  remove(w, stateOf(w.weekStart).draft!.lines, more!)
  assert.equal(stateOf(w.weekStart).draft, undefined)
  assert.equal(sendable(w, []), false)
  assert.deepEqual(bringOut(w, [own(2, 'Call', '2031-03-13')]), [])
  edit(w, null)
})

test('what they took off stays off when they save, and is asked about again once the week has gone and come back', async () => {
  const w = { ...worked([own(1)], { '2031-03-13': 7200, [FRIDAY]: 3600 }), status: 'draft' } as MyWeek
  const [more] = bringOut(w, w.lines)
  assert.deepEqual(more, { date: '2031-03-13', projectId: 'p', hours: 2, description: 'Books' })
  remove(w, stateOf(w.weekStart).draft!.lines, more!)
  for (const submit of [false, true]) {
    assert.deepEqual(bringOut(w, w.lines), [])
    const saved = save(w, submit)
    ;(await next()).answer({ ok: true, result: { data: { ...w, version: w.version + 1, status: submit ? 'submitted' : 'draft' } } })
    assert.equal(await saved, null)
  }
  assert.equal(bringOut({ ...w, status: 'rejected' } as MyWeek, w.lines).length, 1)
  edit(w, null)
  const went = save(w, true)
  ;(await next()).answer({ ok: true, result: { data: { ...w, version: w.version + 1, status: 'submitted' } } })
  assert.equal(await went, null)
  const back = worked([own(1)], { [FRIDAY]: 4 * 3600 })
  assert.deepEqual(bringOut(back, back.lines).map((l) => l.hours), [4], 'work that came after it went')
  edit(w, null)
})

test('discarding later changes doesn’t hide work that came after they saved', async () => {
  const w = (seconds: number, version = 1, lines: WeekLine[] = [own(1)]) => ({ ...worked(lines, { [FRIDAY]: seconds }), weekStart: '2031-03-10', version }) as MyWeek
  edit(w(3600), [own(1, 'Ledger')])
  const saved = save(w(3600), false)
  ;(await next()).answer({ ok: true, result: { data: w(3600, 2, [own(1, 'Ledger')]) } })
  assert.equal(await saved, null)
  const later = w(4 * 3600, 2, [own(1, 'Ledger')])
  edit(later, [own(1, 'Ledger and bank')])
  edit(later, null)
  assert.equal(stateOf('2031-03-10').draft, undefined)
  assert.equal(bringOut(later, later.lines).length, 1, 'the later work stops the week')
  edit(later, null)
})

test('a failed refresh after approval cannot offer the submitted sheet again', async () => {
  const sheet = { id: 's1', version: 3 }
  const query = { id: sheet.id }
  firm.prepare('approvals')
  firm.prepare('approval', query)
  ;(await next('approvals')).answer({ ok: true, result: { data: { people: [{ sheet, status: 'submitted' }] } } })
  ;(await next('approval')).answer({ ok: true, result: { data: { ...sheet, status: 'submitted' } } })
  await tick()
  assert.equal(firm.known('approval', query)?.status, 'submitted')

  const saved = firm.change({ change: 'approve', body: { sheets: [sheet] } })
  ;(await next()).answer({ ok: true, result: {} })
  ;(await next('approvals')).answer({ ok: false, error: 'network' })
  ;(await next('approval')).answer({ ok: false, error: 'network' })
  assert.equal(await saved, null)
  assert.equal(firm.known('approval', query), null)
  assert.equal(firm.known('approvals'), null)
})

test('an answer asked for before a page was closed, or the account turned away, never comes back', async () => {
  firm.prepare('people')
  firm.prepare('person', { id: 'p1' })
  firm.prepare('reports')
  const [people, person, reports] = [await next('people'), await next('person'), await next('reports')]
  person.answer({ ok: false, error: 'closed' })
  ;(await next()).answer({ ok: true, result: { pages: ['reports'] } })
  people.answer({ ok: true, result: { data: [{ name: 'Before' }] } })
  await tick()
  assert.equal(firm.known('people'), null)
  ;(await next('people')).answer({ ok: true, result: { data: [{ name: 'After' }] } })
  await tick()
  assert.deepEqual(firm.known('people'), [{ name: 'After' }])

  firm.prepare('clients')
  const clients = await next('clients')
  clients.answer({ ok: false, error: 'denied' })
  await tick()
  reports.answer({ ok: true, result: { data: { late: true } } })
  await tick()
  for (const page of ['people', 'reports', 'clients', 'my-week'] as const) assert.equal(firm.known(page), null, page)
  // Once they are back, the page is asked for again.
  firm.prepare('reports')
  ;(await next('reports')).answer({ ok: true, result: { data: { back: true } } })
  await tick()
  assert.deepEqual(firm.known('reports'), { back: true })
})

test('a lost send reply checks the exact Monday once, even after sleeping into another week', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2031-03-09T20:00Z') })
  const original = week(0, 1)
  firm.prepare('my-week')
  ;(await next('my-week')).answer({ ok: true, result: { data: original } })
  await tick()
  edit(original, [{ ...line(2), description: '  Stock count ' }])
  const sending = save(original, true)
  t.mock.timers.tick(12 * 3_600_000)
  ;(await next()).answer({ ok: false, error: 'network' })
  const check = await next('my-week')
  assert.deepEqual(check.query, { date: original.weekStart })
  assert.equal(stateOf(original.weekStart).busy, 'send')
  const received = { ...week(1, 2), lines: [{ ...line(2), description: 'Stock count' }], status: 'submitted' }
  check.answer({ ok: true, result: { data: received } })
  assert.equal(await sending, null)
  assert.deepEqual(firm.known('my-week'), received)
  assert.deepEqual(stateOf(original.weekStart), { draft: undefined, busy: null })
  assert.deepEqual(asked, [])
})

test('an outage keeps the draft until the firm confirms the same entries', async () => {
  const original = { ...week(2, 1), weekStart: '2031-02-24', status: 'draft' as const }
  const query = { date: original.weekStart }
  const entry = { ...line(3), date: original.weekStart }
  original.lines = [{ ...entry, hours: 1 }]
  firm.prepare('my-week', query)
  ;(await next('my-week')).answer({ ok: true, result: { data: original } })
  await tick()
  edit(original, [entry])
  const lost = async (reply: object) => {
    const sending = save(original, true)
    ;(await next()).answer({ ok: false, error: 'network' })
    ;(await next('my-week')).answer(reply)
    const message = await sending
    assert.deepEqual(stateOf(original.weekStart), { draft: { version: 2, lines: [entry] }, busy: null })
    assert.deepEqual(asked, [])
    return message
  }
  assert.match((await lost({ ok: true, result: { data: original } }))!, /hasn’t confirmed/)
  assert.match((await lost({ ok: false, error: 'network' }))!, /Couldn’t confirm/)
  const other = { ...original, version: 3, status: 'submitted' }
  assert.match((await lost({ ok: true, result: { data: other } }))!, /different version/)
  assert.deepEqual(firm.known('my-week', query), other)
})

test('quitting can tell when the last timesheet request has finished, including on failure', async () => {
  const pending = Promise.withResolvers<{ ok: false; error: string }>()
  const ctx = { firm: () => pending.promise } as unknown as Ctx
  const send = ipc.firm.firm_change(ctx, { a: 'firm_change', change: 'my-week', body: { ...week(0, 1), submit: true } })
  assert.equal(ipc.savingWeek(), true)
  pending.resolve({ ok: false, error: 'network' })
  await send
  assert.equal(ipc.savingWeek(), false)
})

test('a saved draft with a lost reply is confirmed before the next edit', async () => {
  const old = { ...week(4, 1), weekStart: '2031-03-17' }
  const entry = { ...line(3), date: old.weekStart }
  edit(old, [entry])
  const saving = save(old, false)
  ;(await next()).answer({ ok: false, error: 'network' })
  const check = await next('my-week')
  assert.deepEqual(check.query, { date: old.weekStart })
  check.answer({ ok: true, result: { data: { ...old, status: 'draft', version: 5, lines: [entry] } } })
  assert.equal(await saving, null)
  assert.equal(stateOf(old.weekStart).draft, undefined)
})

test('an empty success reply cannot discard edits', async () => {
  const old = { ...week(4, 1), weekStart: '2031-03-24' }
  const entry = { ...line(3), date: old.weekStart }
  edit(old, [entry])
  const saving = save(old, false)
  ;(await next()).answer({ ok: true, result: {} })
  const check = await next('my-week')
  assert.deepEqual(check.query, { date: old.weekStart })
  check.answer({ ok: true, result: { data: old } })
  assert.match((await saving)!, /different version/)
  assert.deepEqual(stateOf(old.weekStart).draft?.lines, [entry])
})

test('approving one week refreshes the queue and that sheet even after previewing 100 people', async () => {
  const sheets = Array.from({ length: 100 }, (_, i) => ({ id: String(i), version: 1 }))
  firm.prepare('approvals')
  for (const { id } of sheets) firm.prepare('approval', { id })
  for (const a of asked.splice(0)) a.answer({ ok: true, result: { data: a.query ?? {} } })
  await tick()

  const sheet = sheets[42]!
  const changed = firm.change({ change: 'approve', body: { sheets: [sheet] } })
  ;(await next()).answer({ ok: true })
  await tick()
  const reads = asked.splice(0)
  for (const a of reads) a.answer({ ok: true, result: { data: { status: 'approved' } } })
  assert.equal(await changed, null)
  assert.equal(reads.filter(a => a.page === 'approvals').length, 1)
  assert.deepEqual(reads.filter(a => a.page === 'approval').map(a => a.query?.id), [sheet.id])
  assert.equal(firm.known('approval', { id: sheet.id })?.status, 'approved')
})

test('only the changed sheet restarts a preview still loading during approval', async () => {
  const sheet = { id: 'orchard', version: 1 }
  firm.prepare('approval', { id: sheet.id })
  firm.prepare('approval', { id: 'meadow' })
  const previews = [await next('approval'), await next('approval')]
  const changed = firm.change({ change: 'approve', body: { sheets: [sheet] } })
  ;(await next()).answer({ ok: true })
  await tick()
  for (const a of asked.splice(0)) a.answer({ ok: true, result: { data: {} } })
  for (const a of previews) a.answer({ ok: true, result: { data: { status: 'submitted' } } })
  await tick()
  const restarted = asked.splice(0)
  for (const a of restarted) a.answer({ ok: true, result: { data: { status: 'approved' } } })
  assert.equal(await changed, null)
  assert.deepEqual(restarted.map(a => a.query?.id), [sheet.id])
  assert.equal(firm.known('approval', { id: 'meadow' })?.status, 'submitted')
})
