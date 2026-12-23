import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, open, screen, shows, type Daylens } from './daylens.ts'

// Resolves to the app's own time when it was told to quit.
async function quit(d: Daylens): Promise<number> {
  const exited = once(d.app.process(), 'exit')
  const at = await d.app.evaluate(() => Date.now())
  await d.app.evaluate(({ app }) => app.quit()).catch(() => {})
  await exited
  return at
}

function lastRun(d: Daylens): { ended_wall_ms: number | null; end_reason: string | null } {
  const db = new Database(path.join(d.world.data, DB_FILE), { readonly: true, fileMustExist: true })
  try {
    return db.prepare('SELECT ended_wall_ms, end_reason FROM capture_runs ORDER BY id DESC LIMIT 1').get() as ReturnType<typeof lastRun>
  } finally {
    db.close()
  }
}

test('quitting keeps what the window just stored', async () => {
  const d = await launch()
  // Playwright forgets the process once it has ended.
  const daylens = d.app.process()
  try {
    await d.window.evaluate(() => localStorage.setItem('daylens.quitTest', 'kept-at-quit'))
    await quit(d)
    const dir = path.join(d.world.shell, 'Local Storage', 'leveldb')
    expect(readdirSync(dir).some((f) => readFileSync(path.join(dir, f)).includes('kept-at-quit'))).toBe(true)
  } finally {
    daylens.kill('SIGKILL')
    rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('what was recorded up to quitting is there when Daylens opens again', async ({}, info) => {
  test.setTimeout(240_000)
  const d = await launch({ world: 'empty' }, (world) => { world.env.DEMO_STILL = '1' })
  const daylens = d.app.process()
  try {
    // Long enough that the few seconds recorded after opening again can't pass for it.
    await d.window.waitForTimeout(100_000)
    const at = await quit(d)
    const run = lastRun(d)
    expect(run.end_reason).toBe('service_stopped')
    expect(run.ended_wall_ms).toBeGreaterThanOrEqual(at)

    d.world.env.DAYLENS_TEST_NOW = new Date(at + 60_000).toISOString()
    const again = await open(d.world)
    try {
      await screen(again.window, 'Apps')
      const main = again.window.getByRole('main')
      await shows(main, ['Notion', 'Pricing research'])
      await expect(main.locator('.apps-total')).toHaveText(/^[2-4]m$/)
      await again.window.screenshot({ path: info.outputPath('opened-again.png') })
    } finally {
      await close(again)
    }
  } finally {
    daylens.kill('SIGKILL')
    rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('on a Mac with no processor time to spare, Daylens still quits at once', async () => {
  test.skip(process.platform !== 'darwin' || !process.env.CI, 'fills every core of the Mac it runs on, so only on GitHub')
  const busy = Array.from({ length: os.cpus().length + 1 }, () => spawn('yes', { stdio: 'ignore' }))
  let d: Daylens | undefined
  let daylens: ChildProcess | undefined
  try {
    d = await launch()
    daylens = d.app.process()
    const start = Date.now()
    await Promise.race([quit(d), new Promise((resolve) => setTimeout(resolve, 20_000))])
    expect(Date.now() - start).toBeLessThan(5_000)
    expect(lastRun(d).end_reason).toBe('service_stopped')
  } finally {
    for (const b of busy) b.kill()
    daylens?.kill('SIGKILL')
    if (d) rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})
