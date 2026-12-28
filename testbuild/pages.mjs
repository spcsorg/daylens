import { chromium } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

assert.equal(process.env.GITHUB_ACTIONS, 'true')
const p = process.env.HOME + '/Daylens Enterprise TEST/parts'
const server = spawn(p + '/server/node', [p + '/serve.cjs'], { stdio: 'inherit' })
const origin = 'http://localhost:4873'
const ready = async url => {
  for (let i = 0; i < 100; i++) {
    if (await fetch(url).then(r => r.ok, () => false)) return
    await sleep(1000)
  }
  throw Error(url)
}
mkdirSync('pages', {recursive:true})
let web, desktop, proc, app, tab
const shot = async (page,name) => {
  console.log(name, page.url(), (await page.locator('body').innerText()).slice(0,360))
  await page.screenshot({path:`pages/${name}.jpg`,quality:85})
}
try {
  await ready(origin + '/sign-in')
  web = await chromium.launch()
  tab = await web.newPage()
  await tab.goto(origin + '/sign-in')
  await tab.locator('.app-row',{hasText:'Paul Mwangi'}).click()
  await tab.waitForURL(/overview/)
  await tab.goto(origin + '/settings')
  await tab.getByLabel('Chat uses').selectOption('codex')
  await tab.getByText('Chat uses Codex',{exact:true}).waitFor()
  await shot(tab,'firm-choice')
  proc = spawn('/Applications/Daylens Enterprise TEST.app/Contents/MacOS/Daylens Enterprise TEST',['--remote-debugging-port=9333'],{stdio:'ignore'})
  await ready('http://127.0.0.1:9333/json/version')
  desktop = await chromium.connectOverCDP('http://127.0.0.1:9333')
  app = desktop.contexts()[0].pages()[0] ?? await desktop.contexts()[0].waitForEvent('page')
  const button = name => app.getByRole('button',{name,exact:true})
  await app.getByRole('textbox',{name:'Work email'}).fill('paul.mwangi@kestrelvale.example')
  await button('Continue').click()
  await app.locator('input[autocomplete="one-time-code"]').fill('424242')
  await button('Start Daylens').click()
  if (await button('Open System Settings').isVisible().catch(()=>false) || await button('Open System Settings').waitFor({timeout:10000}).then(()=>true,()=>false)) {
    await button('Open System Settings').click()
    await button('Continue without').click()
  }
  const nav = app.getByRole('navigation')
  await nav.getByRole('button',{name:'Today'}).waitFor()
  await sleep(4000)
  console.log('navigation',await nav.innerText())
  for (const name of ['People','Clients','Chat']) {
    try {
      await nav.getByRole('button',{name:new RegExp('^'+name)}).click({timeout:12000})
      if(name!=='Chat') await app.getByRole('main').locator('.firm-row').first().waitFor({timeout:15000})
      else await app.getByRole('main').getByText(/Codex|Ask anything/i).first().waitFor({timeout:15000})
      console.log('OPEN',name)
    } catch(e) { console.error('FAIL',name,e.message); process.exitCode=1 }
    await shot(app,name)
  }
  await nav.getByRole('button',{name:/, account$/}).click()
  await app.getByRole('menuitem',{name:/^What .* sees$/}).click()
  await app.getByRole('tablist').waitFor()
  console.log('Settings tabs',await app.getByRole('tablist').innerText())
  await shot(app,'account')
} catch(e) {
  console.error(e)
  if(app || tab) await shot(app ?? tab,'error')
  process.exitCode=1
} finally {
  await desktop?.close()
  proc?.kill()
  await web?.close()
  server.kill()
}
