import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import * as p from './lib.mjs'
const { check, say, until, wait } = p
const old = p.installerOf('old'), A = p.installerOf('current'), B = p.installerOf('next'), next = /pilot-(.+)-win/.exec(B)[1]
let page
try {
  say('== The app people have now')
  check('the old app installs', p.install(old) === 0, p.version())
  page = await p.start(); await p.signIn(page)
  for (let i = 0; i < 3; i++) await p.button(page, 'Continue').click()
  await p.today(page).waitFor()
  const stop = p.work('Harbour tender pricing notes'); await wait(60_000)
  const before = p.counts(); check('it has a record', before.titles > 0, JSON.stringify(before))

  say('== This installer over it, with the old one open')
  await p.letGo(); check('it installs over it', p.install(A) === 0, p.version())
  check('the old app was closed', p.state().app === 0); check('the record is all there', p.kept(before, p.counts()), JSON.stringify(p.counts()))
  page = await p.start()
  await page.getByRole('heading', { level: 1, name: /^What .+ sees$/ }).waitFor(); await p.shot(page, 'page-for-someone-already-set-up')
  check('still signed in, they see what the firm sees', !await p.button(page, 'Start Daylens').count() && !await page.getByRole('textbox', { name: 'Work email' }).count())
  const pid = () => p.desk('pids'), first = await until(pid, 60_000), n = p.counts(); await wait(50_000)
  check('recording goes on while the page is open', p.counts().observations > n.observations, `${n.observations} to ${p.counts().observations}`)
  await p.button(page, 'Continue').click(); await p.today(page).waitFor(); await wait(3000)
  check('and is not interrupted by Continue', first && pid() === first, `recorder ${first} and ${pid()}`)
  await p.quit(); page = await p.start(); await p.today(page).waitFor(); check('the page is not shown again', true)

  say('== An update installed by quitting')
  await wait(15_000) // Past its check ten seconds after opening, so the newer version is found by the next one.
  check('a newer version is published', p.publish(B)); await p.quit(); page = await p.start(); await p.today(page).waitFor(); await page.bringToFront()
  check('it is offered', await until(() => p.desk('update'), 180_000, 3000)); p.desk('update', 'Later'); await wait(1000)
  const kept = p.counts(); check('Daylens quits', await p.quit())
  check('the update installs once Daylens has quit', await until(() => p.version() === next && !p.desk('installing'), 180_000), p.version())
  await wait(5000); check('and Daylens stays closed', p.state().app === 0)
  page = await p.start(); await p.today(page).waitFor(); await wait(20_000)
  check('every record is kept and it records again', p.kept(kept, p.counts()) && (await p.shell(page)).capture === 'running', `${JSON.stringify(kept)} to ${JSON.stringify(p.counts())}`)
  await p.shot(page, 'today-after-quit-update'); stop()
} catch (e) { if (page) await p.shot(page, 'stopped'); p.screenShot('stopped-desktop'); check('the run finished', false, String(e.stack).slice(0, 700)) }
p.done()
