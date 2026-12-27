// Proves a release build keeps the test switches out: the Node inspector and NODE_OPTIONS fuses are off, app.asar holds
// no tool code (the worlds, the seed, the stand-in helper, the demo), and launched on an invented world at a test time it still runs on
// the real time, its own default data and shell folders and its own helper. --test proves a test build the other way
// round.
// Usage: node app/package/checkRelease.ts [--test] [<Daylens.app>]   (default: what app:package [--test] builds)
import { extractFile, listPackage } from '@electron/asar'
import { FuseV1Options, getCurrentFuseWire } from '@electron/fuses'
import Database from 'better-sqlite3'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { DB_FILE } from '../../capture/store.ts'
import { makeWorld } from '../tools/world.ts'
import { enterprise, pilotSettings } from './windowsEnterprise.ts'

export interface BenchRun {
  now_ms: number
  data_dir: string
  shell_dir: string
  helper_args?: string[]
}

// The files in an app.asar listing that are tool code.
export function toolCode(files: string[]): string[] {
  return files.filter((f) => /[\\/]app[\\/]tools[\\/]/.test(f) || /^(seed|worlds?|demo|demoHelper|demo-helper|bench|cdp)\.(c?js|mjs|ts|sh)$/.test(path.basename(f)))
}

// No build takes NODE_OPTIONS, which would let a loader from the shell that started it run in its Node, as the MCP
// server runs. A test build lets the Node inspector in so Playwright can attach; a release build doesn't.
export function fuseProblems(wire: Partial<Record<FuseV1Options, number>>, test: boolean): string[] {
  // The fuse wire stores each fuse as the character '0' or '1'.
  const on = (fuse: FuseV1Options) => wire[fuse] === '1'.charCodeAt(0)
  const problems: string[] = []
  const inspector = on(FuseV1Options.EnableNodeCliInspectArguments)
  if (inspector !== test) problems.push(`the Node inspector fuse is ${inspector ? 'on' : 'off'}`)
  if (on(FuseV1Options.EnableNodeOptionsEnvironmentVariable)) problems.push('the NODE_OPTIONS fuse is on')
  return problems
}

// The bench mode drives the window, reports what it ran on and quits; anything but a clean exit is a failed run.
export function benchRun(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<BenchRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'inherit'], detached: process.platform !== 'win32' })
    const timer = setTimeout(() => {
      if (child.pid !== undefined) {
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        else { try { process.kill(-child.pid, 'SIGKILL') } catch {} }
      }
      reject(new Error('no clean exit within 60 s'))
    }, 60_000)
    let run: BenchRun | null = null
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (line.startsWith('DAYLENS_BENCH_RUN ')) run = JSON.parse(line.slice('DAYLENS_BENCH_RUN '.length)) as BenchRun
    })
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (code !== 0 || signal !== null) reject(new Error(`Daylens exited with ${signal ?? `code ${code}`}`))
      else if (run) resolve(run)
      else reject(new Error('Daylens exited without its bench line'))
    })
  })
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ options: { test: { type: 'boolean', default: false } }, allowPositionals: true })
  const test = values.test!
  const V2 = path.resolve(import.meta.dirname, '..', '..')
  const windows = process.platform === 'win32'
  const work = !test && process.env.VITE_DAYLENS_ENTERPRISE === '1'
  const product = work ? enterprise.productName : 'Daylens'
  const output = path.join(V2, 'build', test ? 'test' : work ? 'enterprise' : 'release')
  const app = positionals[0] ?? (windows ? path.join(output, 'win-unpacked') : path.join(output, test ? (process.arch === 'arm64' ? 'mac-arm64' : 'mac') : 'mac-universal', product + '.app'))
  const binary = windows ? path.join(app, product + '.exe') : path.join(app, 'Contents', 'MacOS', product)
  if (!existsSync(binary)) throw new Error(`no app at ${app}`)
  const problems: string[] = []

  problems.push(...fuseProblems(await getCurrentFuseWire(binary), test))

  const resources = path.join(app, ...(windows ? ['resources'] : ['Contents', 'Resources']))
  const archive = path.join(resources, 'app.asar')
  if (work) {
    const settings = extractFile(archive, path.normalize('build/app/app/renderer/dist/enterprise.json')).toString()
    if (settings !== JSON.stringify(pilotSettings())) problems.push('unexpected Enterprise configuration')
    if (readFileSync(path.join(resources, 'app-update.yml'), 'utf8') !== readFileSync(path.join(import.meta.dirname, 'enterprise-update.yml'), 'utf8')) problems.push('unexpected update feed')
  }
  const files = listPackage(archive, { isPack: false })
  const tools = toolCode(files)
  const sharing = files.find((f) => path.basename(f) === 'usage.json')
  const { sentryDsn, analytics } = sharing ? JSON.parse(extractFile(archive, sharing.replace(/^[\\/]/, '')).toString()) : {}
  if (test && sharing) problems.push('a test build carries where to send crash reports and usage')
  if (tools.length) problems.push(`app.asar holds tool code: ${tools.join(', ')}`)

  const TEST_NOW = '2001-01-01T12:00:00Z'
  const T = Date.parse(TEST_NOW)
  const world = makeWorld({ now: TEST_NOW })
  try {
    const started = Date.now()
    const run = await benchRun(binary, [], { ...world.env, DAYLENS_BENCH: '1' })
    const ended = Date.now()
    const clock = run.now_ms >= T && run.now_ms < T + 10 * 60_000 ? 'the test time' : run.now_ms >= started && run.now_ms <= ended ? 'the real time' : 'neither time'
    if (clock !== (test ? 'the test time' : 'the real time')) problems.push(`main ran on ${clock}: ${new Date(run.now_ms).toISOString()}`)
    // A release build's own folders, under the world's home; a test build keeps the world's.
    const own = windows ? world.env.APPDATA! : path.join(world.home, 'Library', 'Application Support')
    const data = test ? world.data : path.join(own, 'Daylens V2')
    if (run.data_dir !== data) problems.push(`the data folder was ${run.data_dir}, not ${data}`)
    const shell = test ? world.shell : path.join(own, 'Daylens V2 Dev Shell Bench')
    if (run.shell_dir !== shell) problems.push(`the shell folder was ${run.shell_dir}, not ${shell}`)
    if (JSON.stringify(run.helper_args) !== (test ? world.env.DAYLENS_HELPER_ARGS : '[]')) problems.push('the helper arguments did not follow the build mode')
    const db = new Database(path.join(run.data_dir, DB_FILE), { readonly: true, fileMustExist: true })
    const ran = (helper: string) => (db.prepare(`SELECT count(*) AS n FROM capture_runs WHERE helper = ?`).get(helper) as { n: number }).n > 0
    const standIn = ran('demo')
    const native = ran(windows ? 'daylens-capture-windows' : 'daylens-capture-macos')
    db.close()
    if (standIn !== test) problems.push(`the stand-in helper ${standIn ? 'ran' : 'did not run'}`)
    if (native === test) problems.push(`the app's own helper ${native ? 'ran' : 'did not run'}`)
  } catch (err) {
    problems.push(`it did not run: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    rmSync(world.root, { recursive: true, force: true, maxRetries: 10 })
  }

  process.stdout.write(problems.length ? `${app} is not a ${test ? 'test' : 'release'} build:\n${problems.map((p) => `  ${p}\n`).join('')}` : `${app}: a ${test ? 'test' : 'release'} build${test || work ? '' : `, sends ${sentryDsn ? '' : 'no '}crash reports and ${analytics ? '' : 'no '}usage`}\n`)
  process.exit(problems.length ? 1 : 0)
}
