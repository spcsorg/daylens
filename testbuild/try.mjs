// Uses the TEST build as Tonny will: double-clicks it open and closed, then goes through the owner's setup, a new
// person's first run, Today and My timesheet. Everything it saw is in shots/.
import { chromium } from '@playwright/test'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const F = path.join(os.homedir(), 'Daylens Enterprise TEST'), P = path.join(F, 'parts')
const LIB = path.join(os.homedir(), 'Library', 'Application Support')
const SHELL = path.join(LIB, 'Daylens V2 Shell Enterprise TEST'), SERVER = path.join(LIB, 'Daylens Enterprise TEST Server')
const OUT = path.resolve('try/shots'); mkdirSync(OUT, { recursive: true })
const ORIGIN = 'http://localhost:4873'
let failed = 0, shots = 0
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const say = (t) => console.log(new Date().toISOString().slice(11, 19), t)
const check = (what, ok, detail = '') => { say(`${ok ? 'PASS' : 'FAIL'}  ${what}  ${detail}`); if (!ok) failed++; return !!ok }
const until = async (f, ms, every = 500) => { for (const end = Date.now() + ms; Date.now() < end; await wait(every)) { const v = await Promise.resolve().then(f).catch(() => null); if (v) return v } return null }
const running = () => execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith(P + '/'))
const has = (what) => running().some((l) => l.startsWith(path.join(P, what)))
const screen = (n) => spawnSync('screencapture', ['-x', path.join(OUT, String(++shots).padStart(2, '0') + '-screen-' + n + '.png')])
const shot = (page, n) => page.screenshot({ path: path.join(OUT, String(++shots).padStart(2, '0') + '-' + n + '.png'), animations: 'disabled' }).catch((e) => say('no picture of ' + n + ': ' + e.message.split('\n')[0]))
const up = () => fetch(ORIGIN + '/sign-in').then((r) => r.ok, () => false)
const APP = 'Daylens Enterprise TEST.app/Contents/MacOS/Daylens Enterprise TEST', RECORDER = 'Daylens Enterprise TEST.app/Contents/Helpers'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const step = async (name, f) => { say('== ' + name); try { await f() } catch (e) { check(name, false, e.message.split('\n').slice(0, 6).join(' | ')); screen('failed') } }

say('Gatekeeper: ' + spawnSync('spctl', ['--status'], { encoding: 'utf8' }).stdout.trim() + ', macOS ' + spawnSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout.trim() + ', ' + new Date().toString())
const quarantined = spawnSync('xattr', ['-r', '-p', 'com.apple.quarantine', F], { encoding: 'utf8' }).stdout.trim()
check('the copied folder carries no download mark', !quarantined)

await step('Double-click', async () => {
  const t = Date.now()
  execFileSync('open', [path.join(F, 'Open Daylens TEST.app')])
  check('the server answers', await until(up, 120_000), Math.round((Date.now() - t) / 1000) + ' s')
  check('the app opens', await until(() => has(APP), 30_000), Math.round((Date.now() - t) / 1000) + ' s')
  await wait(12_000); screen('opened')
  check('the launcher has finished', !(await until(() => execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).includes('Open Daylens TEST.app/Contents/MacOS') ? null : true, 20_000) === null))
  check('its data is in its own folder', existsSync(SHELL) && !existsSync(path.join(LIB, 'Daylens V2')) && !existsSync(path.join(LIB, 'Daylens V2 Shell Enterprise')), readdirSync(LIB).filter((n) => /daylens/i.test(n)).join(', '))
  check('nothing is recording before Start Daylens', !has(RECORDER))
  execFileSync('open', [path.join(F, 'Open Daylens TEST.app')]); await wait(6000)
  check('a second double-click opens no second app', running().filter((l) => l === path.join(P, APP)).length === 1)
  execFileSync('open', [path.join(F, 'Close Daylens TEST.app')])
  check('closing stops the app, the server and the database', await until(() => running().length === 0, 40_000), running().slice(0, 3).join(' | '))
  await wait(1500); screen('closed'); await wait(4000)
  check('nothing answers on its address any more', !(await up()))
})

let browser
async function openApp() {
  spawnSync(path.join(P, 'open.sh'), { env: { ...process.env, DAYLENS_TEST_ARGS: '--remote-debugging-port=9333', DAYLENS_TEST_NO_BROWSER: '1' }, stdio: 'inherit' })
  if (!(await until(() => fetch('http://127.0.0.1:9333/json/version').then((r) => r.ok), 60_000))) throw new Error('the app opened no window')
  browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const page = await until(() => browser.contexts()[0]?.pages()[0], 30_000)
  page.setDefaultTimeout(20_000)
  return page
}
async function closeAll() { await browser?.close().catch(() => {}); browser = undefined; const r = spawnSync(path.join(P, 'close.sh'), { encoding: 'utf8' }); return r.status === 0 && running().length === 0 }
async function signIn(page, email, wrong) {
  await page.getByRole('textbox', { name: 'Work email' }).fill(email)
  await button(page, 'Continue').click()
  const code = page.locator('input[autocomplete="one-time-code"]')
  if (wrong) { await code.fill('111111'); await page.getByRole('alert').waitFor(); check('a wrong code is refused', true, (await page.getByRole('alert').innerText()).trim()); await wait(1500) }
  await code.fill('424242')
}
const today = (page) => page.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })
const shell = (page) => page.evaluate(() => window.daylens.shell())

let app
await step('The app opens signed out', async () => { app = await openApp(); await app.getByRole('textbox', { name: 'Work email' }).waitFor(); await wait(1500); await shot(app, 'app-sign-in') })

const web = await chromium.launch()
const tab = await (await web.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })).newPage()
tab.setDefaultTimeout(20_000)
const errors = []
tab.on('pageerror', (e) => errors.push(e.message)); tab.on('response', (r) => { if (r.status() >= 500) errors.push(r.status() + ' ' + r.url()) })
const pick = async (name) => { await tab.goto(ORIGIN + '/sign-in'); await tab.locator('.app-row', { hasText: name }).click(); await tab.waitForURL((u) => u.pathname !== '/sign-in') }

await step('Owner setup', async () => {
  await tab.goto(ORIGIN + '/sign-in'); await shot(tab, 'web-who')
  await pick('Nia Calder')
  await tab.waitForURL(/how-it-works/); await wait(1200); await shot(tab, 'setup-how-it-works')
  for (let i = 0; i < 8 && await button(tab, 'Continue').count(); i++) await button(tab, 'Continue').click()
  await tab.getByRole('link', { name: /^Set up/ }).click()
  await tab.getByRole('heading', { name: 'Your firm' }).waitFor()
  const have = await tab.getByLabel('Team name').count()
  for (const name of ['Audit', 'Tax']) { await button(tab, 'Add a team').click(); await tab.getByLabel('Team name').last().fill(name) }
  await wait(1500); await shot(tab, 'setup-your-firm'); say('teams there before: ' + have)
  await button(tab, 'Continue').click()
  await tab.waitForURL(/setup\/clients/); await tab.getByRole('heading', { level: 1 }).waitFor()
  await tab.locator('textarea').nth(0).fill('Marlow Bakery, 2026 accounts\nSorrel Insurance, Year-end audit'); await tab.locator('textarea').nth(1).fill('Hollin Estates, Tax return')
  await wait(800); await shot(tab, 'setup-clients-typed'); await button(tab, 'Continue').click()
  await tab.getByText('Check the list, then continue.').waitFor(); await wait(800); await shot(tab, 'setup-clients-check'); await button(tab, 'Continue').click()
  await tab.waitForURL(/setup\/people/); await tab.locator('textarea').waitFor()
  await tab.locator('textarea').fill('Clara Nshuti, clara.nshuti@caldermoss.example, Audit\nEric Hale, eric.hale@caldermoss.example, Tax\nRosa Lind, rosa.lind@caldermoss.example, Audit, Director')
  await shot(tab, 'setup-people-typed'); await button(tab, 'Continue').click()
  await tab.getByText('Check the list, then continue.').waitFor(); await wait(800); await shot(tab, 'setup-people-check'); await button(tab, 'Continue').click()
  await tab.waitForURL(/setup\/access/); await tab.getByRole('heading', { name: 'Who sees whom' }).waitFor(); await wait(1000); await shot(tab, 'setup-who-sees-whom')
  await button(tab, 'Finish').click()
  await tab.waitForURL(/setup\/ready/); await tab.getByRole('heading', { level: 1 }).waitFor(); await wait(1500); await shot(tab, 'setup-ready')
  check('it counts what was set up', /2 teams|3 clients/.test(await tab.locator('main').innerText()), (await tab.locator('.wl-heading p').first().innerText()))
  await button(tab, 'Continue').click()
  await tab.waitForURL(/setup\/share/); await button(tab, 'Copy link').click(); await wait(600); await shot(tab, 'setup-share')
  check('the link is this computer’s', (await tab.locator('.setup-link').innerText()).includes('localhost:4873/start'))
  await button(tab, 'Continue').click(); await button(tab, 'Open Daylens').waitFor(); await wait(800); await shot(tab, 'setup-done')
  await button(tab, 'Open Daylens').click(); await tab.waitForURL(/overview/); await wait(1500); await shot(tab, 'owner-overview')
  check('the owner finishes setup', true)
  check('no page error or server failure in setup', !errors.length, errors.splice(0).slice(0, 4).join(' | '))
})

// A GitHub Mac has nobody at it, and Daylens counts no time when nobody is there, so something moves the pointer.
const nudge = "ObjC.import('CoreGraphics'); for (let i = 0; i < 25; i++) { $.CGEventPost(0, $.CGEventCreateMouseEvent($(), 5, { x: 300 + i * 5, y: 400 }, 0)); delay(5) }"
const editor = async (seconds) => { spawn('osascript', ['-l', 'JavaScript', '-e', nudge], { stdio: 'inherit' }); spawnSync('osascript', ['-e', 'quit app "System Settings"'], { timeout: 10_000 }); spawnSync('open', ['-a', 'TextEdit', path.resolve('../README.md')]); await wait(seconds * 1000); say('in front: ' + spawnSync('lsappinfo', ['info', '-only', 'name', spawnSync('lsappinfo', ['front'], { encoding: 'utf8' }).stdout.trim()], { encoding: 'utf8' }).stdout.trim()) }
await step('Staff first run, as someone the owner just added', async () => {
  await signIn(app, 'clara.nshuti@caldermoss.example', true)
  await app.getByRole('heading', { name: 'Welcome, Clara' }).waitFor(); await wait(1500); await shot(app, 'first-run-welcome')
  check('the welcome names the firm', (await app.getByRole('main').innerText().catch(() => app.locator('body').innerText())).includes('Calder & Moss'))
  await button(app, 'Start Daylens').click()
  const allow = app.getByRole('heading', { name: 'Let Daylens see your windows' })
  const which = await until(async () => await allow.isVisible() ? 'permission' : await today(app).isVisible() ? 'today' : null, 30_000)
  say('after Start Daylens: ' + which)
  if (which === 'permission') {
    await wait(800); await shot(app, 'first-run-permission')
    await button(app, 'Open System Settings').click(); await wait(6000); screen('system-settings'); await shot(app, 'first-run-permission-asked')
    await button(app, 'Continue without').click()
  }
  await today(app).waitFor(); await wait(1500); await shot(app, 'today-new-person')
  check('it records now', await until(async () => (await shell(app)).capture === 'running' && has(RECORDER), 30_000))
  await editor(75); screen('working')
  await app.reload().catch(() => {}); await today(app).waitFor(); await wait(2500); await shot(app, 'today-after-a-minute')
  check('a minute of work shows in Today', await app.locator('.session').count() > 0, (await app.getByRole('main').innerText()).replaceAll('\n', ' ').slice(0, 160))
  await app.getByRole('navigation').getByRole('button', { name: 'My timesheet' }).click(); await wait(2500); await shot(app, 'my-timesheet-new-person')
  const login = await app.evaluate(() => window.daylens.shell())
  say('shell: ' + JSON.stringify({ capture: login.capture, helper: login.helper, sync: login.workAccount?.sync }))
})

await step('Close and open again', async () => {
  check('closing stops everything', await closeAll(), running().slice(0, 3).join(' | '))
  const t = Date.now(); app = await openApp(); await today(app).waitFor()
  check('it opens again on the same person, still signed in', true, Math.round((Date.now() - t) / 1000) + ' s')
  await app.getByRole('navigation').getByRole('button', { name: /, account$/ }).click(); await app.getByRole('menuitem', { name: /^What .* sees$/ }).click(); await wait(1500); await shot(app, 'account')
  await app.getByRole('button', { name: 'Sign out' }).click().catch(() => {})
  await wait(8000); say('after Sign out the app is ' + (has(APP) ? 'open' : 'closed')); screen('signed-out')
  await closeAll(); app = await openApp(); await app.getByRole('textbox', { name: 'Work email' }).waitFor(); check('after Sign out it asks who you are', true)
})

await step('Someone with a month of work', async () => {
  await signIn(app, 'grace.mukamana@kestrelvale.example')
  await today(app).waitFor(); await wait(4000); await shot(app, 'today-grace')
  check('this morning is there', await app.locator('.session').count() > 0, (await app.getByRole('main').innerText()).replaceAll('\n', ' ').slice(0, 200))
  await app.locator('.session').first().click().catch(() => {}); await wait(1200); await shot(app, 'today-grace-session'); await app.keyboard.press('Escape')
  for (let i = 0; i < 4; i++) { await button(app, 'Previous day').click(); await app.getByRole('main').getByText(['Sunday, 27 December', 'Saturday, 26 December', 'Friday, 25 December', 'Thursday, 24 December'][i], { exact: true }).waitFor() }
  await wait(1500); await shot(app, 'thursday-grace')
  const full = (await app.getByRole('main').innerText()).replaceAll('\n', ' '); check('Thursday is a full day', /^Thursday, 24 December [6-9]h/.test(full), full.slice(0, 120))
  await app.getByLabel('Show', { exact: true }).getByText('Week', { exact: true }).click(); await wait(2500); await shot(app, 'week-grace')
  await app.getByLabel('Show', { exact: true }).getByText('Month', { exact: true }).click(); await wait(2500); await shot(app, 'month-grace')
  const nav = await app.getByRole('navigation').innerText(); say('places: ' + nav.replaceAll('\n', ', '))
  check('her work reached the server', await until(async () => /synced/.test((await shell(app)).workAccount?.sync?.state ?? ''), 60_000), JSON.stringify((await shell(app)).workAccount?.sync))
  await app.getByRole('navigation').getByRole('button', { name: 'My timesheet' }).click(); await wait(3000); await shot(app, 'my-timesheet-grace')
  await button(app, 'Previous week').click(); await wait(4000)
  await shot(app, 'my-timesheet-last-week')
  const boxes = await app.getByRole('main').getByRole('spinbutton').count()
  check('last week is filled in from her work', boxes > 3, boxes + ' entries')
  const send = app.getByRole('main').getByRole('button', { name: 'Send for approval' })
  await send.click(); await app.getByText('Waiting for approval').waitFor(); await wait(800); await shot(app, 'my-timesheet-sent'); check('she sends the week', true)
})

await step('The owner of a running firm', async () => {
  await pick('Paul Mwangi'); await wait(2000); await shot(tab, 'paul-overview'); check('this week has hours in it', !(await tab.locator('body').innerText()).includes('Nothing logged this week'))
  for (const [name, at] of [['approvals', '/timesheets'], ['people', '/people'], ['clients', '/clients'], ['directory', '/directory'], ['settings', '/settings'], ['reports', '/reports']]) {
    const r = await tab.goto(ORIGIN + at); await wait(1500); await shot(tab, 'paul-' + name); check(at + ' opens', r.status() < 400, String(r.status()))
  }
  check('no page error or server failure', !errors.length, errors.splice(0).slice(0, 4).join(' | '))
})

await step('Leaves nothing behind', async () => {
  await web.close()
  check('closing stops everything', await closeAll(), running().slice(0, 3).join(' | '))
  const items = spawnSync('osascript', ['-e', 'tell application "System Events" to get the name of every login item'], { encoding: 'utf8', timeout: 15_000 })
  say('login items: ' + (items.stdout || items.stderr || '').trim())
  check('no Daylens folder but its own', !existsSync(path.join(LIB, 'Daylens V2')) && !existsSync(path.join(LIB, 'Daylens V2 Shell')) && !existsSync(path.join(LIB, 'Daylens V2 Shell Enterprise')), readdirSync(LIB).filter((n) => /daylens/i.test(n)).join(', '))
  say('server log: ' + readFileSync(path.join(SERVER, 'log.txt'), 'utf8').split('\n').filter((l) => /error|fail/i.test(l)).slice(0, 8).join(' | '))
  say('size on disk: ' + execFileSync('du', ['-sh', F], { encoding: 'utf8' }).trim())
})
console.log(failed ? 'FAILED ' + failed : 'ALL PASSED')
process.exit(failed ? 1 : 0)
