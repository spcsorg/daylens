import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { World } from '../app/tools/world.ts'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, sized, type Daylens } from './daylens.ts'
import { attach } from './work.ts'

const size = { width: 1280, height: 680 }
async function both(d: Daylens, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await d.window.emulateMedia({ colorScheme })
    await d.window.waitForTimeout(600)
    await attach(d, name + '-' + colorScheme)
  }
}

// Closed from Friday evening to this morning, and nothing recorded in between.
const closedForDays = (world: World) => {
  const db = new Database(path.join(world.data, DB_FILE))
  const [from, to] = [Date.parse('2031-02-28T19:26:00-07:00'), Date.parse('2031-03-04T08:48:00-07:00')]
  db.pragma('foreign_keys = OFF')
  db.prepare('DELETE FROM intervals WHERE start_wall_ms >= ? AND start_wall_ms < ?').run(from, to)
  db.prepare('DELETE FROM observations WHERE event_wall_ms >= ? AND event_wall_ms < ?').run(from, to)
  db.prepare("DELETE FROM capture_gaps WHERE start_wall_ms >= ? AND start_wall_ms < ?").run(from, to)
  db.prepare("INSERT INTO capture_gaps (reason, scope, start_wall_ms, end_wall_ms, detail) VALUES ('service_down', 'all', ?, ?, '{\"clean_stop\":true}')").run(from, to)
  db.close()
}

test('Daylens was closed for days', async () => {
  const d = await launch({}, closedForDays)
  try {
    await sized(d, size)
    const w = d.window
    console.log('login item', await d.app.evaluate(({ app }) => JSON.stringify(app.getLoginItemSettings())))
    if (process.env.BEFORE === '1') {
      await w.locator('.session-day').waitFor()
      await both(d, '1-closed-today')
      await w.getByRole('button', { name: 'Previous day' }).click()
      await both(d, '2-closed-missed-day')
      return
    }
    await expect(w.locator('.notice.history')).toContainText('Daylens wasn’t running from Friday 7:26 PM to today 8:48 AM.')
    await both(d, '1-closed-today')
    await w.getByRole('button', { name: 'Previous day' }).click()
    await expect(w.locator('.session-none')).toHaveText('Daylens wasn’t running')
    await both(d, '2-closed-missed-day')
    await w.getByRole('button', { name: 'Next day' }).click()
    await w.getByRole('button', { name: 'Dismiss' }).click()
    await expect(w.locator('.notice.history')).toHaveCount(0)
    await w.reload()
    await w.locator('.session-day').waitFor()
    await w.waitForTimeout(1500)
    await expect(w.locator('.notice.history')).toHaveCount(0)
  } finally { await close(d) }
})

// The website and the docs become two repositories, each in a folder called pilot.
const twoPilots = (world: World) => {
  const db = new Database(path.join(world.data, DB_FILE))
  const code = path.join(world.home, 'code')
  for (const [was, owner] of [['larkspur-web', 'red'], ['larkspur-docs', 'blue']] as const) {
    const dir = path.join(code, owner, 'pilot')
    mkdirSync(path.join(dir, '.git'), { recursive: true })
    writeFileSync(path.join(dir, '.git', 'config'), `[remote "origin"]\n\turl = git@github.com:${owner}/pilot.git\n`)
    for (const table of ['agent_turns', 'agent_sessions']) db.prepare(`UPDATE ${table} SET project_dir = ? WHERE project_dir = ?`).run(dir, path.join(code, was))
  }
  db.prepare("UPDATE intervals SET title = replace(title, ' — larkspur-web', ' — pilot') WHERE title LIKE '% — larkspur-web'").run()
  db.close()
}

test('two projects share a folder name', async () => {
  const d = await launch({}, twoPilots)
  try {
    await sized(d, size)
    const w = d.window
    await w.locator('.session', { hasText: 'Pricing tiers draft' }).first().click()
    const card = w.getByRole('dialog')
    const more = card.getByRole('button', { name: 'More for Pilot' })
    if (process.env.BEFORE === '1') {
      await expect(card.getByRole('heading', { name: 'Pilot' })).toBeVisible()
      await expect(more).toHaveCount(0)
    } else await more.click()
    if (process.env.BEFORE === '1') {
      await both(d, '3-pilot-menu')
      await w.keyboard.press('Escape')
      await both(d, '5-pilot-day-after')
      return
    }
    await expect(w.getByRole('button', { name: 'Separate red/pilot' })).toBeVisible()
    await expect(w.getByRole('button', { name: 'Separate blue/pilot' })).toBeVisible()
    await both(d, '3-pilot-menu')
    await w.getByRole('button', { name: 'Separate red/pilot' }).click()
    await expect(w.locator('.toast')).toContainText('red/pilot is its own project')
    await both(d, '4-pilot-separated')
    await w.keyboard.press('Escape')
    await both(d, '5-pilot-day-after')
  } finally { await close(d) }
})
