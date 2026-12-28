import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MyWeek, WeekLine } from '../../app/shared/firm.ts'

// The store asks window.daylens; each question waits here until the test answers it.
type Asked = { a: string; page?: string; query?: Record<string, string>; body?: { version: number; lines: WeekLine[] }; answer: (r: object) => void }
let asked: Asked[] = []
Object.assign(globalThis, { window: { daylens: { action: (a: Asked) => new Promise((answer) => asked.push({ ...a, answer })) } } })
const firm = await import('../../app/renderer/src/lib/firm.ts')
const { edit, save, stateOf } = await import('../../app/renderer/src/screens/firm/week.ts')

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
