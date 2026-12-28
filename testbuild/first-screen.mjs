// Installs one candidate on an empty hosted machine, pictures its first screen and says which fonts and painting it drew.
import { chromium } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

if (process.env.GITHUB_ACTIONS !== 'true') throw Error('Hosted runners only')
const kit = path.resolve(process.argv[2]), mac = process.platform === 'darwin'
const out = path.resolve('shots'); mkdirSync(out, { recursive: true })
const file = readdirSync(kit).find((f) => f.endsWith(mac ? '.dmg' : '.exe'))
const enterprise = file.startsWith('Daylens-Enterprise')
const product = enterprise ? 'Daylens Enterprise' : 'Daylens'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let exe
if (mac) {
  const volume = path.resolve('volume')
  execFileSync('hdiutil', ['attach', '-nobrowse', '-mountpoint', volume, path.join(kit, file)], { stdio: 'inherit' })
  execFileSync('ditto', [path.join(volume, product + '.app'), '/Applications/' + product + '.app'])
  execFileSync('hdiutil', ['detach', volume], { stdio: 'inherit' })
  exe = '/Applications/' + product + '.app/Contents/MacOS/' + product
} else {
  execFileSync(path.join(kit, file), ['/S'], { stdio: 'inherit' })
  const programs = path.join(process.env.LOCALAPPDATA, 'Programs')
  exe = readdirSync(programs).map((d) => path.join(programs, d, product + '.exe')).find(existsSync)
  if (!exe) throw Error('Not installed under ' + programs + ': ' + readdirSync(programs))
}
const child = spawn(exe, ['--remote-debugging-port=9333'], { stdio: 'inherit' })
let browser, page
for (let i = 0; i < 120 && !page; i++) {
  await wait(500)
  try { browser ??= await chromium.connectOverCDP('http://127.0.0.1:9333'); page = browser.contexts()[0]?.pages()[0] } catch {}
}
if (!page) throw Error('No installed window')
await page.locator('h1, h2').first().waitFor({ timeout: 60_000 })
await wait(4000)
const first = await page.screenshot({ path: path.join(out, 'first.png') })
await wait(2500)
const later = await page.screenshot({ path: path.join(out, 'later.png') })
const seen = await page.evaluate(async () => {
  await document.fonts.ready
  const font = (s) => [...new Set([...document.querySelectorAll(s)].map((e) => getComputedStyle(e).fontFamily))]
  return {
    heading: document.querySelector('h1, h2')?.textContent,
    headingFont: font('h1, h2'), textFont: font('p'), buttonFont: font('button'), bodyFont: font('body'),
    loadedFonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family + ' ' + f.weight + ' ' + f.style),
    painted: [...document.querySelectorAll('.painted')].map((e) => e.className),
    canvases: document.querySelectorAll('canvas').length,
    paintedImages: performance.getEntriesByType('resource').map((r) => r.name.split('/').pop()).filter((n) => /\.(png|jpe?g|webp|avif|svg)$/i.test(n)),
    version: await window.daylens?.shell?.().then((s) => s?.version ?? null).catch(() => null),
    words: document.body.innerText.slice(0, 600),
  }
})
seen.pictureChanged = !first.equals(later)
seen.file = file
console.log(JSON.stringify(seen, null, 2))
writeFileSync(path.join(out, 'seen.json'), JSON.stringify(seen, null, 2))
await browser.close().catch(() => {})
child.kill()
process.exit(0)
