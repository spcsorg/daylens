import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import type { World } from '../app/tools/world.ts'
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

// Claude Code, signed in, and Codex, that note each run and then answer nothing: only being stopped ends them.
function busyCommands(world: World): void {
  const bin = path.join(world.home, '.local', 'bin')
  mkdirSync(path.join(world.home, 'runs'))
  mkdirSync(bin, { recursive: true })
  const script = `#!/usr/bin/env node
const [name, ...args] = [require('node:path').basename(__filename, '.cjs'), ...process.argv.slice(2)]
if (name === 'claude' && args[0] === 'auth') {
  console.log('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}')
  process.exit(0)
}
require('node:fs').writeFileSync(require('node:path').join(${JSON.stringify(path.join(world.home, 'runs'))}, String(process.pid)), [name, ...args].join(' '))
setInterval(() => {}, 1000)
`
  for (const name of ['claude', 'codex'])
    if (process.platform === 'win32') {
      writeFileSync(path.join(bin, `${name}.cjs`), script)
      writeFileSync(path.join(bin, `${name}.cmd`), `@echo off\r\nnode "%~dp0${name}.cjs" %*\r\n`)
    } else writeFileSync(path.join(bin, name), script, { mode: 0o755 })
  for (const key of ['PATH', 'Path']) if (world.env[key]) world.env[key] = `${bin}${path.delimiter}${world.env[key]}`
  delete world.env.SHELL
}

test('quitting ends every AI command Daylens started', async () => {
  const d = await launch({}, (world) => {
    busyCommands(world)
    writeFileSync(path.join(world.shell, 'shell.json'), JSON.stringify({ onboarded: true, appearance: 'system', sharing: false, aiProvider: 'claude' }))
    const db = new Database(path.join(world.data, DB_FILE))
    try {
      // An hour still to be written, so capture starts Claude Code too.
      db.prepare("UPDATE hours SET status = 'facts', title = NULL, summary = NULL, detail = NULL, writer = NULL WHERE start_wall_ms = ?").run(Date.parse('2031-03-04T23:00:00Z'))
    } finally {
      db.close()
    }
  })
  const daylens = d.app.process()
  const dir = path.join(d.world.home, 'runs')
  const runs = () => readdirSync(dir).map((pid) => ({ pid: Number(pid), command: readFileSync(path.join(dir, pid), 'utf8') }))
  const count = (part: string) => runs().filter((r) => r.command.includes(part)).length
  const alive = () => runs().filter(({ pid }) => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  })
  try {
    await d.window.evaluate(() => localStorage.setItem('daylens.chatPick', JSON.stringify({ harness: 'claude', model: 'opus', effort: null, name: 'Opus' })))
    await d.window.reload()
    await screen(d.window, 'Chat')
    // The reader's, for the next question; capture's, writing the hour; and main's, for Settings, beside the reader's own check.
    await expect.poll(() => count('claude -p --input-format')).toBeGreaterThan(0)
    await expect.poll(() => count('claude -p --model')).toBeGreaterThan(0)
    await expect.poll(() => count('codex login status')).toBeGreaterThan(0)
    const checks = count('codex login status')
    await d.window.evaluate(() => void (window as unknown as { daylens: { action(a: { a: string }): Promise<unknown> } }).daylens.action({ a: 'ai_providers' }))
    await expect.poll(() => count('codex login status')).toBeGreaterThan(checks)
    await quit(d)
    expect(alive()).toEqual([])
  } finally {
    daylens.kill('SIGKILL')
    for (const { pid } of alive()) process.kill(pid, 'SIGKILL')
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
