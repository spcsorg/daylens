// The week's totals: its figure is the days shown above it added up, and time is gathered by piece of work.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { weekPieces, weekTotal } from '../../app/renderer/src/screens/today/weekSummary.ts'
import type { WeekView } from '../../app/shared/today.ts'

const MIN = 60_000
const block = (title: string, min: number, written = true) => ({ start_ms: 0, title, ms: min * MIN, written, call: false })

function week(days: { total: number; blocks: ReturnType<typeof block>[] }[]): WeekView {
  return {
    start: '2031-02-24',
    days: days.map((d, i) => ({ date: `2031-02-${24 + i}`, total_ms: d.total * MIN, blocks: d.blocks })),
    apps: [],
    // A total counted another way must not be what the week shows.
    total_ms: 1,
    first_day: null,
    today: '2031-03-04',
  }
}

test('the week total is the sum of its days', () => {
  assert.equal(weekTotal(week([{ total: 480, blocks: [] }, { total: 375, blocks: [] }, { total: 0, blocks: [] }])), 855 * MIN)
})

test('pieces of work gather the same title across days, longest first, ties in first-seen order, empty hours left out', () => {
  const w = week([
    { total: 0, blocks: [block('Usage meter for billing', 50), block('Checkout tests', 40), block('Facts only', 0)] },
    { total: 0, blocks: [block('Checkout tests', 40), block('Q2 roadmap', 30)] },
    { total: 0, blocks: [block('Usage meter for billing', 30), block('Annual plan', 30)] },
  ])
  assert.deepEqual(weekPieces(w).map((p) => [p.title, p.ms / MIN]), [
    ['Usage meter for billing', 80],
    ['Checkout tests', 80],
    ['Q2 roadmap', 30],
    ['Annual plan', 30],
  ])
  assert.equal(weekPieces(w, 2).length, 2)
})

test('hours AI has not written are left out of pieces of work', () => {
  const w = week([{ total: 0, blocks: [block('Chrome · Slack', 600, false), block('Proposal for Acme', 45)] }])
  assert.deepEqual(weekPieces(w).map((p) => p.title), ['Proposal for Acme'])
})
