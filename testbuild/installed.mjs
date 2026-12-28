import { chromium } from '@playwright/test'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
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
const shot = (page, n) => page.screenshot({ path: path.join(OUT, String(++shots).padStart(2, '0') + '-' + n + '.png'), animations: 'disabled' }).catch((e) => say('no picture of ' + n + ': ' + e.message.split('\n')[0]))
const up = () => fetch(ORIGIN + '/sign-in').then((r) => r.ok, () => false)
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function signIn(page, email, wrong) {
  await page.getByRole('textbox', { name: 'Work email' }).fill(email)
  await button(page, 'Continue').click()
  const code = page.locator('input[autocomplete="one-time-code"]')
  if (wrong) { await code.fill('111111'); await page.getByRole('alert').waitFor(); check('a wrong code is refused', true, (await page.getByRole('alert').innerText()).trim()); await wait(1500) }
  await code.fill('424242')
}
const today = (page) => page.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })
const shell = (page) => page.evaluate(() => window.daylens.shell())

const win = process.platform === 'win32', mac = process.platform === 'darwin'
const run = (cmd,args) => execFileSync(cmd,args,{stdio:'inherit'})
if (process.env.GITHUB_ACTIONS !== 'true') throw Error('Fresh hosted runners only')
const dir=path.resolve('try/pg'), bin=path.join(dir,'package/native/bin'), data=path.join(dir,'data')
const env={...process.env, DATABASE_URL:'postgres://daylens@127.0.0.1:54873/daylens',DAYLENS_DEV_SIGN_IN:'1',DAYLENS_WEB_URL:ORIGIN,HOSTNAME:'localhost',PORT:'4873',NODE_ENV:'production'}
delete env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
const hours={commit:process.env.GITHUB_SHA, platform:process.platform}
const appPath=win?path.join(process.env.LOCALAPPDATA,'Programs','daylens-enterprise-test','Daylens Enterprise TEST.exe'):'/Applications/Daylens Enterprise TEST.app/Contents/MacOS/Daylens Enterprise TEST'
let web,tab,db,server,app,desktop,child,installed=false
try {
run(path.join(bin,win?'initdb.exe':'initdb'),['-D',data,'-U','daylens','-A','trust','-E','UTF8','--locale=C','--no-sync'])
db=spawn(path.join(bin,win?'postgres.exe':'postgres'),['-D',data,'-h','127.0.0.1','-p','54873','-c','unix_socket_directories='],{stdio:'inherit'})
await wait(3500)
execFileSync(process.execPath,['node_modules/tsx/dist/cli.mjs','scripts/test-firm.ts','drizzle','../try/days.json'],{cwd:'web',env,stdio:'inherit'})
server=spawn(process.execPath,['web/.next/dashboard/web/server.js'],{env,stdio:'inherit'})
if (!await until(up,60000)) throw Error('No local dashboard')
web = await chromium.launch()
tab = await (await web.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })).newPage()
tab.setDefaultTimeout(20_000)
const errors = []
tab.on('pageerror', (e) => errors.push(e.message)); tab.on('response', (r) => { if (r.status() >= 500) errors.push(r.status() + ' ' + r.url()) })
const pick = async (name) => { await tab.goto(ORIGIN + '/sign-in'); await tab.locator('.app-row', { hasText: name }).click(); await tab.waitForURL((u) => u.pathname !== '/sign-in') }

{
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
  await tab.getByText('Check the list, then continue.').waitFor(); await wait(800); const team=tab.locator('.fold-team').filter({hasText:'Sorrel Insurance'}).first()
  if(await team.count() && await team.getAttribute('open')===null) await team.locator('summary').first().click()
  await tab.locator('summary').filter({hasText:'Sorrel Insurance'}).last().click()
  await tab.getByRole('switch',{name:'Sorrel Insurance is private'}).click()
  await shot(tab, 'setup-clients-check'); await button(tab, 'Continue').click()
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
}
if(win||mac){
 if(existsSync(appPath)) throw Error('Not an empty machine')
 if(win) run(path.resolve('kit/Daylens-Enterprise-TEST.exe'),['/S'])
 else {
 const mount=path.resolve('try/volume')
 run('hdiutil',['attach','-nobrowse','-mountpoint',mount,'kit/Daylens-Enterprise-TEST.dmg'])
 run('ditto',[path.join(mount,'Daylens Enterprise TEST.app'),'/Applications/Daylens Enterprise TEST.app'])
 run('hdiutil',['detach',mount])
 run('codesign',['--verify','--deep','--strict','/Applications/Daylens Enterprise TEST.app'])
 }
 installed=existsSync(appPath); if(!installed) throw Error('Not installed')
 child=spawn(appPath,['--remote-debugging-port=9333'],{stdio:'ignore'})
 if(!await until(()=>fetch('http://127.0.0.1:9333/json/version').then(r=>r.ok),60000)) throw Error('No installed window')
 desktop=await chromium.connectOverCDP('http://127.0.0.1:9333')
 app=await until(()=>desktop.contexts()[0]?.pages()[0],20000)
 app.setDefaultTimeout(25000)
  await signIn(app, 'clara.nshuti@caldermoss.example', true)
  await app.getByRole('heading', { name: 'Welcome, Clara' }).waitFor(); await wait(1500); await shot(app, 'first-run-welcome')
  check('the welcome names the firm', (await app.getByRole('main').innerText().catch(() => app.locator('body').innerText())).includes('Calder & Moss'))
  await button(app, 'Start Daylens').click()
  const allow = app.getByRole('heading', { name: 'Let Daylens see your windows' })
  const which = await until(async () => await allow.isVisible() ? 'permission' : await today(app).isVisible() ? 'today' : null, 30_000)
  say('after Start Daylens: ' + which)
  if (which === 'permission') {
    await wait(800); await shot(app, 'first-run-permission')
    await button(app, 'Open System Settings').click(); await wait(6000); await shot(app, 'first-run-permission-asked')
    await button(app, 'Continue without').click()
  }
  await today(app).waitFor(); await wait(1500); await shot(app, 'today-new-person')

 const mover=win?spawn('powershell.exe',['-NoProfile','-File','try/person.ps1','Marlow Bakery 2026 accounts']):spawn('osascript',['-l','JavaScript','-e',"ObjC.import('CoreGraphics'); for(let i=0;i<18;i++){ $.CGEventPost(0,$.CGEventCreateMouseEvent($(),5,{x:300+i*5,y:400},0));delay(5) }"])
 if(mac) run('open',['-a','TextEdit',path.resolve('../README.md')])
 await wait(76000); mover.kill(); await app.reload(); await today(app).waitFor(); await app.locator('.session').first().waitFor(); await shot(app,'recorded')
 hours.recordedDisplay=await app.locator('.session').first().innerText()
 check('first minute recorded',/1m/.test(hours.recordedDisplay),hours.recordedDisplay)
 await app.getByRole('navigation').getByRole('button',{name:'My timesheet'}).click()
 await app.getByRole('button',{name:/Add an entry on/}).first().click()
 const projects=await app.getByRole('menu',{name:'Projects'}).innerText()
 check('private client not listed',!projects.includes('Sorrel')&&!projects.includes('Year-end audit'),projects)
 await app.getByRole('menuitem',{name:'2026 accounts'}).click()
 await app.getByRole('spinbutton').first().fill('1.25')
 hours.manualHours=1.25; hours.timesheet=await app.locator('.apps-total').innerText()
 await shot(app,'timesheet'); await button(app,'Send for approval').click(); await app.getByText('Waiting for approval').waitFor(); hours.sent=await app.locator('.apps-total').innerText(); await shot(app,'sent')
 await tab.goto(ORIGIN+'/timesheets'); await tab.locator('.approval-review h2').getByText('Clara Nshuti').waitFor(); await shot(tab,'manager')
 hours.manager=await tab.locator('.approval-grid tfoot tr').first().locator('td').last().innerText()
 check('manager sees 1.25 hours',hours.manager==='1.25 h',hours.manager)
 await button(tab,'Approve week').click(); await tab.getByText(/Approved Clara/).waitFor(); await tab.goto(ORIGIN+'/timesheets?tab=approved'); await tab.locator('.approval-review').getByText(/locked/).waitFor(); hours.approved=await tab.locator('.approval-grid tfoot tr').first().locator('td').last().innerText(); await shot(tab,'approved')
 await tab.goto(ORIGIN+'/reports'); await tab.getByText('Weeks approved').waitFor(); hours.reports=await tab.locator('main').innerText(); await shot(tab,'reports'); check('approved total preserved',hours.approved==='1.25 h',hours.approved)
}
} catch(e){console.error(e.stack); failed++; if(app) await shot(app,'app-error'); if(tab) { await shot(tab,'web-error'); console.log((await tab.locator('body').innerText().catch(()=>'' )).slice(0,500)) }} finally {
 writeFileSync(path.join(OUT,'hours.json'),JSON.stringify(hours,null,2)); await desktop?.close().catch(()=>{}); child?.kill(); await web?.close(); server?.kill(); db?.kill(); await wait(3000)
 if(installed){if(win) run(path.join(path.dirname(appPath),'Uninstall Daylens Enterprise TEST.exe'),['/S']); else run('mv',['/Applications/Daylens Enterprise TEST.app','try/removed.app']); await wait(3000); check('removed',!existsSync(appPath))}
 process.exit(failed?1:0)
}
