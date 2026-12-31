import assert from 'node:assert/strict'
import { join } from 'node:path'
import { appendFileSync, readdirSync, rmSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'
import { makeWorld } from '../app/tools/world.ts'
import { open, sized } from './daylens.ts'
import { fakeServices } from './work.ts'

assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
const base = 'http://127.0.0.1:3257'
const viewport = { width: 1280, height: 680 }
const member = JSON.parse(process.env.PRACTICE_MEMBER)
const monday = process.argv[2]
const update = monday === '2027-01-04'
const days = (update ? [5, 6, 7, 8] : [11, 12, 13, 14, 15]).map(day => `2027-01-${String(day).padStart(2, '0')}`)
const world = makeWorld({ world: 'empty', onboarded: false, zone: 'Africa/Kigali', now: days[0] + 'T07:30:00+02:00' })
world.env.DAYLENS_TEST_WORK_ACCOUNT = '1'
world.env.DEMO_STILL = '1'
process.env.TZ = world.env.TZ
const browser = await chromium.launch({ channel: 'msedge' })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const note = text => appendFileSync('proof/checks.txt', `${monday} ${text}\n`)
const poll = expect.configure({ timeout: 35_000 })
let desktop, page, lead, employee, index = 0
async function shot(screen, name) {
  await screen.evaluate(() => document.fonts.ready)
  await screen.waitForTimeout(300)
  const id = `${update ? 'four' : 'five'}-${String(++index).padStart(2, '0')}-${name}`
  const words = await screen.evaluate(() => [
    document.body.innerText,
    ...[...document.querySelectorAll('input, textarea, select, button[aria-label]')]
      .filter(el => el.checkVisibility() && !el.matches('[type=password],[type=hidden],[autocomplete=one-time-code]'))
      .map(el => [el.getAttribute('aria-label'), el.placeholder, el.tagName === 'SELECT' ? el.selectedOptions[0]?.text : el.value].filter(Boolean).join(' · ')),
  ].filter(Boolean).join('\n'))
  assert(!/Application error|Internal Server Error|fixture-(session|client)-token/i.test(words))
  await screen.screenshot({ path: `proof/${id}.png`, animations: 'disabled', scale: 'css', timeout: 10_000 })
  appendFileSync(`proof/${update ? 'four' : 'five'}-words.txt`, `\n${id}\n${words}\n`)
  console.log(id)
  if (screen === page && update && words.includes('Monday 4 January')) {
    const off = page.getByRole('region', { name: 'Monday 4 January' })
    assert.equal(await off.count(), 1)
    assert.equal(await off.getByRole('spinbutton').count(), 0)
    assert.doesNotMatch(words, /\b(behind|missing)\b/i)
  }
  if (screen === page && ['returned', 'corrected'].includes(name)) {
    assert.doesNotMatch(words, /Not sent yet/i)
    note(`${name} status: ${await page.locator('.firm-state').innerText()}`)
  }
}
async function visit(screen, path) {
  const response = await screen.goto(base + path)
  assert(response.ok())
  await screen.waitForLoadState('networkidle')
}
async function signIn(name, path) {
  const screen = await browser.newPage({ viewport, timezoneId: 'Africa/Kigali' })
  screen.setDefaultTimeout(90_000)
  await visit(screen, '/sign-in')
  await screen.locator('.app-row', { hasText: name }).click()
  await screen.waitForURL(url => url.pathname === path)
  await screen.waitForLoadState('networkidle')
  return screen
}
async function start() {
  employee = await signIn(member.name, '/my-week')
  await visit(employee, '/start')
  const download = button(employee, 'Download for Windows')
  await download.waitFor()
  await shot(employee, 'start')
  await employee.getByRole('button', { name: /^What .* sees$/ }).click()
  const dialog = employee.getByRole('dialog')
  await dialog.waitFor()
  await shot(employee, 'privacy')
  await button(dialog, 'Done').scrollIntoViewIfNeeded()
  await shot(employee, 'sharing')
  await button(dialog, 'Done').click()
  await download.click()
  await employee.getByText('The download didn’t start. Try again.').waitFor()
  await shot(employee, 'local-no-installer')
}
async function launch(beta, offline = false) {
  world.env.PRACTICE_BETA = String(beta)
  world.env.PRACTICE_OFFLINE = offline ? 'yes' : 'no'
  desktop = await open(world, [join(import.meta.dirname, 'week-main.mjs')])
  page = desktop.window
  page.setDefaultTimeout(35_000)
  await sized(desktop, viewport)
}
async function quit() {
  if (!desktop) return
  if (desktop.errors.length) note(`Renderer errors: ${desktop.errors.length}`)
  await desktop.app.close()
  desktop = page = null
}
async function browserReturn(service) {
  const sign = button(page, 'Sign in with your browser')
  await sign.waitFor()
  await shot(page, 'desktop-sign-in')
  await sign.click()
  await poll.poll(() => service.evaluate(s => s.opened.length)).toBe(1)
  await page.getByRole('heading', { name: 'Check your browser' }).waitFor()
  await shot(page, 'browser-waiting')
  await button(page, 'Cancel').click()
  await poll(sign).toBeEnabled()
  await poll(page.getByRole('alert')).toHaveCount(0)
  const cancelled = await page.evaluate(() => window.daylens.shell())
  assert.equal(cancelled.capture, 'stopped')
  assert.equal(cancelled.workAccount.member, null)
  await shot(page, 'browser-cancelled')
  await sign.click()
  await poll.poll(() => service.evaluate(s => s.opened.length)).toBe(2)
  const opened = await service.evaluate(s => s.opened)
  const first = new URL(opened[0])
  const next = new URL(opened[1])
  assert.equal(next.origin + next.pathname, 'https://work.example.com/sign-in/desktop')
  const state = next.searchParams.get('state')
  const port = next.searchParams.get('port')
  assert(state && state !== first.searchParams.get('state') && /^\d+$/.test(port))
  const back = new URL(`http://127.0.0.1:${port}/sign-in`)
  const code = 'x'.repeat(43)
  back.searchParams.set('code', code)
  back.searchParams.set('state', state)
  const edge = await browser.newPage({ viewport })
  const response = await edge.goto(back.href)
  assert.equal(response.status(), 200)
  await edge.getByRole('heading', { name: 'You can close this tab' }).waitFor()
  const html = await edge.content()
  assert(!html.includes(code) && !html.includes(state))
  await shot(edge, 'browser-return')
  await edge.close()
  await poll.poll(() => page.evaluate(async () => (await window.daylens.shell()).workAccount?.member?.memberId)).toBe(member.memberId)
  assert.equal((await page.evaluate(() => window.daylens.shell())).capture, 'stopped')
  note('Browser sign-in cancelled, retried with fresh state; Edge returned to Electron on loopback with synthetic code, recording still off')
}
async function welcome() {
  await launch(update ? 3 : 4)
  const service = await fakeServices(desktop, false, member)
  await desktop.app.evaluate(() => {
    const fixture = globalThis.fetch
    globalThis.fetch = (url, init) => /^https:\/\/work\.example\.com\/api\/desktop\/(sync|firm)/.test(url)
      ? globalThis.practice(url, init) : fixture(url, init)
  })
  if (update) {
    await page.getByRole('textbox', { name: 'Work email' }).fill(member.email)
    await shot(page, 'work-email')
    await button(page, 'Continue').click()
    const code = page.locator('input[autocomplete="one-time-code"]')
    await code.waitFor()
    await shot(page, 'code')
    await code.fill('424242')
    for (let step = 1; step <= 3; step++) {
      await page.getByRole('img', { name: `Step ${step} of 4` }).waitFor()
      await shot(page, `beta3-intro-${step}`)
      await button(page, 'Continue').click()
    }
  } else {
    await browserReturn(service)
    await page.getByRole('radio', { name: 'Accounting' }).click()
    await page.getByRole('checkbox', { name: 'Lakeside Breweries' }).click()
    await shot(page, 'folders')
    await button(page, 'Continue').click()
  }
  const begin = button(page, 'Start Daylens')
  await begin.waitFor()
  await shot(page, update ? 'beta3-welcome' : 'welcome')
  assert.equal((await page.evaluate(() => window.daylens.shell())).capture, 'stopped')
  await begin.click()
  await page.getByRole('navigation').waitFor()
  await poll.poll(() => page.evaluate(async () => (await window.daylens.shell()).capture)).toBe('running')
  if (!update) await page.getByRole('navigation').getByRole('button', { name: /^My timesheet/ }).waitFor()
  await shot(page, update ? 'beta3-first-day' : 'first-day')
  await desktop.app.evaluate(() => { globalThis.offline = true })
  await quit()
  const root = join(world.shell, 'Enterprise', 'members')
  const dirs = readdirSync(root, { withFileTypes: true }).filter(x => x.isDirectory())
  assert.equal(dirs.length, 1)
  world.env.DAYLENS_TEST_NOW = days.at(-1) + 'T17:45:00+02:00'
  const { record } = await import(update ? '../../earlier/v2/e2e/week-record.mjs' : './week-record.mjs')
  const writer = await record(join(root, dirs[0].name), days)
  assert.equal(writer, update ? '2.0.0-beta.3' : '2.0.0-beta.4')
  note(`Storage and capture writer: ${writer}`)
}
async function openWeek() {
  await page.getByRole('navigation').getByRole('button', { name: /^My timesheet/ }).click()
}
async function privacy() {
  const upstream = async () => {
    const response = await fetch('http://127.0.0.1:3258/api/desktop/firm/my-week')
    assert(response.ok)
    return (await response.json()).data.tracked[4].seconds
  }
  const before = await upstream()
  assert.equal(before, 28_800)
  const row = page.locator('.session').filter({ has: page.locator('.session-client', { hasText: /Lakeside/ }) }).first()
  await row.click({ timeout: 12_000 })
  const card = page.getByRole('dialog')
  const keep = button(card, 'Keep private')
  await keep.waitFor()
  await shot(page, 'shared')
  const share = await card.locator('.session-shared').innerText()
  assert.match(share, /\b4h\b/)
  assert.match(share, /Lakeside Breweries/)
  assert.doesNotMatch(share, /\b5h\b/)
  assert.match(await card.innerText(), /Piano booking/)
  note(`Mixed session: ${share.split('\n')[0]}`)
  await keep.click()
  await card.getByText(/Kept private from/).waitFor()
  await shot(page, 'private')
  await poll.poll(upstream).toBe(14_400)
  const kept = await upstream()
  note(`Friday seconds in Postgres: ${before} before Keep private, ${kept} while private`)
  await button(card, 'Undo').click()
  await keep.waitFor()
  await poll.poll(upstream).toBe(before)
  note(`Friday after Undo: ${await upstream()} seconds`)
  await page.keyboard.press('Escape')
  await card.waitFor({ state: 'hidden' })
  await shot(page, 'privacy-undone')
}
const shellSynced = () => poll.poll(() => page.evaluate(async () => (await window.daylens.shell()).workAccount?.sync?.state)).toBe('synced')
const recorded = () => page.evaluate(dates => Promise.all(dates.map(async date => (await window.daylens.query({ q: 'day', date })).total_ms)), days)
async function week() {
  await welcome()
  let previous
  if (!update) {
    await launch(4, true)
    await page.locator('.session').first().waitFor()
    await shot(page, 'offline-friday')
    await page.getByRole('navigation').getByRole('button', { name: /, account$/ }).click()
    await page.getByRole('menuitem', { name: /^What .* sees$/ }).click()
    await page.getByText(/Offline. Daylens will retry automatically/).waitFor()
    await shot(page, 'offline-account')
    await openWeek()
    await button(page, 'Try again').waitFor()
    await shot(page, 'offline-week')
    await quit()
  } else {
    await launch(3)
    await page.getByText(/Lakeside stock count/).first().waitFor()
    previous = await recorded()
    assert(previous.every(ms => ms >= 8 * 3600000))
    note(`Beta 3 local day totals in ms: ${previous.join(', ')}`)
    await shot(page, 'beta3-friday')
    await quit()
  }
  await launch(4)
  await page.locator('.session').first().waitFor()
  await shellSynced()
  if (update) {
    const current = await recorded()
    note(`Beta 4 local day totals in ms: ${current.join(', ')}`)
    assert.deepEqual(current.slice(0, -1), previous.slice(0, -1))
    assert(Math.abs(current.at(-1) - previous.at(-1)) < 60_000)
  }
  await shot(page, update ? 'beta4-same-record' : 'reconnected')
  if (!update) {
    try { await privacy() } catch (e) {
      note(`Privacy incomplete: ${e.name}`)
      process.exitCode = 1
      await shot(page, 'privacy-check')
      await page.keyboard.press('Escape')
    }
    await quit()
    await launch(4)
    await shellSynced()
  }
  await openWeek()
  await poll(page.getByRole('spinbutton')).toHaveCount(days.length)
  const hours = await page.getByRole('spinbutton').evaluateAll(inputs => inputs.map(x => Number(x.value)))
  assert.deepEqual(hours, days.map(() => 8))
  note(`Auto-filled hours ${hours.join(', ')}`)
  await shot(page, 'filled')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(page, 'filled-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  const friday = () => page.getByRole('region', { name: /^Friday/ })
  const entry = () => friday().getByRole('spinbutton')
  const description = () => friday().getByRole('textbox')
  const edited = 'Checked the stock count against the ledger.'
  const last = hours.at(-1)
  await entry().fill(String(last - 0.5))
  await description().fill(edited)
  await shot(page, 'edited')
  await desktop.app.evaluate(() => { globalThis.offline = true })
  await button(page, 'Send for approval').click()
  await button(page, 'Check status').waitFor()
  await shot(page, 'offline-send')
  await quit()
  await launch(4, true)
  await openWeek()
  await page.getByText(/Your draft is on this computer/).waitFor()
  await shot(page, 'offline-restart')
  await quit()
  await launch(4)
  await openWeek()
  await poll(description()).toHaveValue(edited)
  await poll(entry()).toHaveValue(String(last - 0.5))
  await entry().scrollIntoViewIfNeeded()
  await shot(page, 'recovered')
  await button(page, 'Save').click()
  await button(page, 'Save').waitFor({ state: 'hidden' })
  await shot(page, 'saved')
  lead = await signIn('Patrick Mugisha', '/timesheets')
  const queue = () => visit(lead, `/timesheets?date=${monday}`)
  await queue()
  await shot(lead, 'lead-before-send')
  assert(!(await lead.locator('body').innerText()).includes(edited))
  await button(page, 'Send for approval').click()
  await page.getByText('Waiting for approval').waitFor()
  await shot(page, 'sent')
  await queue()
  const review = lead.getByRole('region', { name: 'Week details' })
  await review.getByRole('heading', { name: member.name }).waitFor()
  await shot(lead, 'lead-review')
  const notes = review.locator('summary:visible')
  if (await notes.count()) await notes.first().click()
  await shot(lead, 'lead-notes')
  await button(review, 'Send back').click()
  const reason = 'Please include the last half hour on Friday.'
  const dialog = lead.getByRole('dialog')
  await dialog.getByRole('textbox').fill(reason)
  await shot(lead, 'lead-reason')
  await button(dialog, 'Send back').click()
  await dialog.waitFor({ state: 'hidden' })
  await queue()
  await review.getByText(/Waiting for Grace to send it again/).waitFor()
  await shot(lead, 'lead-returned')
  await page.reload()
  await openWeek()
  await page.getByText(reason).waitFor()
  await shot(page, 'returned')
  await entry().fill(String(last))
  await description().fill('Checked the stock count and closed the ledger.')
  await shot(page, 'corrected')
  await button(page, 'Send again').click()
  await page.getByText('Waiting for approval').waitFor()
  await shot(page, 'resent')
  await queue()
  await button(review, 'Approve week').waitFor()
  await shot(lead, 'lead-revised')
  await button(review, 'Approve week').click()
  await review.getByText(/· locked/).waitFor()
  await shot(lead, 'lead-approved')
  await page.reload()
  await openWeek()
  await poll(page.locator('.firm-state')).toContainText('Approved')
  await shot(page, 'approved')
  assert.equal(await page.getByRole('spinbutton').count(), 0)
  await page.locator('.firm-day').last().scrollIntoViewIfNeeded()
  await shot(page, 'approved-friday')
}
try {
  if (!update) {
    try { await start() } catch (error) {
      note(`Start failed: ${error.name}`)
      process.exitCode = 1
    }
  }
  await week()
} catch (error) {
  const line = error.stack?.match(/week-walk\.mjs:\d+/g)
  note(`Stopped ${error.name} ${line?.join(' ') || ''}`)
  console.error('Week interrupted', error.name, line)
  for (const [where, screen] of Object.entries({ desktop: page, lead })) {
    if (screen && !screen.isClosed()) await shot(screen, `${where}-interrupted`).catch(() => {})
  }
  process.exitCode = 1
} finally {
  await quit()
  await browser.close()
  rmSync(world.root, { recursive: true, force: true, maxRetries: 10 })
}
