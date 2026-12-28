// Opens the candidate's first run in a throwaway home beside the installed app, moves the lake by hand, films it, and
// checks that the installed app's own things didn't change.
import { chromium } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (process.env.GITHUB_ACTIONS !== 'true') throw Error('GitHub only')
const OUT = process.env.GITHUB_WORKSPACE + '/out', FILM = OUT + '/film'; mkdirSync(FILM, { recursive: true })
const APP = '/Applications/Daylens.app', H = os.homedir(), A = H + '/Library/Application Support', LOOK = H + '/look'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const run = (c, ...a) => spawnSync(c, a, { encoding: 'utf8' }).stdout ?? ''
const mains = () => run('pgrep', '-f', '^/Applications/Daylens\\.app/Contents/MacOS/Daylens').trim().split('\n').filter(Boolean)
const q = (s) => execFileSync('sqlite3', ['-readonly', '-cmd', '.timeout 8000', A + '/Daylens V2/daylens-v2.sqlite', s], { encoding: 'utf8' }).trim()
let failed = 0
const check = (n, ok, d = '') => { console.log((ok ? '  ok   ' : '  FAIL ') + n + (d ? '  ' + d : '')); if (!ok) failed++ }
const sha = (b) => createHash('sha256').update(b).digest('hex').slice(0, 16)
const file = (p) => (existsSync(p) ? sha(readFileSync(p)) : 'none')
const socket = path.join(run('getconf', 'DARWIN_USER_TEMP_DIR').trim(), 'daylens-v2', 'browser.sock')
const own = () => ({
  settings: file(A + '/Daylens V2 Shell/shell.json'), claude: file(A + '/Claude/claude_desktop_config.json'), claudeCode: file(H + '/.claude.json'),
  browserHosts: run('bash', '-c', 'cat "' + A + '"/Google/Chrome/NativeMessagingHosts/* 2>/dev/null | shasum'), launchAgents: run('ls', H + '/Library/LaunchAgents'),
  browserSocket: existsSync(socket) ? String(statSync(socket).ino) : 'none', exclusions: q('SELECT count(*) FROM exclusions'),
})

execFileSync('open', ['-g', APP]); for (let i = 0; i < 60 && !mains().length; i++) await wait(1000)
await wait(20_000)
const real = mains()[0], before = own(), newest = Number(q('SELECT max(id) FROM observations')), sums = q('SELECT count(*),sum(id),sum(event_wall_ms) FROM observations WHERE id<=' + newest)
check('the installed app is open', mains().length === 1)

mkdirSync(LOOK)
execFileSync('open', ['-n', '--env', 'HOME=' + LOOK, '-a', APP, '--args', '--remote-debugging-port=9444'])
let browser, page
for (let i = 0; i < 120 && !page; i++) { await wait(500); try { browser ??= await chromium.connectOverCDP('http://127.0.0.1:9444'); page = browser.contexts()[0]?.pages()[0] } catch {} }
if (!page) { check('the first run opens', false, mains().join(' ')); process.exit(1) }
page.setDefaultTimeout(15_000)
await page.locator('.daylight-boat').waitFor(); await page.locator('h1').first().waitFor(); await wait(3000)
check('the first run opens beside it', mains().length === 2 && existsSync(LOOK + '/Library/Application Support/Daylens V2 Shell'), await page.locator('h1').first().innerText())
const [W, HT] = await page.evaluate(() => [innerWidth, innerHeight]); console.log('window ' + W + ' by ' + HT)
const sun = page.locator('.daylight-sun'), boat = page.locator('.daylight-boat')
const flowers = async () => sha(await page.screenshot({ clip: { x: 0, y: HT - 160, width: 400, height: 160 } }))
const water = async () => sha(await page.screenshot({ clip: { x: 0, y: Math.round(HT * 0.45), width: 400, height: 120 } }))
const at = async () => { const b = await boat.boundingBox(); return Math.round(b.x) + ',' + Math.round(b.y) }

await page.mouse.move(W - 40, 40); await wait(1500)
const rest = [await flowers(), await water()]; await wait(4000)
const still = [await flowers(), await water()]
console.log('  note untouched for 4 seconds: flowers ' + (rest[0] === still[0] ? 'still' : 'moving') + ', water ' + (rest[1] === still[1] ? 'still' : 'moving'))
await page.screenshot({ path: OUT + '/lake-1-untouched.png' })
await page.mouse.move(60, HT - 60, { steps: 15 }); await page.mouse.move(300, HT - 50, { steps: 25 }); await wait(250)
const touched = await flowers(); await page.screenshot({ path: OUT + '/lake-2-flowers-touched.png' })
check('the flowers move when touched', touched !== still[0])

const cdp = await page.context().newCDPSession(page), frames = []
cdp.on('Page.screencastFrame', (f) => { const n = path.join(FILM, String(frames.length).padStart(5, '0') + '.jpg'); writeFileSync(n, Buffer.from(f.data, 'base64')); frames.push([n, f.metadata.timestamp]); void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }) })
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 })
const glide = async (x0, y0, x1, y1, ms, bend = 0) => { const n = Math.round(ms / 25); for (let i = 1; i <= n; i++) { const t = i / n, e = t * t * (3 - 2 * t); await page.mouse.move(x0 + (x1 - x0) * e, y0 + (y1 - y0) * e + Math.sin(Math.PI * e) * bend); await wait(18) } }
await glide(40, HT - 40, 400, HT - 60, 2200); await glide(400, HT - 60, 80, HT - 45, 2000)
const b0 = await at(); let b = await boat.boundingBox(); const bx = b.x + b.width / 2, by = b.y + b.height / 2
await glide(80, HT - 45, bx, by, 900); await page.mouse.down(); await glide(bx, by, bx - 120, by + 30, 1800, 25); await glide(bx - 120, by + 30, bx + 60, by + 10, 2200, 20); await page.mouse.up(); await wait(600)
check('the boat sails where it is dragged', b0 !== (await at()), b0 + ' then ' + (await at())); await page.screenshot({ path: OUT + '/lake-3-boat-moved.png' })
b = await sun.boundingBox(); const w0 = await water(), sx = b.x + b.width / 2, sy = b.y + b.height / 2, v0 = await sun.getAttribute('aria-valuetext'), to = Number(await sun.getAttribute('aria-valuenow')) > 50 ? -170 : 170
await page.mouse.move(sx, sy, { steps: 12 }); await page.mouse.down(); await glide(sx, sy, sx + to, sy, 2600); await page.mouse.up(); await wait(1200)
check('the light follows the sun', w0 !== (await water()), v0 + ' then ' + (await sun.getAttribute('aria-valuetext'))); await page.screenshot({ path: OUT + '/lake-4-sun-moved.png' })
await cdp.send('Page.stopScreencast'); await wait(300)
writeFileSync(OUT + '/film.txt', frames.map(([n, t], i) => "file '" + n + "'\nduration " + Math.max(0.01, (frames[i + 1]?.[1] ?? t + 0.5) - t).toFixed(4)).join('\n') + '\n'); console.log('filmed ' + frames.length + ' frames')

await browser.close().catch(() => {})
const second = mains().find((p) => p !== real); if (second) process.kill(Number(second), 'SIGTERM')
for (let i = 0; i < 40 && mains().length > 1; i++) await wait(500)
check('it closes, the installed app stays open', mains().length === 1 && mains()[0] === real, mains().join(' '))
const after = own(); for (const k of Object.keys(before)) check('the installed app keeps its ' + k, before[k] === after[k], before[k] === after[k] ? '' : before[k] + ' then ' + after[k])
check('its record is whole', q('SELECT count(*),sum(id),sum(event_wall_ms) FROM observations WHERE id<=' + newest) === sums && q('PRAGMA integrity_check') === 'ok')
const t = Date.now(); for (const a of ['TextEdit', 'Calculator', 'Finder', 'TextEdit']) { run('open', '-a', a); await wait(6000) }
check('it still records', Number(q('SELECT count(*) FROM observations WHERE recorded_wall_ms>=' + t)) > 0)
console.log(failed ? 'PAINTING-FAILED ' + failed : 'PAINTING-OK'); process.exit(failed ? 1 : 0)
