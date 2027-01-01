// A week never goes without the work recorded for it unless the person has seen it: what is added to the sheet, and what stays off.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allSeen, beyondRecorded, bringIn, choose, clientFirst, leftOut, sawEdit, sawLine, sawProjects } from '../../app/shared/weekTasks.ts'
import type { MyWeek, WeekLine } from '../../app/shared/firm.ts'

const H = 3600
const MON = '2031-03-03', TUE = '2031-03-04'
const project = (id: string, name: string, clientId: string, clientName: string) => ({ id, name, clientId, clientName, billable: true, dates: [MON, TUE] })
const projects = [project('pay', 'Payroll', 'orchard', 'Orchard Hotels'), project('books', 'Bookkeeping', 'lake', 'Lakeside'), project('audit', 'Audit', 'lake', 'Lakeside')]
type Day = { on?: Record<string, number>; clients?: Record<string, number>; none?: number }
const week = (days: Record<string, Day>) => ({
  projects,
  tracked: Object.entries(days).map(([date, { on = {}, clients = {}, none = 0 }]) => {
    const unassigned = Object.values(clients).reduce((n, h) => n + h, none)
    return { date, seconds: (Object.values(on).reduce((n, h) => n + h, 0) + unassigned) * H, unassignedSeconds: unassigned * H, projects: Object.entries(on).map(([projectId, h]) => ({ projectId, seconds: h * H })) }
  }),
  clientTime: Object.entries(days).flatMap(([date, { clients = {} }]) => Object.entries(clients).map(([clientId, h]) => ({ date, clientId, clientName: clientId, seconds: h * H }))),
}) satisfies Pick<MyWeek, 'projects' | 'tracked' | 'clientTime'>
const line = (projectId: string, hours: number, date = MON): WeekLine => ({ date, projectId, hours, description: '' })
const brief = (lines: WeekLine[]) => lines.map((l) => [l.date, l.projectId || (l.clientId ?? 'typed'), l.hours])

test('time without a project comes out by client, and choosing or removing it settles it', () => {
  const w = week({ [MON]: { on: { pay: 2 }, clients: { lake: 4, orchard: 1 }, none: 0.5 } })
  const lines = [line('pay', 2)]
  const more = leftOut(w, lines)
  assert.deepEqual(brief(more), [[MON, 'lake', 4], [MON, 'orchard', 1], [MON, '', 0.5]])
  const seen = allSeen(w)
  const chosen = choose(w, [...lines, ...more], more[0]!, 'audit')
  assert.deepEqual(chosen[1], { date: MON, projectId: 'audit', hours: 4, description: '' }, 'the client is never sent')
  assert.deepEqual(leftOut(w, chosen.slice(0, 2), seen), [], 'the two they removed stay off')
  assert.deepEqual(leftOut(w, [line('pay', 2), line('audit', 3)], seen), [], 'and so does an hour they took off')
  const later = week({ [MON]: { on: { pay: 2 }, clients: { lake: 5.5, orchard: 1 }, none: 0.5 } })
  assert.deepEqual(brief(leftOut(later, chosen.slice(0, 2), seen)), [[MON, 'lake', 1.5]], 'only what came after')
})

test('hours they entered themselves are not asked about, and another client’s never hide them', () => {
  const w = week({ [MON]: { clients: { lake: 2, orchard: 1 } } })
  assert.deepEqual(brief(leftOut(w, [line('books', 2)])), [[MON, 'orchard', 1]])
  assert.deepEqual(leftOut(w, [line('books', 2), line('pay', 1)]), [])
  assert.deepEqual(brief(leftOut(w, [line('pay', 4)])), [[MON, 'lake', 2]])
  assert.equal(beyondRecorded(w, MON, [line('books', 2)]), 0, 'what stayed on the computer is untouched')
  assert.equal(beyondRecorded(w, MON, [line('pay', 4)]), 3 * H)
})

test('a later day’s recorded work is brought out once, and a removed one isn’t', () => {
  const w = week({ [MON]: { on: { pay: 2 } }, [TUE]: { on: { books: 3, pay: 0.05 } } })
  const edited = [line('pay', 1.5)]
  assert.deepEqual(leftOut(w, edited), [{ date: TUE, projectId: 'books', hours: 3, description: 'Bookkeeping' }], 'never three minutes that rounding leaves out, or hours they lowered')
  assert.deepEqual(leftOut(w, edited, sawLine(w, line('books', 3, TUE))), [])
  assert.deepEqual(leftOut(w, edited, allSeen(w)), [])
})

test('many short pieces add up, and a few minutes don’t', () => {
  assert.deepEqual(brief(leftOut(week({ [MON]: { clients: { lake: 0.11, orchard: 0.1 }, none: 0.1 } }), [])), [[MON, 'lake', 0.25]])
  assert.deepEqual(leftOut(week({ [MON]: { clients: { lake: 0.1 } } }), []), [])
})

test('work that came after an entry was written joins it, or stops the week once when they had changed it', () => {
  const then = week({ [MON]: { on: { books: 1 } } }), now = week({ [MON]: { on: { books: 4 } } })
  const seen = sawProjects(then, [line('books', 1)])
  assert.deepEqual(brief(bringIn(now, [line('books', 1)], seen).lines), [[MON, 'books', 4]])
  const lowered = bringIn(now, [line('books', 0.5), line('pay', 1)], { ...seen })
  assert.equal(lowered.more.length, 1)
  const cut = bringIn(week({ [MON]: { on: { books: 7 } } }), [line('books', 2)], sawProjects(now, [line('books', 2)]))
  assert.deepEqual([brief(cut.lines), cut.more.length], [[[MON, 'books', 2]], 1], 'hours they lowered are theirs')
  assert.deepEqual(bringIn(now, [line('books', 2)], allSeen(now)).more, [], 'once')
  assert.deepEqual(bringIn(now, [line('books', 2)], {}).more, [], 'nothing to compare with')
  const note = [{ ...line('books', 1), description: 'Invoices' }]
  assert.equal(bringIn(now, note, sawEdit(now, [line('books', 1)], note, seen)).more.length, 1, 'a note says nothing about the hours')
  assert.equal(bringIn(now, [line('books', 2)], sawEdit(now, [line('books', 1)], [line('books', 2)], seen)).more.length, 0)
})

test('hours the firm rounded up never stand in for a client’s time', () => {
  const w = { ...week({ [MON]: { on: { books: 1400 / H, pay: 1300 / H }, clients: { lake: 800 / H } } }) }
  const own = [line('books', 0.5), line('pay', 0.25)]
  assert.deepEqual(brief(leftOut(w, own)), [[MON, 'lake', 0.25]])
})

test('recorded time joins the entry its project already has', () => {
  const w = week({ [MON]: { on: { books: 2 }, clients: { lake: 4 } } })
  const lines = [{ ...line('books', 2), description: 'Invoices' }]
  const more = leftOut(w, lines)
  const joined = choose(w, [...lines, ...more], more[0]!, 'books')
  assert.deepEqual(joined, [{ ...lines[0], hours: 6 }])
  assert.deepEqual(leftOut(w, joined), [])
  assert.deepEqual(clientFirst(projects, 'lake').map((p) => p.id), ['books', 'audit', 'pay'])
})
