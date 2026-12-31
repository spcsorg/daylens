// Switches between installed personal Daylens and Daylens Enterprise on a disposable Mac or Windows runner, with an invented account and
// invented browser history, and checks that only one ever records and neither record takes the other's pages.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'

assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted', 'only disposable GitHub runners')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
const WIN = process.platform === 'win32'

const out = process.env.OUT
const support = WIN ? process.env.APPDATA : path.join(os.homedir(), 'Library', 'Application Support')
const personal = { name: 'Daylens', id: 'com.daylens.desktop', port: 9333, folders: ['Daylens V2', 'Daylens V2 Shell'].map((f) => path.join(support, f)) }
const enterprise = { name: 'Daylens Enterprise', id: 'com.daylens.enterprise', port: 9334, folders: [path.join(support, 'Daylens V2 Shell Enterprise')] }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sh = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1e8 }).trim()
const say = (line) => { console.log(line); appendFileSync(path.join(out, 'results.txt'), line + '\n') }
async function until(what, f, ms = 60_000, every = 300) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) { try { const v = await f(); if (v) return v } catch (e) { last = e } await sleep(every) }
  throw new Error('timed out: ' + what + (last ? ' (' + last.message + ')' : ''))
}
const commands = () => WIN ? sh('tasklist', '/fo', 'csv', '/nh').split('\n').map((l) => l.split('"')[1]) : sh('/bin/ps', '-axo', 'command=').split('\n')
const has = (list, app, part = '') => WIN ? list.includes(app.name + '.exe') : list.some((l) => l.startsWith('/Applications/' + app.name + '.app/Contents/' + part))
const running = (app) => has(commands(), app)
// Each launch picks a free port and says which: a port used a moment ago can still be taken on Windows.
const portFile = (app) => path.join(support, app === personal ? 'Daylens V2 Shell' : 'Daylens V2 Shell Enterprise', 'DevToolsActivePort')
const forget = (app) => rmSync(portFile(app), { force: true })
const start = (app, ...args) => WIN ? void spawn(app === personal ? path.join(process.env.APPS, 'Daylens', 'Daylens.exe') : path.join(process.env.LOCALAPPDATA, 'Programs', 'daylens-enterprise', 'Daylens Enterprise.exe'), [...args, '--remote-debugging-port=0'], { detached: true, stdio: 'ignore' }).unref() : sh('/usr/bin/open', '/Applications/' + app.name + '.app', '--args', '--remote-debugging-port=0')

// The recorder of each, looked for all the way through.
let looks = 0, both = 0
const recorders = setInterval(() => { try { const l = commands(); looks++; if (WIN ? l.filter((n) => n === 'daylens-capture-windows.exe').length > 1 : has(l, personal, 'Helpers/') && has(l, enterprise, 'Helpers/')) both++ } catch {} }, WIN ? 1000 : 200)

async function page(app) {
  const target = await until(app.name + ' window', async () => (await (await fetch(`http://127.0.0.1:${readFileSync(portFile(app), 'utf8').split('\n')[0].trim()}/json`)).json()).find((t) => t.type === 'page' && t.url.includes('index.html')))
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('no debugger')) })
  let n = 0
  const waiting = new Map()
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id) }
  const send = (method, params = {}) => Promise.race([new Promise((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })) }), sleep(5000).then(() => ({}))])
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'script failed')
    return r.result?.result?.value
  }
  const press = (text) => js(`(() => { const b = [...document.querySelectorAll('button')].find((b) => (b.textContent.trim() === ${JSON.stringify(text)} || b.getAttribute('aria-label') === ${JSON.stringify(text)}) && !b.disabled); b?.click(); return !!b })()`)
  const enter = async () => { for (const type of ['rawKeyDown', 'char', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'char' && { text: '\r' }) }) }
  // The click can close this renderer before it can reply. Verify the target first and the result from outside it.
  const openPersonal = async (from) => {
    const point = await until('visible return button on ' + from, () => js(`(() => {
      const b = [...document.querySelectorAll('button:enabled')].find(b => b.textContent.trim() === 'Open personal Daylens')
      if (!b?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null
      const box = b.getBoundingClientRect()
      const x = box.left + box.width / 2, y = box.top + box.height / 2
      return b.contains(document.elementFromPoint(x, y)) ? { x, y } : null
    })()`))
    const down = await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 })
    assert.ok(down.result, 'pressed Open personal Daylens on ' + from)
    await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 })
  }
  return { js, press, enter, openPersonal, type: (text) => send('Input.insertText', { text }), shell: () => js('window.daylens.shell()'), text: () => js('document.body.innerText'),
    at: () => js('[screenX, screenY, outerWidth, outerHeight].join()'), screen: () => js("document.querySelector('nav [aria-current=page]')?.getAttribute('aria-label')"), close: () => ws.close() }
}

const files = (dir) => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort() : []
const fingerprint = (app) => Object.fromEntries(app.folders.flatMap(files).map((f) => [f.slice(support.length + 1), createHash('sha256').update(readFileSync(f)).digest('hex')]))
const database = (app) => app.folders.flatMap(files).find((f) => f.endsWith('daylens-v2.sqlite'))
const sql = (app, q) => { const db = new DatabaseSync(database(app), { readOnly: true }); try { return db.prepare(q).all().map((r) => Object.values(r).join('|')).join('\n') } finally { db.close() } }
const exec = (q) => { const db = new DatabaseSync(history); try { db.exec(q) } finally { db.close() } }
const pages = (app) => sql(app, "SELECT DISTINCT title FROM observations WHERE kind = 'visit' ORDER BY title").split('\n').filter(Boolean)

const chrome = WIN ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data') : path.join(support, 'Google', 'Chrome')
const history = path.join(chrome, 'Default', 'History')
function visit(title) {
  const at = BigInt(Date.now()) * 1000n + 11_644_473_600_000_000n
  exec(`INSERT INTO urls (url, title) VALUES ('https://${title.replaceAll(' ', '-')}.example/', '${title}'); INSERT INTO visits (url, visit_time, transition) VALUES (last_insert_rowid(), ${at}, 805306368);`)
}

async function selectEdition(w, word, to, choice = 'Switch only') {
  await until('Search', () => w.press('Search'))
  await until('the field', () => w.js("document.activeElement?.tagName === 'INPUT'"))
  await w.type(word)
  await sleep(500)
  await w.enter()
  await sleep(800)
  assert.ok(running(to === enterprise ? personal : enterprise) && !running(to), 'the choice leaves both histories alone')
  forget(to)
  const began = Date.now()
  await until(choice, () => w.press(choice))
  return began
}

/** The word and Enter in Search, then Switch only. The answer is how long until the other's window was there. */
async function change(w, word, to) {
  const from = await w.at()
  const began = await selectEdition(w, word, to)
  const next = await page(to)
  const took = Date.now() - began
  w.close()
  await until('the one left has closed', () => !running(to === enterprise ? personal : enterprise), 20_000)
  await sleep(1000)
  assert.equal(await next.at(), from, 'same place and size')
  return { next, took, at: from }
}

try {
  mkdirSync(path.dirname(history), { recursive: true })
  writeFileSync(path.join(chrome, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Invented' } } } }))
  exec("CREATE TABLE urls (id INTEGER PRIMARY KEY AUTOINCREMENT, url LONGVARCHAR, title LONGVARCHAR, hidden INTEGER DEFAULT 0 NOT NULL); CREATE TABLE visits (id INTEGER PRIMARY KEY AUTOINCREMENT, url INTEGER NOT NULL, visit_time INTEGER NOT NULL, transition INTEGER DEFAULT 0 NOT NULL, originator_cache_guid TEXT DEFAULT ''); CREATE TABLE visit_source (id INTEGER PRIMARY KEY, source INTEGER NOT NULL);")
  mkdirSync(personal.folders[1], { recursive: true })
  writeFileSync(path.join(personal.folders[1], 'shell.json'), JSON.stringify({ onboarded: true, appearance: 'system', sharing: false }))

  start(personal)
  let p = await page(personal)
  await until('personal records', async () => (await p.shell()).capture === 'running' && database(personal))
  assert.equal((await p.shell()).other_app, false)
  await sleep(1500)
  visit('garden plan')
  await until('personal keeps its page', () => pages(personal).includes('garden plan'), 120_000)
  say('PASS personal records before Enterprise is installed')

  await until('Search', () => p.press('Search'))
  await until('Search input', () => p.js("document.activeElement?.tagName === 'INPUT'"))
  await p.type('enterprise')
  await sleep(500)
  assert.ok(!(await p.text()).includes('Install Daylens Enterprise?'))
  await p.enter()
  await until('Enterprise installer', () => p.press('Install'))
  let e = await page(enterprise)
  assert.equal((await p.shell()).capture, 'running')
  if (WIN) {
    await until('sign-in with personal available', async () => {
      const state = await e.shell()
      return state.other_app && state.workAccount && !state.workAccount.member
    })
    await e.openPersonal('sign-in')
    await until('cancelled sign-in closes Enterprise', () => !running(enterprise), 20_000)
    e.close()
    await until('personal remains open', async () => (await p.shell()).capture === 'running' && (await p.shell()).other_app)
    await until('personal is ready after cancelling', async () => {
      const install = (await p.shell()).enterprise_install
      return !install.step && !install.failed && await p.js("document.visibilityState === 'visible' && !document.querySelector('[role=dialog]')")
    })
    assert.equal(database(enterprise), undefined)
    assert.deepEqual(pages(personal), ['garden plan'])
    say('PASS opening personal from sign-in leaves Enterprise without a record')
    await selectEdition(p, 'enterprise', enterprise, 'Review history')
    e = await page(enterprise)
  }
  await until('email fallback', () => e.press('Use an email code instead'))
  await until('sign-in page', () => e.js("!!document.querySelector('input[type=email]')"))
  assert.ok((await e.text()).includes('Open personal Daylens'))
  await e.js("document.querySelector('input[type=email]').focus()")
  await e.type('staff@example.test')
  await until('Continue', () => e.press('Continue'))
  await until('code page', () => e.js("!!document.querySelector('input[autocomplete=one-time-code]')"))
  await e.js("document.querySelector('input[autocomplete=one-time-code]').focus()")
  await e.type('123456')
  for (let i = 0; i < 12 && !(await e.text()).includes('Start Daylens'); i++) { await e.press('Continue'); await sleep(1500) }
  await until('Start Daylens page', async () => (await e.text()).includes('Start Daylens'))
  visit('before start')
  await until('personal keeps the page during sign-in', () => pages(personal).includes('before start'), 120_000)
  await sleep(6000)
  assert.equal(database(enterprise), undefined, 'Enterprise kept a record before Start')
  assert.equal((await p.shell()).capture, 'running')
  say('PASS personal kept recording through sign-in and Enterprise kept nothing before Start Daylens')
  await until('Start', () => e.press('Start Daylens'))
  await until('personal closes after Start', () => !running(personal), 20_000)
  p.close()
  await until('Enterprise records', async () => (await e.shell()).capture === 'running' && database(enterprise))
  await until('welcome finished', async () => {
    if ((await e.shell()).onboarded) return true
    if (!(await e.press('Continue')) && !(await e.press('Continue without'))) await e.press('Open System Settings')
    await sleep(1500)
  })
  await until('leave personal history behind', () => e.press('Skip'))
  visit('kestrel payroll')
  if (WIN) await sleep(70_000)
  else await until('Enterprise keeps its page', () => pages(enterprise).includes('kestrel payroll'), 120_000)
  assert.deepEqual(pages(enterprise), WIN ? [] : ['kestrel payroll'])
  for (const app of [personal, enterprise]) {
    await until(app.name + ' recorder heartbeat', () => Number(sql(app, 'SELECT count(*) FROM capture_runs WHERE last_heartbeat_wall_ms > started_wall_ms')) > 0)
  }
  if (WIN) say('PASS both recorders sent heartbeats and Enterprise kept no browser history')
  else say('PASS Enterprise’s record starts with its own page: none from personal, none from before Start')

  await until('Apps', () => e.press('Apps'))
  await e.js('resizeTo(1000, 640); moveTo(40, 50)')
  await sleep(1500)
  let r = await change(e, 'Individual', personal)
  p = r.next
  await until('personal records again', async () => (await p.shell()).capture === 'running')
  say(`PASS Individual and Switch only: personal opened in ${r.took} ms at ${r.at}`)
  const away = fingerprint(enterprise)
  assert.ok(Object.keys(away).length > 3)
  visit('seed shop')
  await until('personal keeps its page', () => pages(personal).includes('seed shop'), 120_000)
  assert.deepEqual(pages(personal), ['before start', 'garden plan', 'seed shop'])
  assert.deepEqual(fingerprint(enterprise), away)
  say(`PASS personal has only its own pages, and all ${Object.keys(away).length} files of Enterprise are unchanged`)

  await until('Chat', () => p.press('Chat'))
  await sleep(500)
  r = await change(p, 'enterprise', enterprise)
  e = r.next
  await until('Enterprise records again', async () => (await e.shell()).capture === 'running')
  assert.equal(await e.screen(), 'Apps')
  assert.ok((await e.shell()).workAccount.member)
  say(`PASS Enterprise and Switch only: Enterprise opened in ${r.took} ms at ${r.at}, signed in, on Apps where it was left`)
  visit('kestrel invoices')
  if (WIN) await sleep(5000)
  else await until('Enterprise keeps its page', () => pages(enterprise).includes('kestrel invoices'), 120_000)
  assert.deepEqual(pages(enterprise), WIN ? [] : ['kestrel invoices', 'kestrel payroll'])
  r = await change(e, 'Individual', personal)
  p = r.next
  await until('personal records again', async () => (await p.shell()).capture === 'running')
  assert.equal(await p.screen(), 'Chat')
  await sleep(65_000)
  assert.deepEqual(pages(personal), ['before start', 'garden plan', 'seed shop'])
  say('PASS after four switches each record has only its own pages, and personal came back on Chat')

  if (WIN) {
    e = (await change(p, 'enterprise', enterprise)).next
    await until('signed-in Enterprise resumes', async () => (await e.shell()).capture === 'running')
    const label = (await e.shell()).workAccount.member.name + ', account'
    await until('account menu', () => e.press(label))
    forget(personal)
    await e.openPersonal('the account menu')
    p = await page(personal)
    await until('Enterprise leaves the screen', () => !running(enterprise), 20_000)
    e.close()
    await until('personal resumes', async () => (await p.shell()).capture === 'running')
    assert.deepEqual(pages(personal), ['before start', 'garden plan', 'seed shop'])
    assert.deepEqual(pages(enterprise), [])
    say('PASS opening personal from the signed-in account menu keeps both records separate')
  }

  // Both opened at once: one stays.
  start(enterprise); start(personal)
  await sleep(20_000)
  const l = commands()
  assert.equal(Number(has(l, personal)) + Number(has(l, enterprise)), 1)
  say('PASS both opened at once: only one stays, ' + (has(l, personal) ? 'personal' : 'Enterprise'))

  // Killed with no chance to tidy up. What is opened before the other starts belongs to neither.
  const last = has(l, personal) ? personal : enterprise, next = last === personal ? enterprise : personal
  await until('the one that stayed records', async () => { const w = await page(last); const s = await w.shell(); w.close(); return s.capture === 'running' })
  await sleep(3000)
  if (WIN) sh('taskkill', '/f', '/im', last.name + '.exe')
  else try { sh('/usr/bin/pkill', '-9', '-f', '^/Applications/' + last.name + '.app/Contents/') } catch {}
  await until('it is gone', () => !running(last))
  visit('nobody was open')
  await sleep(3000)
  start(next)
  const w = await page(next)
  await until('the other records after a crash', async () => (await w.shell()).capture === 'running')
  await sleep(3000)
  visit(next === enterprise ? 'kestrel audit' : 'bulb order')
  if (!WIN || next === personal) await until('its own page', () => pages(next).includes(next === enterprise ? 'kestrel audit' : 'bulb order'), 120_000)
  assert.ok(!pages(next).includes('nobody was open'), 'took a page from before it was opened')
  assert.ok(!pages(enterprise).some((t) => /garden|seed|bulb/.test(t)) && !pages(personal).some((t) => t.includes('kestrel')))
  w.close()
  say(`PASS ${last.name} was killed, ${next.name} opened after it and took nothing from before`)

  if (WIN) {
    // Both open at login: the one in use last stays.
    sh('taskkill', '/f', '/im', next.name + '.exe')
    await until('it is gone', () => !running(next))
    await sleep(3000)
    start(last, '--at-login'); start(next, '--at-login')
    await until('one stays', () => running(next) && !running(last), 40_000)
    await sleep(20_000)
    assert.ok(running(next) && !running(last))
    say(`PASS both opened at login: ${next.name}, the one in use last, stays`)
  }

  const runs = (app) => sql(app, 'SELECT started_wall_ms, coalesce(ended_wall_ms, last_heartbeat_wall_ms, started_wall_ms) FROM capture_runs').split('\n').filter(Boolean).map((x) => x.split('|').map(Number))
  for (const [a, b] of runs(personal)) for (const [c, d] of runs(enterprise)) assert.ok(b <= c || d <= a, `both recorded: ${a}-${b} and ${c}-${d}`)
  assert.ok(looks > 60); assert.equal(both, 0)
  say(`PASS only one ever recorded: ${runs(personal).length} and ${runs(enterprise).length} recordings with no overlap, and never two recorders in ${looks} looks`)
  say('ALL-OK')
} catch (error) {
  say('FAILED ' + error.stack)
  process.exitCode = 1
}
clearInterval(recorders)
if (WIN) for (const n of ['Daylens.exe', 'Daylens Enterprise.exe']) try { sh('taskkill', '/f', '/t', '/im', n) } catch {}
process.exit()
