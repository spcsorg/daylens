import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pauseReminders } from '../../app/main/pauseReminder.ts'
import type { PauseInfo } from '../../app/shared/types.ts'

const HOUR = 3_600_000

test('a pause survives a restart, reminds through the night and stops at Resume', async (t) => {
  const start = new Date(2031, 2, 4, 22, 0).getTime()
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'], now: start + HOUR })
  let pause: PauseInfo | null = { since_ms: start, until_ms: null }
  const hours: number[] = []
  const refresh = pauseReminders(async () => pause, (_, elapsed) => {
    hours.push(elapsed)
    return () => {}
  }, assert.fail)
  const tick = async (ms: number) => {
    clock.tick(ms)
    await Promise.resolve()
  }
  await refresh()
  await tick(HOUR - 60_000)
  assert.deepEqual(hours, [])
  await tick(60_000)
  assert.deepEqual(hours, [2])
  await refresh()
  await tick(2 * HOUR)
  assert.deepEqual(hours, [2, 4])
  pause = null
  await refresh()
  await tick(2 * HOUR)
  assert.deepEqual(hours, [2, 4])
})

test('a timed pause ending before or at the reminder never notifies', async (t) => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  for (const duration of [HOUR, 2 * HOUR]) {
    const pause = { since_ms: Date.now(), until_ms: Date.now() + duration }
    const refresh = pauseReminders(async () => pause, () => assert.fail('Reminder after expiry'), assert.fail)
    await refresh()
    clock.tick(2 * HOUR)
    await Promise.resolve()
  }
})
