import { chromium } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import * as p from './lib.mjs'
const { check, say, until, wait } = p
const A = p.installerOf('current'), B = p.installerOf('next'), next = /pilot-(.+)-win/.exec(B)[1]
const updated = () => existsSync(p.PENDING) ? readdirSync(p.PENDING).filter((f) => f.endsWith('.exe') && !f.startsWith('temp')) : []
let page
try {
  check('this computer has never had Daylens', !existsSync(p.DATA) && !existsSync(p.FOLDER))
  check('the tested installer is published', p.publish(A), p.sha(A).slice(0, 12))

  say('== /start in Edge')
  const edge = await chromium.launch({ channel: 'msedge', headless: true })
  const open = async (who, userAgent, width = 1280, height = 800) => {
    const c = await edge.newContext({ viewport: { width, height }, acceptDownloads: true, ...(userAgent && { userAgent }) })
    if (who) {
      const { jwt } = await (await fetch('http://127.0.0.1:9100/cookie?who=' + who)).json(), at = String(Math.floor(Date.now() / 1000) - 5)
      await c.addCookies([['__session', jwt], ['__client_uat', at]].map(([name, value]) => ({ name, value, domain: 'work.daylens.test', path: '/', secure: true })))
    }
    const tab = await c.newPage(); await tab.goto('https://work.daylens.test/start'); return tab
  }
  let tab = await open()
  check('signed out, it asks for a sign-in and offers no file', await tab.getByRole('heading', { name: 'Sign in' }).isVisible() && !await tab.getByText('Download for Windows').count())
  tab = await open('outside')
  await tab.getByRole('heading').first().waitFor()
  check('someone outside the firm gets no download', await tab.getByRole('heading', { name: 'You don’t have access' }).isVisible() && !await tab.getByText('Download for Windows').count(), tab.url())
  tab = await open('staff', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15')
  check('a Mac is told to use the Windows computer', await tab.getByRole('heading', { name: 'Open this on your Windows computer' }).isVisible()); await p.shot(tab, 'start-mac')
  tab = await open('staff', 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Mobile/15E148', 390, 844)
  check('a phone is told to use the work computer', await tab.getByRole('heading', { name: 'Open this on your work computer' }).isVisible()); await p.shot(tab, 'start-phone')
  tab = await open('staff')
  await tab.waitForTimeout(1500); await p.shot(tab, 'start-before')
  await tab.getByRole('button', { name: /^What .* sees$/ }).click(); await tab.getByRole('dialog').waitFor(); await p.shot(tab, 'start-sees'); await tab.keyboard.press('Escape')
  const link = tab.waitForRequest((r) => r.url().includes('installers.storage'))
  const got = tab.waitForEvent('download')
  await tab.getByRole('button', { name: 'Download for Windows' }).click()
  const url = (await link).url(), download = await got, mine = path.join(p.DIR, 'Daylens-Enterprise.exe')
  copyFileSync(await download.path(), mine)
  check('the download is the tested file', p.sha(mine) === p.sha(A), download.suggestedFilename())
  await tab.getByText('Run anyway').first().waitFor(); await p.shot(tab, 'start-after')
  check('the link works now', (await fetch(url)).status === 200)
  await p.mode({ skewMs: 301_000 }); check('and is refused after five minutes', (await fetch(url)).status === 403); await p.mode({ skewMs: 0 })
  check('the file has no address without a link', (await fetch(url.split('?')[0])).status === 403)
  for (const who of ['', 'outside']) {
    const headers = who ? { origin: 'daylens://app', authorization: 'Bearer x.y.z' } : {}
    check(`the update address refuses ${who || 'anyone not signed in'}`, [401, 403].includes((await fetch('https://work.daylens.test/api/desktop/update?platform=win32', { headers })).status))
  }
  await edge.close()

  say('== New install, as double-clicking it does')
  spawn(mine, [], { detached: true, stdio: 'ignore' }).unref()
  check('Daylens opens by itself when the installer finishes', await until(() => p.state().app > 0, 180_000), 'version ' + p.version())
  await wait(8000); p.screenShot('installed'); await p.kill()

  page = await p.start()
  await p.signIn(page)
  check('the code signs in', true)
  const stop = p.work('Harbour tender pricing notes'), earlier = p.session(Date.now() - 3_600_000)
  const nothing = () => { const s = p.state(); return s.helper === 0 && p.records().length === 0 && !/api\/desktop\/sync/.test(p.serverLog()) }
  for (let i = 1; i <= 3; i++) { await page.getByRole('img', { name: `Step ${i} of 4` }).waitFor(); await p.button(page, 'Continue').click() }
  await p.button(page, 'Start Daylens').waitFor(); await p.shot(page, 'what-the-firm-sees')
  check('the last page names the firm', /^What .+ sees$/.test(await page.getByRole('heading', { level: 1 }).innerText()), await page.getByRole('heading', { level: 1 }).innerText())
  await wait(45_000)
  check('45 seconds of work before Start leaves no recorder, no record and nothing sent', nothing(), JSON.stringify(p.state().helper))
  p.desk('close', p.state().windows[0]); check('closing the window before Start ends Daylens', await until(() => p.state().app === 0, 30_000)); await p.letGo()
  page = await p.start()
  await page.getByRole('heading', { name: 'Your calendar fills itself in' }).waitFor()
  await wait(5000); check('opened again it is still signed in, and still records nothing', nothing())
  for (let i = 1; i <= 3; i++) await p.button(page, 'Continue').click()
  const pressed = Date.now(); await p.button(page, 'Start Daylens').click()
  await p.today(page).waitFor(); check('Start Daylens opens Today', true)
  check('it records now', await until(async () => (await p.shell(page)).capture === 'running' && p.state().helper > 0, 60_000))
  await wait(75_000); await p.shot(page, 'today')
  check('the work is in the record', p.counts().titles > 0, JSON.stringify(p.counts()))
  const first = p.firstWork(); check('the record begins after Start, without the minute of work before it', first >= pressed, `${new Date(first).toISOString().slice(11, 19)} after ${new Date(pressed).toISOString().slice(11, 19)}`)
  const later = p.session(Date.now())
  check('a coding session after Start is recorded', await until(() => p.sessions().includes(later), 90_000))
  check('one from an hour before Start is not', !p.sessions().includes(earlier), JSON.stringify(p.sessions().length))
  check('it reaches the dashboard', await until(() => /200 POST \/api\/desktop\/sync/.test(p.serverLog()), 60_000))

  say('== A newer version, first changed, then cut short, then whole')
  check('the newer version is published', p.publish(B), p.sha(B).slice(0, 12))
  for (const bad of ['changed', 'cut']) {
    await p.mode({ mode: bad }); const seen = p.serverLog().length
    await p.quit(); page = await p.start(); await p.today(page).waitFor()
    const word = bad === 'cut' ? /bucket cut/ : /bucket GET .*exe changed/
    check(`Daylens fetches the ${bad} file`, await until(() => word.test(p.serverLog().slice(seen)), 180_000)); await wait(20_000)
    check(`the ${bad} file is refused: nothing is offered`, !updated().length && !p.desk('update'), JSON.stringify(updated()))
    await p.quit(); await wait(12_000)
    check(`quitting after the ${bad} file installs nothing`, p.version() !== next, p.version())
    page = await p.start(); await p.today(page).waitFor(); await p.mode({ mode: 'good' })
    if (bad === 'changed') await wait(1000)
  }
  await p.quit()
  await p.mode({ mode: 'good' }); page = await p.start(); await p.today(page).waitFor(); await page.bringToFront()
  const offered = await until(() => p.desk('update'), 180_000, 3000)
  check('the whole file is offered', offered, JSON.stringify(updated())); p.screenShot('update-offered')
  const before = p.counts(), session = existsSync(path.join(p.DATA, 'work-session'))
  p.desk('update', 'Restart to Update'); await p.letGo()
  check('Restart to Update installs it', await until(() => p.version() === next, 180_000), p.version())
  check('and opens Daylens again, recording', await until(() => p.state().app > 0 && p.state().helper > 0, 120_000), JSON.stringify(p.state()))
  await wait(30_000); p.screenShot('after-update')
  const after = p.counts(); check('every record is kept', p.kept(before, after), `${JSON.stringify(before)} to ${JSON.stringify(after)}`)
  await p.quit(); page = await p.start(); await p.today(page).waitFor()
  const s = await p.shell(page)
  check('it is still signed in and does not show the page again', session && s.workAccount?.member?.email === p.staff.email && s.saw_firm === true && s.onboarded === true)
  await p.shot(page, 'today-after-update'); stop()
} catch (e) { if (page) await p.shot(page, 'stopped'); p.screenShot('stopped-desktop'); check('the run finished', false, String(e.stack).slice(0, 700)) }
p.done()
