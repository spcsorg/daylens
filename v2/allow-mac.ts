// Runs only on a GitHub runner, against the Daylens already installed in /Applications. Invented data only.
import { randomBytes } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type Page } from '@playwright/test'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'darwin') throw new Error('only on a GitHub runner')

const APP = '/Applications/Daylens.app'
const HELPER = `${APP}/Contents/Helpers/Daylens.app`
const ID = 'com.daylens.desktop.capture'
const DB = path.join(os.homedir(), 'Library/Application Support/Daylens V2/daylens-v2.sqlite')
const TCC = '/Library/Application Support/com.apple.TCC/TCC.db'
const OUT = path.resolve(process.env.ALLOW_OUT ?? 'build/allow')
const WORK = path.join(process.env.RUNNER_TEMP!, 'allow')
const PORT = 43199
mkdirSync(OUT, { recursive: true })
mkdirSync(WORK, { recursive: true })

const run = (file: string, ...args: string[]) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }).trim()
const tcc = (sql: string) => run('sudo', '-n', 'sqlite3', TCC, sql)
const entry = () => tcc(`SELECT auth_value FROM access WHERE service='kTCCServiceAccessibility' AND client='${ID}'`) || 'none'
const count = (title: string) => Number(run('sqlite3', '-readonly', DB, `SELECT count(*) FROM observations WHERE source!='v1_history' AND app_id='com.apple.TextEdit' AND title LIKE '${title}%'`))
const screen = (name: string) => spawnSync('screencapture', ['-x', path.join(OUT, `${name}.png`)])
const say = (text: string) => console.log(`ALLOW ${text}`)

async function until(what: string, test: () => unknown, ms = 90_000): Promise<void> {
  const from = Date.now()
  let last: unknown
  while (Date.now() - from < ms) {
    try {
      if (await test()) return say(`ok: ${what} (${Math.round((Date.now() - from) / 1000)} s)`)
    } catch (err) {
      last = err
    }
    await sleep(1000)
  }
  screen('failed')
  throw new Error(`not seen: ${what}${last ? ` (${last})` : ''}`)
}

function grant(): void {
  const req = execFileSync('codesign', ['-d', '-r-', HELPER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/^.*designated => /s, '').trim()
  const file = path.join(WORK, 'req')
  run('csreq', `-r=${req}`, '-b', file)
  const hex = run('xxd', '-p', file).replaceAll('\n', '')
  tcc(`INSERT OR REPLACE INTO access(service,client,client_type,auth_value,auth_reason,auth_version,csreq,indirect_object_identifier,flags) VALUES('kTCCServiceAccessibility','${ID}',0,2,3,1,X'${hex}','UNUSED',0)`)
  spawnSync('sudo', ['-n', 'pkill', 'tccd'])
}

const seen = (what: string, test: () => unknown, ms: number) => until(what, test, ms).then(() => true, () => (say(`NOT SEEN in ${ms / 1000} s: ${what}`), false))

async function open(): Promise<Page> {
  run('open', APP, '--args', `--remote-debugging-port=${PORT}`)
  await until('Daylens is open', () => fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.ok))
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
  await until('its window is there', () => browser.contexts()[0]?.pages().length)
  return browser.contexts()[0]!.pages()[0]!
}

async function records(title: string, ms = 90_000): Promise<void> {
  const file = path.join(WORK, `${title}.txt`)
  writeFileSync(file, 'An invented note.\n')
  const before = count(title)
  run('open', '-a', 'TextEdit', file)
  await until(`"${title}" is recorded with its title`, () => count(title) > before, ms)
}

const helpers = () => spawnSync('pgrep', ['-f', `${HELPER}/Contents/MacOS/`], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean)

say(`macOS ${run('sw_vers', '-productVersion')}, Daylens ${run('defaults', 'read', `${APP}/Contents/Info`, 'CFBundleShortVersionString')}`)
const signed = spawnSync('codesign', ['-dv', '--verbose=2', HELPER], { encoding: 'utf8' }).stderr
say(`signature: ${/^Authority=Developer ID Application/m.test(signed) ? 'Developer ID' : /adhoc/.test(signed) ? 'ad hoc' : 'other'}`)
if (helpers().length) throw new Error('Daylens is already running')
run('swiftc', 'allow-mac.swift', '-o', path.join(WORK, 'ax'))
// macOS asks for an administrator before the list changes. The runner's own password isn't known, so this machine gets a new one.
const me = 'allowtest'
const password = randomBytes(12).toString('hex')
spawnSync('sudo', ['-n', 'sysadminctl', '-addUser', me, '-password', password, '-admin'])
if (spawnSync('dscl', ['.', '-authonly', me, password]).status !== 0) throw new Error('no administrator to type')
async function change(mode: 'remove' | 'switch', done: () => boolean): Promise<void> {
  if (!ax(mode)) throw new Error(`System Settings: could not ${mode}`)
  await sleep(3000)
  screen(`password-${mode}`)
  if (!done()) {
    ax('dump')
    ax('password')
    screen(`typed-${mode}`)
    ax('enter')
    say('typed the password macOS asked for')
  }
  try {
    await until(`${mode} took effect in macOS's record`, done, 20_000)
  } finally {
    ax('dump')
  }
}
let trees = 0
const ax = (mode: string) => {
  const r = spawnSync(path.join(WORK, 'ax'), [mode], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ALLOW_USER: me, ALLOW_PASSWORD: password } })
  if (mode === 'dump') return Boolean(writeFileSync(path.join(OUT, `tree-${++trees}.txt`), r.stdout))
  if (r.stdout.trim()) say(`System Settings: ${r.stdout.trim().replaceAll('\n', ' | ')}`)
  return r.status === 0
}

const bar = () => page.getByText('Daylens can’t see window titles.')
const left = () => page.getByText('Turn on Daylens in the list.')
const list = async () => {
  run('open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')
  await until('Daylens is in the list in System Settings', () => ax('list'))
}
const closeList = async () => {
  spawnSync('killall', ['System Settings'])
  await until('System Settings is closed', () => spawnSync('pgrep', ['-x', 'System Settings']).status !== 0)
}
const quit = async () => {
  spawnSync('osascript', ['-e', 'tell application id "com.daylens.desktop" to quit'])
  await until('Daylens has quit', () => !helpers().length, 60_000)
}
async function allow(name: string, title: string): Promise<void> {
  await closeList()
  const old = helpers()
  await page.screenshot({ path: path.join(OUT, `${name}-1-red-bar.png`) })
  await page.getByRole('button', { name: 'Allow', exact: true }).first().click()
  await until('the bar says what is left to do', () => left().isVisible())
  await until('macOS lists Daylens, switched off', () => entry() === '0')
  await until('the recorder started again', () => helpers().some((p) => !old.includes(p)))
  await until('Allow opened the list, with Daylens in it', () => ax('list'))
  await page.screenshot({ path: path.join(OUT, `${name}-2-after-allow.png`) })
  screen(`${name}-2-list`)
  await change('switch', () => entry() === '2')
  screen(`${name}-3-switched-on`)
  await until('the bar goes away', async () => !(await bar().isVisible()) && !(await left().isVisible()))
  await records(title)
  await page.screenshot({ path: path.join(OUT, `${name}-4-recording.png`) })
}

// 1. Access given, as it is for someone who has used Daylens for a while.
grant()
say(`entry before opening: ${entry()}`)
let page = await open()
const resume = page.getByRole('button', { name: 'Resume' }).first()
await sleep(5000)
if (await resume.isVisible()) {
  await resume.click()
  say('ok: resumed a paused record')
}
await until('no red bar while access is given', async () => !(await bar().isVisible()))
await records('Harbour plan')

say('--- switched off in the list, then Allow')
await list()
await change('switch', () => entry() === '0')
await until('the red bar appears', () => bar().isVisible())
await allow('off', 'Ferry list')

say('--- removed from the list with −, then Allow')
await list()
await change('remove', () => entry() === 'none')
screen('removed-list')
await seen('the red bar appears while Daylens stays open', () => bar().isVisible(), 60_000)
await records('Lantern note', 30_000).catch(() => say('NOT SEEN: a new title is not recorded after the removal'))
await quit()
page = await open()
await until('the red bar appears once Daylens is opened again', () => bar().isVisible())
await allow('removed', 'Tide table')

if (!count('Harbour plan') || !count('Ferry list')) throw new Error('an earlier record is gone')
say('ok: the earlier records are still there')
await closeList()
await quit()
run('tccutil', 'reset', 'Accessibility', ID)
spawnSync('sudo', ['-n', 'sysadminctl', '-deleteUser', me])
rmSync(WORK, { recursive: true })
say('PASSED')
process.exit(0)
