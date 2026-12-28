// Uses Daylens TEST as Tonny will, beside the public Daylens, and checks that nothing of the real one's changed. For a
// throwaway GitHub Mac only.
import { chromium } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, lstatSync, readlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('only on GitHub')
const H = os.homedir(), LIB = path.join(H, 'Library', 'Application Support'), ROOT = path.join(LIB, 'Daylens TEST')
const TEST = path.join(H, 'Applications', 'Daylens TEST.app'), REAL = '/Applications/Daylens.app'
const OUT = path.resolve('shots'); mkdirSync(OUT, { recursive: true })
let failed = 0, shots = 0
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const say = (t) => console.log(new Date().toISOString().slice(11, 19), t)
const check = (what, ok, detail = '') => { say(`${ok ? 'PASS' : 'FAIL'}  ${what}  ${detail}`); if (!ok) failed++; return !!ok }
const until = async (f, ms, every = 400) => { for (const end = Date.now() + ms; Date.now() < end; await wait(every)) { const v = await Promise.resolve().then(f).catch(() => null); if (v) return v } return null }
const run = (c, ...a) => { const r = spawnSync(c, a, { encoding: 'utf8', timeout: 40_000 }); return (r.stdout ?? '') + (r.stderr ?? '') }
const ps = () => execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n')
const of = (app) => ps().filter((l) => l.includes(app + '/Contents/'))
const main = (app) => of(app).filter((l) => l.trim().replace(/^\d+ /, '').split(' --')[0] === path.join(app, 'Contents', 'MacOS', path.basename(app, '.app')))
const name = (n) => path.join(OUT, String(++shots).padStart(2, '0') + '-' + n + '.png')
const screen = (n) => spawnSync('screencapture', ['-x', name('screen-' + n)])
const shot = (page, n) => page.screenshot({ path: name(n) }).catch((e) => say('no picture of ' + n + ': ' + e.message.split('\n')[0]))
const button = (page, label) => page.getByRole('button', { name: label, exact: true })
const step = async (title, f) => { say('== ' + title); try { await f() } catch (e) { check(title, false, e.message.split('\n').slice(0, 6).join(' | ')); screen('failed'); if (page) await shot(page, 'failed') } }
const quit = async (app) => { run('osascript', '-e', `quit app "${app}"`); return until(() => of(app).length === 0, 30_000) }
const q = (sql) => run('sqlite3', '-readonly', '-cmd', '.timeout 8000', path.join(LIB, 'Daylens V2', 'daylens-v2.sqlite'), sql).trim()

function files(root, into) {
  const st = lstatSync(root, { throwIfNoEntry: false })
  if (!st) return void into.set(root, 'none')
  if (st.isSymbolicLink()) return void into.set(root, 'link ' + readlinkSync(root))
  if (st.isDirectory()) { into.set(root, 'folder'); for (const n of readdirSync(root)) if (path.join(root, n) !== ROOT) files(path.join(root, n), into); return }
  if (!st.isFile()) return
  try { into.set(root, createHash('sha256').update(readFileSync(root)).digest('hex').slice(0, 16) + ' ' + st.mtimeMs) } catch { into.set(root, 'unreadable') }
}
const HOSTS = () => run('bash', '-c', `find "${LIB}" -path "*NativeMessagingHosts*" -not -path "${ROOT}/*"`).split('\n').filter(Boolean)
/** Everything of the real Daylens's, and everything on this Mac it shares with others. */
function real() {
  const f = new Map()
  for (const r of [REAL, path.join(LIB, 'Daylens V2'), path.join(LIB, 'Daylens V2 Shell'), path.join(LIB, 'Claude'), path.join(LIB, 'daylens-v2'), path.join(H, '.claude.json'), path.join(H, '.claude'), path.join(H, '.codex'), path.join(H, 'Library', 'LaunchAgents'), path.join(H, 'Library', 'Preferences', 'com.daylens.desktop.plist'), path.join(H, 'Library', 'Caches', 'daylens-v2-updater'), ...HOSTS()]) files(r, f)
  const tcc = (db) => run('sudo', 'sqlite3', db, "SELECT service,client,auth_value FROM access WHERE client LIKE '%daylens%' ORDER BY 1,2")
  f.set('permissions', tcc('/Library/Application Support/com.apple.TCC/TCC.db') + tcc(path.join(LIB, 'com.apple.TCC', 'TCC.db')))
  f.set('keychain', run('security', 'dump-keychain').split('\n').filter((l) => /"svce"|"acct"/.test(l)).sort().join('\n'))
  f.set('login items', run('bash', '-c', 'sudo sfltool dumpbtm 2>/dev/null | grep -iE "name:|identifier:|disposition:" | grep -i -A1 daylens'))
  f.set('clipboard', run('pbpaste'))
  return f
}
const differ = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const support = () => readdirSync(LIB).concat(readdirSync(path.join(H, 'Library', 'Preferences')), readdirSync(path.join(H, 'Library', 'Caches')), readdirSync(path.join(H, 'Library', 'Logs')), readdirSync(H))

let page, browser
async function openTest() {
  run('open', '-a', TEST, '--args', '--remote-debugging-port=9333')
  if (!(await until(() => fetch('http://127.0.0.1:9333/json/version').then((r) => r.ok), 60_000))) throw new Error('the app opened no window')
  browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  page = await until(() => browser.contexts()[0]?.pages()[0], 30_000)
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (e) => check('no error on the page', false, e.message))
}
const closeTest = async () => { await browser?.close().catch(() => {}); page = browser = undefined; return quit(TEST) }
const place = (label) => page.getByRole('navigation').getByRole('button', { name: label }).first()

say('macOS ' + run('sw_vers', '-productVersion').trim() + ', ' + new Date().toString())
let before
await step('The real Daylens records, then closes', async () => {
  const t = Date.now()
  run('open', '-a', REAL); check('it opens', await until(() => main(REAL).length === 1, 40_000)); await wait(20_000)
  for (const a of ['TextEdit', 'Calculator', 'Finder']) { run('open', '-a', a); await wait(5000) }
  say('rows it recorded: ' + q(`SELECT count(*) FROM observations WHERE recorded_wall_ms>=${t}`)); screen('real')
  check('it closes', await quit(REAL)); await wait(3000)
  before = real(); say(`${before.size} things of its own noted; permissions: ${before.get('permissions').trim().replaceAll('\n', ' ')}`)
})
const lib = support()
const trace = path.resolve('trace.txt'), tracer = spawn('sudo', ['fs_usage', '-w', '-f', 'filesys'], { stdio: ['ignore', 'pipe', 'ignore'] })
tracer.stdout.pipe(spawn('grep', ['Daylens TES'], { stdio: ['pipe', openSync(trace, 'w'), 'ignore'] }).stdin)
await wait(3000)

await step('Double-click', async () => {
  const t = Date.now(); run('open', TEST)
  check('it opens', await until(() => main(TEST).length === 1 && existsSync(path.join(ROOT, 'day.json')), 40_000), Math.round((Date.now() - t) / 1000) + ' s'); await wait(9000); screen('opened')
  run('open', TEST); await wait(3000); check('a second double-click opens no second one', main(TEST).length === 1, String(main(TEST).length))
  check('it closes', await closeTest())
})
await step('First run', async () => {
  await openTest()
  await page.getByRole('heading', { name: 'Let Daylens see your windows' }).waitFor(); await wait(2500)
  const boat = page.locator('.daylight-boat'), at = async () => { const b = await boat.boundingBox(); return [b.x, b.y].map((n) => n.toFixed(2)).join() + ' ' + await boat.evaluate((e) => getComputedStyle(e).transform) }
  const clip = async (y, h) => createHash('sha256').update(await page.screenshot({ clip: { x: 0, y, width: 400, height: h } })).digest('hex')
  const size = await page.evaluate(() => [innerWidth, innerHeight]); say('window ' + size.join(' by '))
  await shot(page, 'first-1')
  const sun = page.locator('.daylight-sun')
  await sun.hover()
  await wait(600)
  const g1 = await clip(size[1] - 160, 160)
  await page.mouse.move(12, size[1] - 40, { steps: 8 })
  await wait(600)
  const g2 = await clip(size[1] - 160, 160)
  await sun.hover()
  await wait(600)
  const [b1, w1] = [await at(), await clip(size[1] * 0.45, 120)]
  const box = await sun.boundingBox()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + (Number(await sun.getAttribute('aria-valuenow')) > 50 ? -135 : 135), box.y + box.height / 2, { steps: 10 })
  await page.mouse.up()
  await wait(600)
  const hull = await boat.boundingBox()
  await boat.hover()
  await page.mouse.down()
  await page.mouse.move(hull.x + hull.width / 2 - 70, hull.y + hull.height / 2 + 30, { steps: 12 })
  await page.mouse.up()
  await wait(600)
  await shot(page, 'first-2')
  const [b2, w2] = [await at(), await clip(size[1] * 0.45, 120)]
  check('the boat moves', b1 !== b2, b1 + ' then ' + b2); check('the water moves', w1 !== w2); check('the flowers move', g1 !== g2)
  await button(page, 'Open System Settings').click(); await wait(2000); await shot(page, 'permission-asked')
  check('System Settings stays closed', !run('pgrep', '-x', 'System Settings').trim())
  await button(page, 'Continue').click(); await page.getByRole('heading', { name: 'Choose an AI' }).waitFor(); await wait(2500); await shot(page, 'choose-ai')
  await page.locator('.chat-choice', { hasText: 'Claude' }).getByRole('button').click(); await wait(800); await shot(page, 'ai-chosen')
  await button(page, 'Open Today').click(); await place('Today').waitFor(); await wait(3000); await shot(page, 'today')
  say('Today says: ' + (await page.getByRole('main').innerText()).replaceAll('\n', ' ').slice(0, 300))
})
await step('Every place in it', async () => {
  const names = (await page.getByRole('navigation').first().getByRole('button').allInnerTexts()).map((t) => t.split('\n')[0].trim()).filter(Boolean); say('places: ' + names.join(', '))
  for (const scope of ['Week', 'Month', 'Day']) { await page.getByLabel('Show', { exact: true }).getByText(scope, { exact: true }).click(); await wait(1800); await shot(page, scope.toLowerCase()) }
  for (const n of names.filter((n) => n !== 'Today')) { await place(n).click(); await wait(1800); await shot(page, n.toLowerCase().replace(/[^a-z]+/g, '-')) }
  await place('Chat').click()
  for (const asked of ['What did I do today?', 'Make a chart of this month', 'What is the capital of France?']) {
    await page.keyboard.press('Meta+n').catch(() => {}); const box = page.getByRole('textbox').last(); await box.click(); await box.fill(asked); await box.press('Enter'); await wait(9000)
    const text = await page.locator('.chat-main').innerText(); say(asked + ' -> ' + text.replaceAll('\n', ' ').slice(-260)); await shot(page, 'chat')
  }
})
await step('What it refuses', async () => {
  const act = (a) => page.evaluate((a) => window.daylens.action(a), a)
  for (const a of [{ a: 'login_item', on: true }, { a: 'open_login_items' }, { a: 'open_url', url: 'https://docs.google.com/document/d/spring-pricing-memo/edit' }, { a: 'open_app', id: 'com.apple.mail' }, { a: 'ai_key_save', key: 'sk-ant-invented' }, { a: 'ai_select', provider: 'claude' }]) { const r = await act(a); check('refuses ' + a.a, r.ok === false, r.error) }
  const apps = await act({ a: 'assistant_apps' }); say('assistants it sees: ' + JSON.stringify(apps.result))
  const joined = await act({ a: 'assistant_connect', id: 'claude', on: true }); check('connecting Claude writes only its own copy', joined.ok && existsSync(path.join(ROOT, 'home', 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')))
  const tools = await act({ a: 'assistant_test' }); check('its own connection answers', tools.ok, JSON.stringify(tools).slice(0, 120))
  const shell = await page.evaluate(() => window.daylens.shell()); say('shell: ' + JSON.stringify(shell)); check('it records its invented windows', shell.capture === 'running' && shell.helper.running)
  await page.evaluate(() => window.daylens.action({ a: 'browser_hosts_retry' }))
})
await step('Open again', async () => {
  check('it closes', await closeTest()); await openTest(); await place('Today').waitFor(); check('setup stays done', true); await wait(2000); await shot(page, 'opened-again')
  const r = run('osascript', '-e', 'tell application "System Events" to tell process "Daylens TEST" to click menu item "Start Again from the First Screen" of menu 1 of menu bar item 2 of menu bar 1'); await browser.close().catch(() => {}); page = undefined
  await wait(12_000); screen('started-again'); const again = JSON.parse(readFileSync(path.join(ROOT, 'shell', 'shell.json'), 'utf8')); check('Start Again goes back to the first screen', main(TEST).length === 1 && again.onboarded === false, r.trim() + ' ' + JSON.stringify(again))
  check('it closes', await closeTest())
})
await step('Nothing of the real one’s changed', async () => {
  await wait(2000); spawnSync('sudo', ['pkill', '-INT', 'fs_usage']); await wait(2000)
  const changed = differ(before, real()); check('its app, record, settings, permissions, login item, keys, browser and Claude connections are byte for byte the same', changed.length === 0, `${before.size} compared. ` + changed.slice(0, 12).join(' | '))
  const lines = readFileSync(trace, 'utf8').split('\n').filter((l) => /Daylens TEST(\s+He\w*)?\.\d+\s*$/.test(l) || /Daylens TES\S*\s*$/.test(l)); say(`${lines.length} file events by Daylens TEST traced`)
  const dirs = new Map(), outside = []
  for (const l of lines) {
    const tid = l.trim().split('.').at(-1)
    const fd = l.match(/\b(openat|open|close|dup2?)\s+F=(\d+)\s/)
    const relative = l.match(/\b(?:openat|unlinkat)\b.*\[(\d+)\]\/(.+?)\s+\d+\.\d+\s/)
    const base = relative && dirs.get(tid + ':' + relative[1])
    const resolved = base && path.resolve(base, relative[2])
    if (fd) {
      const key = tid + ':' + fd[2]
      dirs.delete(key)
      const absolute = l.match(/(\/Users\/.+?)\s+\d+\.\d+\s/)?.[1]
      const target = relative ? resolved : absolute
      if (fd[1].startsWith('open') && target) dirs.set(key, path.normalize(target))
    }
    if (!/Daylens V2|\/Applications\/Daylens\.app|Keychains|NativeMessagingHosts|\.claude|claude_desktop|daylens-v2|History/.test(l) || l.includes(ROOT + '/')) continue
    if (relative) say(`${l.trim()} resolved: ${resolved}`)
    if (resolved?.startsWith(ROOT + '/')) continue
    if (/\sgetattrlist\s+\/Users\/runner\/Library\/Keychains(?:\/login\.keychain-db)?\s/.test(l)) {
      say('Keychain file metadata only: ' + l.trim())
      continue
    }
    outside.push(l)
  }
  check('it opened none of them either', lines.length > 100 && outside.length === 0, outside.join('\n'))
  say('new in the home folders: ' + support().filter((n) => !lib.includes(n)).join(', '))
})
await step('Both open, side by side', async () => {
  run('open', '-a', REAL); await until(() => main(REAL).length === 1, 40_000); await wait(12_000); const first = main(REAL)[0]
  const before = q('SELECT count(*),max(id) FROM observations'); await openTest(); await wait(6000)
  check('both are running', main(REAL).length === 1 && main(TEST).length === 1); await wait(1000); screen('side-by-side')
  const t = Date.now(); for (const a of ['TextEdit', 'Calculator', TEST, 'TextEdit']) { run('open', '-a', a); await wait(5000) }
  const n = q(`SELECT count(*) FROM observations WHERE recorded_wall_ms>=${t}`); check('the real one keeps recording', Number(n) > 0, n + ' rows'); say('real one before: ' + before + '; what it now holds of TEST: ' + q("SELECT DISTINCT app_id||' '||app_name FROM observations WHERE app_name LIKE '%TEST%'"))
  check('its recorder is alive', Number(q("SELECT strftime('%s','now')-last_heartbeat_wall_ms/1000 FROM capture_runs ORDER BY id DESC LIMIT 1")) < 60)
  check('TEST closes', await closeTest()); await wait(2000); check('the real one stays open, never restarted', main(REAL)[0] === first); check('its record is whole', q('PRAGMA integrity_check') === 'ok')
})
console.log(failed ? 'FAILED ' + failed : 'ALL PASSED')
process.exit(failed ? 1 : 0)
