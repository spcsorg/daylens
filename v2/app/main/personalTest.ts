// Daylens TEST: a second Daylens to look at, on an invented day, that can't reach the real one. Everything it keeps is in
// one folder, which is also the home folder every process it starts sees; it has a stand-in for the recorder and for
// Claude Code. Its clock starts at 4:40 PM, so today is a full day whenever it is opened.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { claudeStandIn } from './personalTestClaude.ts'

export const TEST_NAME = 'Daylens TEST'
// The account's own folder, even when reopened by a copy of itself that already had HOME moved.
const ROOT = path.join(os.userInfo().homedir, 'Library', 'Application Support', TEST_NAME)
const STATE = path.join(ROOT, 'day.json')
const DATA = path.join(ROOT, 'data')
const HOME = path.join(ROOT, 'home')
const SHELL = path.join(ROOT, 'shell')
const BIN = path.join(HOME, '.local', 'bin')
const ALLOWED = path.join(HOME, 'allowed')
const V2 = path.resolve(import.meta.dirname, '..', '..')

const dayOf = (ms: number) => new Date(ms).toLocaleDateString('en-CA')

function running(): boolean {
  try {
    process.kill(Number(readlinkSync(path.join(SHELL, 'SingletonLock')).split('-').pop()), 0)
    return true
  } catch {
    return false
  }
}

function saved(): { day: string; offset: number } | null {
  try {
    return JSON.parse(readFileSync(STATE, 'utf8')) as { day: string; offset: number }
  } catch {
    return null
  }
}

function environment(offset: number): void {
  for (const k of Object.keys(process.env)) if (/^(DAYLENS_|DEMO_|XDG_|ANTHROPIC_|OPENAI_|CLAUDE|CODEX)/.test(k)) delete process.env[k]
  delete process.env.SHELL
  Object.assign(process.env, {
    HOME,
    PATH: [BIN, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter),
    CLAUDE_CONFIG_DIR: path.join(HOME, '.claude'),
    CODEX_HOME: path.join(HOME, '.codex'),
    DAYLENS_V2_DATA_DIR: DATA,
    DAYLENS_SHELL_DIR: SHELL,
    DAYLENS_V2_HISTORY_HOME: HOME,
    DAYLENS_V2_BROWSER_SOCKET: path.join(ROOT, 'browser.sock'),
    DAYLENS_HELPER: path.join(BIN, 'recorder'),
    DAYLENS_TEST_NOW: new Date(Date.now() + offset).toISOString(),
    DAYLENS_TEST_HOME_ONLY: '1',
    DEMO_ACCESSIBILITY: 'denied',
  })
}

/** Runs one of the app's own files as Node, from this copy of the app wherever it has been moved to. */
function command(name: string, script: string): void {
  writeFileSync(path.join(BIN, name), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
}

export function openPersonalTest(): void {
  const last = saved()
  // The copy already open keeps its day; this one only brings it to the front.
  if (last && running()) return environment(last.offset)
  let offset = last?.offset ?? 0
  const fresh = !last || dayOf(Date.now() + offset) !== last.day || !existsSync(path.join(DATA, 'daylens-v2.sqlite'))
  const allowed = existsSync(ALLOWED)
  if (fresh) {
    const now = new Date()
    offset = Math.max(0, new Date(now.getFullYear(), now.getMonth(), now.getDate(), 16, 40).getTime() - now.getTime())
    for (const dir of [STATE, DATA, HOME]) rmSync(dir, { recursive: true, force: true })
  }
  for (const dir of [BIN, SHELL, path.join(HOME, '.claude'), path.join(HOME, '.codex'), path.join(HOME, 'Documents'), path.join(HOME, 'Library', 'Application Support', 'Claude')]) mkdirSync(dir, { recursive: true })
  if (!existsSync(path.join(SHELL, 'shell.json'))) writeFileSync(path.join(SHELL, 'shell.json'), JSON.stringify({ onboarded: false, appearance: 'system' }))
  writeFileSync(path.join(HOME, '.claude.json'), existsSync(path.join(HOME, '.claude.json')) ? readFileSync(path.join(HOME, '.claude.json')) : '{}')
  writeFileSync(path.join(HOME, 'claude.cjs'), claudeStandIn)
  command('claude', path.join(HOME, 'claude.cjs'))
  command('recorder', path.join(V2, 'app', 'tools', 'demoHelper.js'))
  if (allowed) writeFileSync(ALLOWED, '')
  environment(offset)
  if (!fresh) return
  const now = process.env.DAYLENS_TEST_NOW!
  execFileSync(process.execPath, [path.join(V2, 'app', 'tools', 'seed.js'), '--data-dir', DATA, '--world', 'pricing', '--repos', '--now', now], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  writeFileSync(STATE, JSON.stringify({ day: dayOf(Date.parse(now)), offset }))
}

/** What pressing Allow in System Settings does to the real recorder. */
export const allowRecorder = () => writeFileSync(ALLOWED, '')

/** Makes the next opening the first one. */
export function forgetPersonalTest(): void {
  for (const file of [STATE, ALLOWED, path.join(SHELL, 'shell.json')]) rmSync(file, { force: true })
}
