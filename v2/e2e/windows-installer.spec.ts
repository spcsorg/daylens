// A new person's first hour on Windows with the installer people download: installs it, records, edits, asks, quits,
// logs in, updates, uninstalls and installs again. It changes this computer, so it runs only on a disposable one that names the
// installers. The release can't be attached to as a test build is, so its window is driven over the DevTools port.
import { chromium, expect, test, type Browser, type Page, type TestInfo } from '@playwright/test'
import Database from 'better-sqlite3'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { screen, shows } from './daylens.ts'

const { DAYLENS_INSTALLER: INSTALLER, DAYLENS_NEXT_INSTALLER: NEXT } = process.env
test.skip(!INSTALLER || !NEXT, 'installs and uninstalls Daylens, so only on a disposable Windows desktop [A-1]')
test.describe.configure({ mode: 'serial' })
test.setTimeout(10 * 60_000)

const PORT = 9222
const TITLE = 'Spring menu tasting notes'
const FOLDER = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'daylens-v2')
const EXE = path.join(FOLDER, 'Daylens.exe')
const DATA = path.join(process.env.APPDATA ?? '', 'Daylens V2')

interface State {
  app: number
  helper: number
  windows: string[]
  run: string | null
  installed: { name: string; version: string; uninstall: string }[]
  shortcuts: string[]
}

const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'windows-desktop.ps1')]
const desk = <T>(command: string, value = ''): T => JSON.parse(execFileSync('powershell.exe', [...PS, command, ...(value ? [value] : [])], { encoding: 'utf8' })) as T
const state = () => desk<State>('state')
const shot = (info: TestInfo, name: string) => desk('shot', info.outputPath(`${name}.png`))
const versionOf = (file: string) => /-(\d+\.\d+\.\d+.*)-win-x64\.exe$/.exec(file)![1]!

function start(): void {
  spawn(EXE, [`--remote-debugging-port=${PORT}`], { detached: true, stdio: 'ignore' }).unref()
}

let browser: Browser | undefined
async function attach(): Promise<Page> {
  await expect.poll(() => fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.ok, () => false), { timeout: 60_000 }).toBe(true)
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
  await expect.poll(() => browser!.contexts()[0]?.pages().length).toBe(1)
  return browser.contexts()[0]!.pages()[0]!
}

// The menu under the tray icon, opened and chosen from with the mouse.
async function tray(item: string, info?: TestInfo): Promise<void> {
  desk('tray')
  await new Promise((r) => setTimeout(r, 1_500))
  if (info) shot(info, 'tray-menu')
  desk('menu', item)
}

async function quit(info?: TestInfo): Promise<void> {
  await tray('Quit Daylens', info)
  await expect.poll(() => { const s = state(); return s.app + s.helper }, { timeout: 30_000 }).toBe(0)
  await browser?.close()
  browser = undefined
}

function uninstall(): void {
  const [one] = state().installed
  const [, exe, args] = /^"([^"]+)"\s*(.*)$/.exec(one!.uninstall)!
  // The uninstaller copies itself out of the folder it deletes and returns at once, so callers wait for the result.
  execFileSync(exe!, [...args!.split(' ').filter(Boolean), '/S'])
}

// Real browsers with real profiles, each on an invented page opened before Daylens was installed and still open when it
// reads their history. The hosts file points menu.example at this computer.
const BROWSERS = [
  { name: 'Google Chrome', exe: path.join(process.env.ProgramFiles ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'), args: ['--no-first-run', '--no-default-browser-check'] },
  { name: 'Microsoft Edge', exe: path.join(process.env['ProgramFiles(x86)'] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), args: ['--no-first-run', '--no-default-browser-check'] },
  { name: 'Firefox', exe: path.join(process.env.ProgramFiles ?? '', 'Mozilla Firefox', 'firefox.exe'), args: [] },
]
const pageTitle = (browser: string) => `Winter menu read in ${browser}`

test('someone reads a page in each browser before they have Daylens', async ({}, info) => {
  const opened = new Set<string>()
  const site = createServer((q, r) => {
    const name = decodeURIComponent(new URL(q.url!, 'http://menu.example').pathname.slice(1))
    if (BROWSERS.some((b) => b.name === name)) opened.add(name)
    r.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${pageTitle(name)}</title><h1>Winter menu</h1>`)
  })
  await new Promise<void>((resolve) => site.listen(0, resolve))
  try {
    const left = () => BROWSERS.filter((b) => !opened.has(b.name))
    // Chrome's first start on GitHub's machine can hang before it has a network process. Closed and opened again, it loads at once.
    for (let tries = 0; tries < 3 && left().length > 0; tries++) {
      for (const b of left()) {
        spawnSync('taskkill', ['/F', '/IM', path.basename(b.exe)])
        spawn(b.exe, [...b.args, `http://menu.example:${(site.address() as AddressInfo).port}/${encodeURIComponent(b.name)}`], { detached: true, stdio: 'ignore' }).unref()
      }
      for (let s = 0; s < 60 && left().length > 0; s++) await settles(1_000)
    }
    expect(left().map((b) => b.name)).toEqual([])
    // Browsers write their history a few seconds after the page.
    await settles(15_000)
    shot(info, 'browsers')
  } finally {
    site.close()
    site.closeAllConnections()
  }
})

test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) shot(info, 'failed')
})

test('it installs for this person without asking for anything, and opens', async ({}, info) => {
  expect(state().installed).toEqual([])
  expect(existsSync(DATA)).toBe(false)
  expect(spawnSync(INSTALLER!, { timeout: 180_000 }).status).toBe(0)
  await expect.poll(() => state().windows, { timeout: 60_000 }).toContain('Daylens')
  await expect.poll(() => state().helper).toBe(1)
  const s = state()
  expect(s.installed.map((i) => i.version)).toEqual([versionOf(INSTALLER!)])
  expect(s.shortcuts).toHaveLength(2)
  expect(s.run).toBeNull()
  shot(info, 'installed-and-open')
  // Opened again below with a port to drive it by. Ending it like this also stands in for a crash.
  spawnSync('taskkill', ['/im', 'Daylens.exe', '/t', '/f'])
  await expect.poll(() => { const s = state(); return s.app + s.helper }).toBe(0)
})

test('onboarding, a first hour, an edit, Ask and Search', async ({}, info) => {
  start()
  const page = await attach()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const main = page.getByRole('main')
  await shows(main, ['Choose an AI', 'Claude Code', 'Codex'])
  await page.screenshot({ path: info.outputPath('onboarding.png') })
  await main.getByRole('button', { name: 'Open Today', exact: true }).click()
  await screen(page, 'Today')
  await expect.poll(() => state().run).toBe(`"${EXE}" --at-login`)

  const other = spawn('powershell.exe', [...PS, 'window', TITLE], { stdio: 'ignore' })
  try {
    const session = main.locator('.session').last()
    await expect(session).toContainText('PowerShell', { timeout: 60_000 })
    // Long enough in front to show as time.
    await page.waitForTimeout(65_000)
    await page.screenshot({ path: info.outputPath('first-hour.png') })
    await session.click()
    await shows(page.locator('.session-card'), [TITLE])
    await page.screenshot({ path: info.outputPath('session-open.png') })
  } finally {
    spawnSync('taskkill', ['/pid', String(other.pid), '/t', '/f'])
  }

  const card = page.locator('.session-card')
  await card.getByRole('button', { name: 'Edit', exact: true }).click()
  await card.getByLabel('What were you doing?').fill('Wrote up the menu tasting')
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  await shows(card, ['Wrote up the menu tasting', 'Undo edit'])
  await page.screenshot({ path: info.outputPath('session-edited.png') })
  await page.keyboard.press('Escape')
  await expect(card).toHaveCount(0)

  await screen(page, 'Chat')
  await shows(main, ['Choose an AI', 'Claude Code', 'Codex'])
  await page.screenshot({ path: info.outputPath('chat-without-an-ai.png') })

  await page.keyboard.press('Control+K')
  const search = page.getByRole('dialog', { name: 'Search' })
  await search.getByRole('textbox').fill('tasting')
  await shows(search, [TITLE])
  await page.screenshot({ path: info.outputPath('search.png') })
  await search.getByRole('textbox').fill('winter menu')
  await shows(search, BROWSERS.map((b) => pageTitle(b.name)))
  await page.screenshot({ path: info.outputPath('search-browser-pages.png') })
  await page.keyboard.press('Escape')

  await screen(page, 'Settings')
  await shows(main, ['Browser history'])
  await main.getByRole('tab', { name: 'General', exact: true }).click()
  const atLogin = main.getByRole('switch', { name: 'Open at login' })
  await expect(atLogin).toHaveAttribute('aria-checked', 'true')
  await atLogin.click()
  await expect(atLogin).toHaveAttribute('aria-checked', 'false')
  expect(state().run).toBeNull()
  await atLogin.click()
  await expect(atLogin).toHaveAttribute('aria-checked', 'true')
  await page.screenshot({ path: info.outputPath('settings.png') })
  await main.getByRole('tab', { name: 'Recording & privacy', exact: true }).click()
  await shows(main, ['Google Chrome, Microsoft Edge and Firefox'])
  await page.screenshot({ path: info.outputPath('settings-recording.png') })
  for (const b of BROWSERS) spawnSync('taskkill', ['/im', path.basename(b.exe), '/t', '/f'])
  expect(errors).toEqual([])
  const quitAt = Date.now()
  await quit(info)
  const db = new Database(path.join(DATA, DB_FILE), { readonly: true, fileMustExist: true })
  try {
    const run = db.prepare('SELECT ended_wall_ms, end_reason FROM capture_runs ORDER BY id DESC LIMIT 1').get() as { ended_wall_ms: number; end_reason: string }
    expect(run.end_reason).toBe('service_stopped')
    expect(run.ended_wall_ms).toBeGreaterThanOrEqual(quitAt)
  } finally {
    db.close()
  }
})

test('it opens again on the same day, and closing the window leaves it recording', async ({}, info) => {
  start()
  const page = await attach()
  await shows(page.getByRole('main'), ['Wrote up the menu tasting'])
  await page.screenshot({ path: info.outputPath('reopened.png') })
  await expect.poll(() => state().helper).toBe(1)
  desk('close', 'Daylens')
  await expect.poll(() => state().windows).toEqual([])
  expect(state().helper).toBe(1)
  await quit()
})

test('at login it records with no window, until Open Today', async ({}, info) => {
  const { run } = state()
  spawn('cmd.exe', ['/d', '/s', '/c', `"start "" ${run}"`], { windowsVerbatimArguments: true, stdio: 'ignore' })
  await expect.poll(() => state().helper, { timeout: 60_000 }).toBe(1)
  await new Promise((r) => setTimeout(r, 5_000))
  expect(state().windows).toEqual([])
  shot(info, 'after-login')
  await tray('Open Today')
  await expect.poll(() => state().windows).toContain('Daylens')
  shot(info, 'open-today')
  await quit()
})

test('a beta installation finds an earlier record and respects its app and site exclusions', async () => {
  const dir = path.join(process.env.APPDATA!, 'Daylens')
  mkdirSync(dir)
  const file = path.join(dir, 'daylens.sqlite')
  const old = new Database(file)
  old.exec(`CREATE TABLE app_sessions (id INTEGER PRIMARY KEY, bundle_id TEXT, app_name TEXT, start_time INTEGER, end_time INTEGER, duration_sec INTEGER);
    INSERT INTO app_sessions VALUES (1,'example.paper','Paper',1707735600000,NULL,120),(2,'example.private','Private Sketch',1707735800000,NULL,120);
    CREATE TABLE website_visits (id INTEGER PRIMARY KEY, browser_bundle_id TEXT, domain TEXT, url TEXT, page_title TEXT, visit_time INTEGER);
    INSERT INTO website_visits VALUES (1,'example.browser','menu.invalid','https://menu.invalid/','Menu',1707735610000),
      (2,'example.browser','blocked.invalid','https://blocked.invalid/','Blocked',1707735620000)`)
  old.close()
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ trackingControlsEnabled: true, trackingExcludedApps: ['Private Sketch'], trackingExcludedSites: ['blocked.invalid'] }))
  const before = readFileSync(file)
  start()
  await attach()
  await expect.poll(() => state().helper, { timeout: 60_000 }).toBe(1)
  await quit()
  expect(readFileSync(file).equals(before)).toBe(true)
  checkEarlierRecord()
})

function checkEarlierRecord(): void {
  const db = new Database(path.join(DATA, DB_FILE), { readonly: true, fileMustExist: true })
  try {
    expect(db.prepare("SELECT app_id, url FROM observations WHERE source='v1_history' ORDER BY event_wall_ms").all()).toEqual([
      { app_id: 'example.paper', url: null }, { app_id: 'example.browser', url: 'https://menu.invalid/' },
    ])
    expect(db.prepare("SELECT count(*) FROM exclusions WHERE value IN ('Private Sketch','blocked.invalid')").pluck().get()).toBe(2)
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
  } finally {
    db.close()
  }
}

test('an update downloads by itself and is in place after Quit, or at once from Restart to Update', async ({}, info) => {
  const next = readdirSync(NEXT!).find((f) => f.endsWith('-win-x64.exe'))!
  // Beta 3 asked in a box of Windows' own; later ones ask in their window.
  const inWindow = !versionOf(INSTALLER!).endsWith('-beta.3')
  const served: string[] = []
  const ranges: string[] = []
  let interrupt = true
  let interrupted = false
  const server = createServer((q, r) => {
    const name = path.basename(new URL(q.url!, 'http://localhost').pathname)
    const file = path.join(NEXT!, name)
    if (!existsSync(file)) return void r.writeHead(404).end()
    if (name === next && interrupt) {
      r.writeHead(200, { 'content-length': statSync(file).size, connection: 'close' })
      createReadStream(file, { end: 8 * 1024 * 1024 - 1 }).pipe(r).on('finish', () => { interrupted = true })
      return
    }
    const size = statSync(file).size
    const from = Number(/^bytes=(\d+)-$/.exec(q.headers.range ?? '')?.[1] ?? 0)
    if (from) ranges.push(name)
    r.writeHead(from ? 206 : 200, { 'content-length': size - from, ...(from && { 'content-range': `bytes ${from}-${size - 1}/${size}` }) })
    createReadStream(file, { start: from }).pipe(r).on('finish', () => served.push(name))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const feed = () => {
    const file = path.join(FOLDER, 'resources', 'app-update.yml')
    expect(readFileSync(file, 'utf8')).toMatch(/provider: github/)
    writeFileSync(file, `provider: generic\nurl: http://127.0.0.1:${(server.address() as AddressInfo).port}\nupdaterCacheDirName: daylens-v2-updater\n`)
  }
  const versions = () => state().installed.map((i) => i.version)
  const choose = async (button: string) => {
    if (inWindow) {
      const dialog = browser!.contexts()[0]!.pages()[0]!.getByRole('dialog', { name: /is ready$/ })
      await expect(dialog).toBeVisible({ timeout: 120_000 })
      shot(info, `update-${button}`)
      return dialog.getByRole('button', { name: button, exact: true }).click()
    }
    await expect.poll(() => desk<boolean>('update'), { timeout: 120_000 }).toBe(true)
    shot(info, `update-${button}`)
    expect(desk('update', button)).toBe(true)
  }
  const reopened = async () => {
    start()
    const page = await attach()
    await page.bringToFront()
    await shows(page.getByRole('main'), ['Wrote up the menu tasting'])
    expect(state().run).toBe(`"${EXE}" --at-login`)
    return page
  }
  try {
    feed()
    await reopened()
    await expect.poll(() => interrupted, { timeout: 120_000 }).toBe(true)
    await quit()
    expect(versions()).toEqual([versionOf(INSTALLER!)])
    interrupt = false
    await reopened()
    await expect.poll(() => served, { timeout: 120_000 }).toContain(next)
    await choose('Later')
    if (inWindow) expect(ranges, 'what had arrived isn’t fetched again').toContain(next)
    await quit()
    await expect.poll(versions, { timeout: 120_000 }).toEqual([versionOf(next)])
    await expect.poll(() => existsSync(EXE)).toBe(true)
    await settles()
    expect(state().windows).toEqual([])
    const page = await reopened()
    await page.screenshot({ path: info.outputPath('after-update.png') })
    await quit()
    checkEarlierRecord()

    expect(spawnSync(INSTALLER!, ['/S']).status).toBe(0)
    expect(versions()).toEqual([versionOf(INSTALLER!)])
    feed()
    const again = await reopened()
    if (inWindow) {
      // Said once already, so now it waits in Settings.
      await screen(again, 'Settings')
      await again.getByRole('tab', { name: 'General' }).click()
      await again.getByRole('button', { name: 'Update…' }).click({ timeout: 120_000 })
      await choose('Restart to update')
    } else await choose('Restart to Update')
    await browser?.close()
    await expect.poll(versions, { timeout: 120_000 }).toEqual([versionOf(next)])
    await expect.poll(() => state().windows, { timeout: 60_000 }).toContain('Daylens')
    await quit()
    await reopened()
    await quit()

    expect(spawnSync(INSTALLER!, ['/S']).status).toBe(0)
    expect(versions()).toEqual([versionOf(INSTALLER!)])
    served.length = 0
    feed()
    spawn(EXE, ['--at-login', `--remote-debugging-port=${PORT}`], { detached: true, stdio: 'ignore' }).unref()
    await expect.poll(() => served, { timeout: 120_000 }).toContain('latest.yml')
    await expect.poll(() => existsSync(path.join(process.env.LOCALAPPDATA!, 'daylens-v2-updater', 'pending', 'update-info.json')), { timeout: 120_000 }).toBe(true)
    expect(state().windows).toEqual([])
    expect(desk('update')).toBe(false)
    await tray('Open Today')
    if (!inWindow) await choose('Later')
    const opened = await attach()
    await shows(opened.getByRole('main'), ['Wrote up the menu tasting'])
    expect(state().run).toBe(`"${EXE}" --at-login`)
    await tray('Restart to Update', info)
    await browser?.close()
    await expect.poll(versions, { timeout: 120_000 }).toEqual([versionOf(next)])
    await expect.poll(() => state().windows, { timeout: 60_000 }).toContain('Daylens')
    shot(info, 'restarted-to-update')
    await quit()
    checkEarlierRecord()
  } finally {
    server.close()
  }
})

// The updater checks the download and Windows finishes with the files after the last thing a test can see.
const settles = (ms = 10_000) => new Promise((r) => setTimeout(r, ms))

test('uninstalling removes the app and its startup entry, and keeps the record', async ({}, info) => {
  uninstall()
  await expect.poll(() => state().installed, { timeout: 60_000 }).toEqual([])
  await expect.poll(() => existsSync(FOLDER)).toBe(false)
  const s = state()
  expect(s.run).toBeNull()
  expect(s.shortcuts).toEqual([])
  expect(existsSync(DATA)).toBe(true)
  shot(info, 'uninstalled')
})

test('installed again, it opens on the record it kept, and at login if it did before', async ({}, info) => {
  const install = async () => {
    expect(spawnSync(INSTALLER!, ['/S']).status).toBe(0)
    start()
    const page = await attach()
    const main = page.getByRole('main')
    await shows(main, ['Wrote up the menu tasting'])
    await screen(page, 'Settings')
    await main.getByRole('tab', { name: 'General', exact: true }).click()
    return { page, atLogin: main.getByRole('switch', { name: 'Open at login' }) }
  }
  const on = await install()
  await expect(on.atLogin).toBeChecked()
  expect(state().run).toBe(`"${EXE}" --at-login`)
  await on.page.screenshot({ path: info.outputPath('installed-again.png') })
  await on.atLogin.click()
  await expect(on.atLogin).not.toBeChecked()
  await quit()
  uninstall()
  await expect.poll(() => state().installed, { timeout: 60_000 }).toEqual([])

  const off = await install()
  await expect(off.atLogin).not.toBeChecked()
  expect(state().run).toBeNull()
  await quit()
})
