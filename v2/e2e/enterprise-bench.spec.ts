import { expect, test } from '@playwright/test'
import { rmSync } from 'node:fs'
import { benchRun } from '../app/package/checkRelease.ts'
import { makeWorld, source } from '../app/tools/world.ts'
import fixtures from './fixtures.json' with { type: 'json' }

test('Enterprise finishes the release benchmark and exits cleanly', async () => {
  test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise from source only')
  const world = makeWorld({ now: fixtures.now, zone: fixtures.zone })
  try {
    const { command, args } = source()
    const run = await benchRun(command, args, { ...world.env, DAYLENS_BENCH: '1' })
    expect(run.data_dir).toBe(world.data)
  } finally {
    rmSync(world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})
