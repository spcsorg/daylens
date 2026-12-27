import { chromium } from '@playwright/test'
import Database from 'better-sqlite3'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { claude, claudeCtx } from '../tests/agents/fixtures.ts'

export const wait = (ms) => new Promise((r) => setTimeout(r, ms))
export const DIR = process.env.PROOF_DIR, OUT = path.resolve('build/proof'); mkdirSync(OUT, { recursive: true })
export const FOLDER = path.join(process.env.LOCALAPPDATA, 'Programs', 'daylens-enterprise'), EXE = path.join(FOLDER, 'Daylens Enterprise.exe')
export const DATA = path.join(process.env.APPDATA, 'Daylens V2 Shell Enterprise'), PENDING = path.join(process.env.LOCALAPPDATA, 'daylens-enterprise-updater', 'pending')
export const { staff, outside } = JSON.parse(readFileSync(path.join(DIR, 'people.json'), 'utf8'))
export const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
let failed = 0
export const say = (t) => console.log(`${new Date().toISOString().slice(11, 19)} ${t}`)
export const check = (what, ok, detail = '') => { say(`${ok ? 'PASS' : 'FAIL'}  ${what}  ${detail}`); if (!ok) failed++; return !!ok }
export const done = () => { console.log(failed ? `FAILED ${failed}` : 'ALL PASSED'); process.exit(failed ? 1 : 0) }
export const until = async (f, ms, every = 1000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(every)) { const v = await Promise.resolve().then(f).catch(() => null); if (v) return v } return null }
export const desk = (c, v = '') => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'proof/desk.ps1', c, ...(v ? [v] : [])], { encoding: 'utf8' }))
// An update is offered once the person is back in Daylens, not while they work elsewhere.
export const offered = () => until(() => desk('update') || (desk('front'), false), 180_000, 3000)
export const state = () => desk('state')
export const version = () => state().installed.map((i) => i.version).join()
export const screenShot = (n) => { try { desk('shot', path.join(OUT, n + '.png')) } catch (e) { say('no picture: ' + e.message.slice(0, 80)) } }
export const mode = (m) => fetch('http://127.0.0.1:9100/mode', { method: 'POST', body: JSON.stringify(m) })
export const serverLog = () => readFileSync(path.join(DIR, 'server.log'), 'utf8')
export const install = (file, args = ['/S']) => spawnSync(file, args, { timeout: 300_000 }).status
export const installerOf = (which) => { const d = path.resolve('installers', which); return path.join(d, readdirSync(d).find((f) => f.endsWith('.exe'))) }
export function publish(file) { const r = spawnSync(process.execPath, ['app/package/publishEnterprise.ts', file], { encoding: 'utf8' }); say((r.stdout + r.stderr).trim().replaceAll('\n', ' | ')); return r.status === 0 }

let browser
export async function start(launch = true) {
  if (launch) spawn(EXE, ['--remote-debugging-port=9222'], { detached: true, stdio: 'ignore' }).unref()
  if (!await until(() => fetch('http://127.0.0.1:9222/json/version').then((r) => r.ok), 90_000)) throw new Error('Daylens did not open its window')
  browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
  const page = await until(() => browser.contexts()[0]?.pages()[0], 30_000)
  page.setDefaultTimeout(30_000)
  await page.bringToFront()
  return page
}
export async function letGo() { await browser?.close().catch(() => {}); browser = undefined }
export async function quit() {
  // The invented person keeps their hands off the mouse meanwhile, or their click closes the menu.
  const hold = path.join(DIR, 'hold'); writeFileSync(hold, ''); await wait(500)
  // Windows closes a menu whose app isn't in front.
  try { const front = desk('front'); await wait(700); desk('tray'); await wait(1500); screenShot('tray-menu'); say(`   in front: ${front}`); desk('menu', 'Quit Daylens') } finally { rmSync(hold) }
  const ok = await until(() => state().app === 0, 40_000)
  await letGo(); return ok
}
export async function kill() { await letGo(); spawnSync('taskkill', ['/im', 'Daylens Enterprise.exe', '/t', '/f']); await until(() => state().app === 0, 20_000) }
export const shell = (page) => page.evaluate(() => window.daylens.shell())
export const shot = (page, n) => page.screenshot({ path: path.join(OUT, n + '.png'), animations: 'disabled' }).catch(() => {})
export const button = (page, name) => page.getByRole('button', { name, exact: true })
export async function signIn(page) {
  await page.getByRole('textbox', { name: 'Work email' }).fill(staff.email)
  await button(page, 'Continue').click()
  await page.locator('input[autocomplete="one-time-code"]').fill('424242')
  await page.getByRole('heading', { name: 'Your calendar fills itself in' }).waitFor()
}
export const today = (page) => page.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })
// An invented window that is clicked every ten seconds, as someone working in it would.
export function work(title) {
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'proof/person.ps1', title], { stdio: 'ignore' })
  return () => spawnSync('taskkill', ['/pid', String(p.pid), '/t', '/f'])
}
export const records = () => existsSync(path.join(DATA, 'members')) ? readdirSync(path.join(DATA, 'members')).map((d) => path.join(DATA, 'members', d, 'daylens-v2.sqlite')).filter(existsSync) : []
export function counts() {
  const [file] = records(); if (!file) return {}
  const db = new Database(file, { readonly: true })
  try {
    const has = new Set(db.prepare("select name from sqlite_master where type='table'").pluck().all())
    const n = Object.fromEntries(['observations', 'intervals', 'hours', 'capture_runs', 'corrections', 'exclusions'].filter((t) => has.has(t)).map((t) => [t, db.prepare(`select count(*) from ${t}`).pluck().get()]))
    return { ...n, titles: db.prepare("select count(*) from observations where instr(coalesce(title,''), 'Harbour tender') > 0").pluck().get() }
  } finally { db.close() }
}
// An invented coding session, as Claude Code writes one, started at a time.
export function session(at) {
  const c = claudeCtx(), dir = path.join(process.env.USERPROFILE, '.claude', 'projects', '-proof'); mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, c.session + '.jsonl'), [claude.prompt(c, at, 'hi'), claude.assistant(c, at + 1000, 'end_turn')].map((l) => l + '\n').join(''))
  return c.session
}
export function sessions() {
  const db = new Database(p0(), { readonly: true })
  try { return db.prepare('select distinct session_id from agent_turns').pluck().all() } finally { db.close() }
}
export const kept = (before, after) => Object.keys(before).every((k) => !(k in after) || after[k] >= before[k])
export function firstWork() {
  const db = new Database(p0(), { readonly: true })
  try { return db.prepare("select min(event_wall_ms) from observations where source != 'history' and (kind = 'focus' or instr(coalesce(title,''), 'Harbour tender') > 0)").pluck().get() } finally { db.close() }
}
const p0 = () => records()[0]
