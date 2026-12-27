// Once, on a GitHub Mac: the signed beta 3 in /Applications sends its first day and one crash of its window. Invented data only.
// REPORTS_DRY=1 runs the same steps with a build that has nowhere to send.
import { extractFile, listPackage } from '@electron/asar'
import { chromium } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'darwin') throw new Error('only on a GitHub Mac')
const DRY = process.env.REPORTS_DRY === '1'
// Daylens sends nothing where CI is set, and an app opened from here may see it.
const { CI: _ci, ...env } = process.env
const APP = '/Applications/Daylens.app'
const SUPPORT = path.join(os.homedir(), 'Library/Application Support')
const SHELL = path.join(SUPPORT, 'Daylens V2 Shell', 'shell.json')
const OUT = path.resolve(process.env.REPORTS_OUT ?? 'build/reports')
const PORT = 43199
mkdirSync(OUT, { recursive: true })
const say = (text: string) => console.log(`REPORT ${new Date().toISOString()} ${text}`)
const run = (file: string, ...args: string[]) => execFileSync(file, args, { encoding: 'utf8', env, timeout: 60_000 }).trim()
const prefs = () => JSON.parse(readFileSync(SHELL, 'utf8'))
const usage = () => { try { return prefs().usage ?? null } catch { return null } }
async function until(what: string, test: () => unknown, ms = 60_000) {
  const from = Date.now()
  while (Date.now() - from < ms) {
    try { if (await test()) return say(`ok: ${what}`) } catch {}
    await sleep(250)
  }
  throw new Error(`not seen: ${what}; kept on the computer: ${JSON.stringify(usage())}`)
}
const open = () => spawnSync('pgrep', ['-f', `${APP}/Contents/`]).status === 0
const kill = () => spawnSync('pkill', ['-9', '-f', `${APP}/Contents/`])

const signed = spawnSync('codesign', ['-dv', '--verbose=2', APP], { encoding: 'utf8' }).stderr
const version = run('defaults', 'read', `${APP}/Contents/Info`, 'CFBundleShortVersionString')
say(`Daylens ${version} on macOS ${run('sw_vers', '-productVersion')}, signature: ${/^Authority=Developer ID Application/m.test(signed) ? 'Developer ID' : 'other'}`)
if (version !== '2.0.0-beta.3' || (!DRY && !/^Authority=Developer ID Application/m.test(signed))) throw new Error('not the signed beta 3')
const archive = path.join(APP, 'Contents/Resources/app.asar')
const file = listPackage(archive, { isPack: false }).find((f) => path.basename(f) === 'usage.json')
const to = file ? JSON.parse(extractFile(archive, file.replace(/^\//, '')).toString()) : {}
say(`it has a Sentry address for project ${to.sentryDsn?.split('/').pop() ?? 'none'}, and a PostHog key: ${!!to.analytics?.key}, ${to.analytics?.host}`)
if (DRY ? !!file : !to.sentryDsn?.endsWith('/4512668666691584') || !to.analytics?.key) throw new Error(DRY ? 'a dry run must have nowhere to send' : 'it can’t send both')

if (open()) throw new Error('Daylens is already running')
for (const name of ['Daylens V2', 'Daylens V2 Shell']) if (existsSync(path.join(SUPPORT, name))) renameSync(path.join(SUPPORT, name), path.join(SUPPORT, `${name} before reports`))
try {
  run('open', '--env', 'CI=', APP, '--args', `--remote-debugging-port=${PORT}`)
  await until('Daylens is open', () => fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.ok))
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
  await until('its window is there', () => browser.contexts()[0]?.pages().length)
  const page = browser.contexts()[0]!.pages()[0]!
  const share = page.getByRole('switch', { name: 'Share crash reports and usage' })
  await until('setup shows the switch', () => share.isVisible())
  say(`the switch is on: ${await share.getAttribute('aria-checked')}; counted before any button: ${JSON.stringify(usage())}`)
  await page.screenshot({ path: path.join(OUT, 'setup.png') })
  await page.getByRole('button', { name: 'Open System Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Continue without', exact: true }).click()
  await page.getByRole('button', { name: 'Open Today', exact: true }).click()
  await until('installed and setup finished are counted', () => ['installed', 'setup_finished'].every((m) => usage().done.includes(m)))
  run('open', '-a', 'TextEdit')
  await until('today is counted as active', () => usage().day)
  await until('nothing is waiting to be sent', () => usage().waiting.length === 0)
  await page.screenshot({ path: path.join(OUT, 'today.png') })
  say('crashing its window once')
  const cdp = await page.context().newCDPSession(page)
  let gone = false
  page.on('crash', () => { gone = true })
  void cdp.send('Page.crash').catch(() => { gone = true })
  if (DRY) await until('the window crashed', () => gone, 15_000)
  else await until('Sentry took the crash', () => usage().failed?.keys.includes('RendererExit,crashed'), 30_000)
  // The count of the crash leaves beside its report.
  await sleep(3000)
  say(`kept on the computer: ${JSON.stringify(usage())}`)
} finally {
  kill()
  spawnSync('killall', ['System Settings', 'TextEdit'])
  await sleep(1000)
  say(`Daylens is closed: ${!open()}`)
}
say('DONE')
process.exit(0)
