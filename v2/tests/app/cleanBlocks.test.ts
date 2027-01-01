import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joinBlocks, type WorkWindow } from '../../app/main/cleanBlocks.ts'

const work = { clientId: 'bay', projectId: 'spring', task: 'Cost review' }
const sheet = { appKey: 'grid', appName: 'Spreadsheet' }
const mail = { appKey: 'mail', appName: 'Email' }
const browser = { appKey: 'web', appName: 'Browser' }
const base = Date.UTC(2031, 1, 10, 9, 45)
const at = (seconds: number) => base + seconds * 1000

function span(from: number, to: number, changes: Partial<WorkWindow> = {}): WorkWindow {
  return { ...work, ...sheet, startMs: at(from), endMs: at(to), segment: 0, ...changes }
}

test('four visits across the hour make one 55-minute task with only the allowed fields', () => {
  const first = { ...span(0, 120, mail), title: 'Discard me', url: 'https://example.invalid' }
  const windows = Object.freeze([span(2640, 3300), span(2040, 2640, browser), first, span(120, 2040)])
  assert.deepEqual(joinBlocks(windows, 'UTC'), [{
    ...work, startMs: base, endMs: at(3300), durationSeconds: 3300,
    apps: [
      { key: 'grid', name: 'Spreadsheet', seconds: 2580 },
      { key: 'web', name: 'Browser', seconds: 600 },
      { key: 'mail', name: 'Email', seconds: 120 },
    ],
  }])
})

test('joins across exactly two minutes without counting the gap and splits one millisecond later', () => {
  const blocks = joinBlocks([span(0, 30), span(150, 180), span(300.001, 361)], 'UTC')
  assert.deepEqual(blocks.map(b => [b.startMs, b.endMs, b.durationSeconds, b.apps[0]!.seconds]), [
    [base, at(180), 60, 60], [at(300.001), at(361), 60, 60],
  ])
})

test('each work change or privacy break ends the block, even for a brief interruption', () => {
  for (const change of [{ segment: 1 }, { clientId: 'hill' }, { projectId: null }, { task: 'Audit' }]) {
    const blocks = joinBlocks([span(0, 60), span(60, 120, change)], 'UTC')
    assert.deepEqual(blocks.map(b => b.durationSeconds), [60, 60])
  }
  const blocks = joinBlocks([span(0, 60), span(60, 65, { task: 'Audit' }), span(65, 125)], 'UTC')
  assert.deepEqual(blocks.map(b => b.startMs), [base, at(65)])
})

test('drops invalid intervals and blocks under one minute of actual work', () => {
  assert.deepEqual(joinBlocks([], 'UTC'), [])
  assert.deepEqual(joinBlocks([span(0, 59), span(90, Infinity), span(NaN, 200)], 'UTC'), [])
  assert.deepEqual(joinBlocks([span(0, 0), span(2, 1), span(10, 30), span(90, 129.999)], 'UTC'), [])
})

test('counts duplicate, nested and partially overlapping time once, including across tasks', () => {
  const first = span(0, 120)
  const blocks = joinBlocks([
    span(150, 240, { task: 'Audit' }), first, span(10, 90, mail), first, span(90, 180, browser),
  ], 'UTC')
  assert.deepEqual(blocks.map(b => [b.startMs, b.endMs, b.durationSeconds]), [
    [base, at(180), 180], [at(180), at(240), 60],
  ])
  assert.deepEqual(blocks[0]!.apps, [
    { key: 'grid', name: 'Spreadsheet', seconds: 120 },
    { key: 'web', name: 'Browser', seconds: 60 },
  ])
})

test('preserves whole seconds across fractional app visits', () => {
  const [block] = joinBlocks([span(0, 20.8), span(20.8, 40.4, mail), span(40.4, 60, browser)], 'UTC')
  assert.equal(block!.durationSeconds, 60)
  assert.deepEqual(block!.apps.map(a => a.seconds), [21, 20, 19])
})

test('a short gap across local midnight separates two blocks without a project', () => {
  const midnight = Date.UTC(2031, 1, 10, 18, 15)
  const item = span(0, 60, { projectId: null })
  const blocks = joinBlocks([
    { ...item, startMs: midnight - 90000, endMs: midnight - 30000 },
    { ...item, startMs: midnight + 30000, endMs: midnight + 90000 },
  ], 'Asia/Kathmandu')
  assert.deepEqual(blocks.map(b => [b.projectId, b.durationSeconds]), [[null, 60], [null, 60]])
})

test('splits one window at both midnights around 23- and 25-hour days', () => {
  for (const [month, day, hour, hours] of [[2, 9, 5, 23], [10, 2, 4, 25]] as const) {
    const start = Date.UTC(2031, month, day, hour)
    const end = start + hours * 3600000
    const window = { ...span(0, 60), startMs: start - 60000, endMs: end + 60000 }
    const blocks = joinBlocks([window], 'America/New_York')
    assert.deepEqual(blocks.map(b => [b.startMs, b.endMs, b.durationSeconds]), [
      [start - 60000, start, 60], [start, end, hours * 3600], [end, end + 60000, 60],
    ])
  }
})
