process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readText } from '../../app/renderer/src/screens/settings/copy.ts'
import { answeredBy, dates, defaultFirst, folded, inTurn, needsYou, problem, sessionTitle, standing, steps, upTo9, when, workedFor } from '../../app/renderer/src/screens/chat/words.ts'

test('an answer names its model as soon as it is known, and never one that then changes', () => {
  const x = { harness: 'claude', model: 'opus' } as const
  const all = [{ id: 'claude', state: 'ready', models: [{ id: 'opus', name: 'Opus 5.6', efforts: [], is_default: true }] }] as Parameters<typeof answeredBy>[1]
  assert.equal(answeredBy(x, null, null), null)
  assert.equal(answeredBy(x, null, { model: 'opus', name: 'Opus 5.6' }), 'Opus 5.6')
  assert.equal(answeredBy(x, all, null), 'Opus 5.6')
  assert.equal(answeredBy({ ...x, model: 'gone' }, all, null), 'Claude Code')
})

test('an answer that didn’t come says why, by the AI that was asked', () => {
  const why = (harness: 'claude' | 'codex', state: string) => problem({ harness, state } as Parameters<typeof problem>[0])
  assert.equal(why('claude', 'unreachable'), 'Can’t reach Claude')
  assert.equal(why('codex', 'unreachable'), 'Can’t reach Codex')
  assert.equal(why('codex', 'no_model'), 'This model isn’t available')
  assert.equal(why('claude', 'busy'), 'Claude Code is too busy right now')
})

test('the AI’s own first choice leads its list, and the rest keep their order', () => {
  const list = ['old', 'older', 'newest', 'oldest'].map((id) => ({ id, is_default: id === 'newest' }))
  assert.deepEqual(defaultFirst(list).map((m) => m.id), ['newest', 'old', 'older', 'oldest'])
})

test('an answer says how long it worked only when that was a while', () => {
  assert.deepEqual([null, 900, 2999, 3000, 72_000].map(workedFor), [null, null, null, 'Worked for 3s', 'Worked for 1m 12s'])
})

test('words take turns to appear, however many come at once, and none waits long', () => {
  const due = { at: 0 }
  assert.deepEqual([inTurn(due, 100), inTurn(due, 100), inTurn(due, 100)].map(Math.round), [0, 12, 24])
  assert.equal(inTurn(due, 1000), 0, 'nothing is waiting by then')
  const waits = Array.from({ length: 300 }, () => inTurn(due, 1000))
  assert.ok(waits.every((w, i) => i === 0 || w > waits[i - 1]!), 'even a very long answer never drops its end in at once')
  assert.ok(waits.at(-1)! < 900)
})

test('lookups read as what was looked at, those of a kind together, the last one still going', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-16T15:00:00-05:00') })
  const said = (live: boolean, ...l: [string, object][]) => steps(l.map(([tool, args]) => ({ tool, args: args as Record<string, unknown> })), live).map((s) => s.said)
  assert.deepEqual(said(false, ['get_status', {}], ['get_day', { date: '2026-10-15' }]), ['Looked at yesterday'])
  assert.deepEqual(said(true, ['get_apps', {}], ['make_page', { title: 'x' }]), ['Added up time in each app', 'Drawing the page'])
  assert.deepEqual(said(true, ['list_days', { from: '2026-10-12', to: '2026-10-16' }], ['get_agent_work', { date: '2026-10-16' }]), ['Looked at Monday to today', 'Reading agent sessions'])
  assert.deepEqual(said(false, ['get_hour', { date: '2026-10-16', hour: 9 }]), ['Read today at 9 AM'])
  assert.deepEqual(said(false, ['get_hour', { date: '2026-10-16', hour: 9 }], ['get_hour', { date: '2026-10-16', hour: 13 }]), ['Read 2 hours of today'])
  assert.deepEqual(said(true, ['search', { query: 'order form' }], ['search', { query: 'order' }]), ['Searched for “order form”', 'Searching for “order”'])
  assert.deepEqual(said(false, ['get_apps', { app: 'Cursor' }]), ['Added up time in Cursor'])
})

test('a long list folds all but its first rows, and never just one', () => {
  assert.deepEqual([0, 3, 4, 5, 13].map((n) => folded(n, 3)), [0, 0, 0, 2, 10])
})

test('a session is named for its branch, or its project when the branch says nothing', () => {
  const s = (branch: string | null, project: string | null = 'larkspur-web') => sessionTitle({ agent: 'Codex', branch, project })
  assert.equal(s('fix/usage-meter-rounding'), 'Usage meter rounding')
  assert.equal(s('main'), 'larkspur-web')
  assert.equal(s(null, null), 'Codex')
})

test('a date says its month unless it is this week, and its year unless it is this one', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-16T15:00:00-05:00') })
  const at = (day: string) => when(Date.parse(`${day}T15:12:00-05:00`))
  assert.deepEqual(['2026-10-16', '2026-10-12', '2026-10-11', '2026-03-04', '2025-12-31'].map(at), ['3:12 PM', 'Mon 12, 3:12 PM', '11 Oct, 3:12 PM', '4 Mar, 3:12 PM', '31 Dec 2025, 3:12 PM'])
  assert.deepEqual([dates('2026-10-16', '2026-10-16'), dates('2026-10-13', '2026-10-13'), dates('2026-10-12', '2026-10-16'), dates('2026-02-04', '2026-10-16')], ['Today', 'Tue 13', 'Mon 12 – Fri 16', '4 Feb – 16 Oct'])
})

test('only a session that is stopped, quiet or waiting needs the person', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-16T15:00:00-05:00') })
  assert.deepEqual((['usage_limit', 'stalled', 'waiting_on_you', 'working', 'finished'] as const).filter(needsYou), ['usage_limit', 'stalled', 'waiting_on_you'])
  assert.equal(standing({ status: 'usage_limit', at_ms: Date.now(), resets_ms: Date.now() + 3_600_000 }), 'Limit resets at 4 PM')
  assert.equal(standing({ status: 'waiting_on_you', at_ms: Date.now() - 25 * 3_600_000, resets_ms: null }), 'Waiting since Thu 15, 2 PM')
})

test('the number on Chat stops at 9+', () => {
  assert.deepEqual([1, 9, 10, 140].map(upTo9), ['1', '9', '9+', '9+'])
})

test('searching and reading conversations share one agent step', () => {
  const reads = ['search_sessions', 'read_session'].map(tool => ({ tool, args: {} }))
  assert.deepEqual(steps(reads, false), [{ icon: 'agents', live: false, said: 'Read agent conversations' }])
  assert.equal(steps(reads, true)[0]?.said, 'Reading agent conversations')
})

test('the assistant log identifies both conversation lookups', () => {
  for (const tool of ['read_session', 'search_sessions']) {
    assert.equal(readText({ tool, id: 1, assistant: 'Chat', query: null, at_wall_ms: 1, from_wall_ms: 1, to_wall_ms: 2 }), 'Read agent conversations')
  }
})
