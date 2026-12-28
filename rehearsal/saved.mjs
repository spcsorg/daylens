// Opens the app as a person would and compares what they had before the update with what they have now.
import { chromium } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'

if (process.env.GITHUB_ACTIONS !== 'true') throw Error('GitHub only')
const stage = process.argv[2], out = process.env.GITHUB_WORKSPACE + '/out'
const support = os.homedir() + '/Library/Application Support', db = support + '/Daylens V2/daylens-v2.sqlite'
const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
const page = browser.contexts()[0].pages()[0]
page.setDefaultTimeout(12000)
const act = (a) => page.evaluate((a) => window.daylens.action(a), a)
const ask = (q) => page.evaluate((q) => window.daylens.query(q), q)
const sql = (s) => execFileSync('sqlite3', ['-readonly', '-cmd', '.timeout 8000', db, s], { encoding: 'utf8' }).trim().split('\n')
const nav = (name) => page.getByRole('navigation').getByRole('button', { name }).first().click()
const shot = (label) => page.screenshot({ path: out + '/' + stage + '-' + label + '.png' })
const file = (p) => (existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16) : 'none')
let failed = false
const check = (name, ok, detail = '') => { console.log((ok ? '  ok   ' : '  FAIL ') + stage + ': ' + name + (detail ? '  ' + detail : '')); if (!ok) failed = true }
const paused = async () => (await ask({ q: 'recording' })).pause
const pause = async () => { check('pauses', (await act({ a: 'pause', until: 'until_resumed' })).ok && !!(await paused())); writeFileSync('pause.json', JSON.stringify(await paused())) }
try {
  await page.getByRole('navigation').first().waitFor()
  if (stage === 'pause') await pause()
  else {
    if (stage === 'before') {
      for (const id of ['claude', 'claude-code']) check('connects ' + id, (await act({ a: 'assistant_connect', id, on: true })).ok)
      check('excludes an app', (await act({ a: 'exclude', rule: { match: 'app_id', value: 'com.apple.Chess', label: 'Chess' } })).ok)
      check('excludes a site', (await act({ a: 'exclude', rule: { match: 'site', value: 'example.org', label: 'example.org' } })).ok)
      check('sets dark', (await act({ a: 'appearance', mode: 'dark' })).ok)
      await page.waitForTimeout(1500)
    }
    if (stage === 'updated' || stage === 'restored') {
      const now = JSON.stringify(await paused()), was = readFileSync('pause.json', 'utf8')
      check('the pause is the one set before', now === was && now !== 'null', now)
      check('resumes', (await act({ a: 'resume' })).ok && (await paused()) === null)
    }
    if (stage === 'automatic') check('not paused', (await paused()) === null)
    check('opens on Today, not the first run', (await page.locator('.daylight, .personal-start').count()) === 0)
    const prefs = JSON.parse(readFileSync(support + '/Daylens V2 Shell/shell.json', 'utf8')), hosts = support + '/Google/Chrome/NativeMessagingHosts/'
    const tools = await act({ a: 'assistant_test' })
    const saved = {
      // Finished days only: today is still being recorded.
      days: sql("SELECT date(start_wall_ms/1000,'unixepoch','localtime') d, count(*), sum(end_wall_ms-start_wall_ms)/60000 FROM intervals WHERE d<date('now','localtime') GROUP BY d ORDER BY d"),
      exclusions: sql('SELECT match,value,label,is_default FROM exclusions ORDER BY 1,2'),
      settings: { onboarded: prefs.onboarded, appearance: prefs.appearance, sharing: prefs.sharing, aiProvider: prefs.aiProvider ?? null },
      connections: (await act({ a: 'assistant_apps' })).result.map((a) => a.id + ' ' + a.state),
      connectionFiles: [file(support + '/Claude/claude_desktop_config.json'), file(os.homedir() + '/.claude.json'), ...(existsSync(hosts) ? readdirSync(hosts).sort().map((n) => n + ' ' + file(hosts + n)) : ['no browser host'])],
      chat: await ask({ q: 'chat', chat_id: 919 }),
      chats: sql('SELECT c.id, c.title, count(e.id) FROM chats c LEFT JOIN chat_exchanges e ON e.chat_id=c.id GROUP BY c.id'),
      week: [], dayTexts: [],
    }
    await nav('Today')
    const scope = page.getByLabel('Show', { exact: true })
    await scope.getByText('Week', { exact: true }).click()
    await page.getByRole('button', { name: /^Previous week$/i }).click()
    await page.locator('.week-session').first().waitFor(); await page.waitForTimeout(1500)
    saved.week = await page.locator('.week-day').evaluateAll((days) => days.map((d) => [d.dataset.date, [...d.querySelectorAll('.week-session')].map((s) => s.title).sort()]))
    await shot('week')
    await nav('Today'); await scope.getByText('Day', { exact: true }).click(); await page.waitForTimeout(1200)
    for (let i = 0; i < 6; i++) {
      await page.getByRole('button', { name: /^Previous day$/i }).click(); await page.waitForTimeout(1200)
      saved.dayTexts.push((await page.getByRole('main').innerText()).replace(/\s+/g, ' '))
    }
    await shot('older-day')
    await nav('Chat')
    await page.getByRole('button', { name: 'Recent chats', exact: true }).click()
    await page.getByRole('region', { name: 'Recent chats' }).getByText(/Which memo/).first().click()
    await page.locator('.chat-main').getByText(/Spring pricing memo/).first().waitFor()
    await shot('chat')
    await nav('Settings'); await page.waitForTimeout(1500); await shot('settings')
    await nav('Today')
    check('several days of history', saved.days.length >= 7, saved.days.length + ' finished days, ' + saved.days.reduce((n, d) => n + Number(d.split('|')[2]), 0) + ' minutes')
    check('older days have words', saved.dayTexts.filter((t) => t.length > 80).length >= 4)
    check('Claude connected', saved.connections.includes('claude connected') && saved.connections.includes('claude-code connected'), saved.connections.join(', '))
    check('its tools answer', tools.ok && tools.result.length > 0, tools.ok ? tools.result.length + ' tools' : tools.error)
    check('own exclusions there', saved.exclusions.some((e) => e.toLowerCase().includes('com.apple.chess')) && saved.exclusions.some((e) => e.includes('example.org')), saved.exclusions.length + ' exclusions')
    check('dark', saved.settings.appearance === 'dark')
    if (stage === 'before') { writeFileSync('saved.json', JSON.stringify(saved)); await pause() }
    else {
      const was = JSON.parse(readFileSync('saved.json', 'utf8'))
      for (const k of Object.keys(was)) {
        const a = JSON.stringify(was[k]), b = JSON.stringify(saved[k]); let i = 0; while (i < a.length && a[i] === b[i]) i++
        check(k + ' the same', a === b, a === b ? '' : 'was ...' + a.slice(Math.max(0, i - 60), i + 160) + '... now ...' + b.slice(Math.max(0, i - 60), i + 160))
      }
    }
  }
  console.log((failed ? 'SAVED-DIFFERENT ' : 'SAVED-OK ') + stage)
} catch (e) {
  await shot('failure').catch(() => {})
  console.log('  FAIL ' + stage + ': ' + e.message.slice(0, 800)); failed = true
} finally { await browser.close(); process.exitCode = failed ? 1 : 0 }
