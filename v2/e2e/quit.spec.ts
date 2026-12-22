import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch, type Daylens } from './daylens.ts'

async function quit(d: Daylens): Promise<void> {
  const exited = once(d.app.process(), 'exit')
  await d.app.evaluate(({ app }) => app.quit()).catch(() => {})
  await exited
}

test('quitting keeps what the window just stored', async () => {
  const d = await launch()
  try {
    await d.window.evaluate(() => localStorage.setItem('daylens.quitTest', 'kept-at-quit'))
    await quit(d)
    const dir = path.join(d.world.shell, 'Local Storage', 'leveldb')
    expect(readdirSync(dir).some((f) => readFileSync(path.join(dir, f)).includes('kept-at-quit'))).toBe(true)
  } finally {
    d.app.process().kill('SIGKILL')
    rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('on a Mac with no processor time to spare, Daylens still quits at once', async () => {
  test.skip(process.platform !== 'darwin' || !process.env.CI, 'fills every core of the Mac it runs on, so only on GitHub')
  const busy = Array.from({ length: os.cpus().length + 1 }, () => spawn('yes', { stdio: 'ignore' }))
  let d: Daylens | undefined
  try {
    d = await launch()
    const start = Date.now()
    await Promise.race([quit(d), new Promise((resolve) => setTimeout(resolve, 20_000))])
    expect(Date.now() - start).toBeLessThan(5_000)
  } finally {
    for (const b of busy) b.kill()
    d?.app.process().kill('SIGKILL')
    if (d) rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})
