// With Daylens Enterprise on the same computer: its name in Search and Enter opens it in this one's place, and
// coming back opens this one where the person was, with nothing recorded from between.
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { once } from 'node:events'
import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { launch, open, openSearch, screen, takeErrors } from './daylens.ts'
import { handBack, handed, installOther, recordedLast, switchDir } from './otherDaylens.ts'

test.skip(process.platform === 'win32', 'The stand-in for the other app is a shell script')

test('Enterprise and Enter switches to it, and coming back returns to the same screen', async () => {
  let d = await launch({}, (w) => installOther(w, 'enterprise'))
  const { world } = d
  const last = () => {
    const db = new Database(path.join(world.data, DB_FILE), { readonly: true, fileMustExist: true })
    try {
      return {
        run: db.prepare('SELECT end_reason FROM capture_runs ORDER BY id DESC LIMIT 1').pluck().get(),
        refused: db.prepare('SELECT since_wall_ms AS since, until_wall_ms AS until FROM pauses ORDER BY id DESC LIMIT 1').get() as { since: number; until: number } | undefined,
      }
    } finally {
      db.close()
    }
  }
  try {
    await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setBounds({ x: 20, y: 60, width: 900, height: 600 }))
    await screen(d.window, 'Chat')
    await openSearch(d)
    const field = d.window.getByRole('dialog', { name: 'Search' }).getByRole('textbox')
    await field.fill('Enterprise')
    await expect(d.window.getByRole('button', { name: /Switch to Enterprise/ })).toBeVisible()
    await field.press('Enter')
    const choice = d.window.getByRole('dialog', { name: 'Switch to Enterprise' })
    await expect(choice).toBeVisible()
    expect(takeErrors(d)).toEqual([])
    const bounds = await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getNormalBounds())
    const left = await d.app.evaluate(() => Date.now())
    const exited = once(d.app.process(), 'exit')
    await choice.getByRole('button', { name: 'Review history' }).click().catch(() => {})
    await exited
    expect(handed(world)).toMatchObject({ open: 'enterprise', pid: 0, bounds, review: 'personal' })
    expect(recordedLast(world)).toBe('personal')
    expect(last().run, 'its record was closed first').toBe('service_stopped')

    const moved = { ...bounds, x: bounds.x + 30, y: bounds.y + 20 }
    handBack(world, 'personal', moved)
    world.env.DAYLENS_TEST_NOW = new Date(left + 30 * 60_000).toISOString()
    d = await open(world)
    await expect(d.window.getByRole('navigation').getByRole('button', { name: /^Chat/ })).toHaveAttribute('aria-current', 'page')
    if (process.env.DAYLENS_WINDOW_AT === undefined) expect(await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getNormalBounds())).toEqual(moved)
    await expect.poll(() => { const { refused } = last(); return !!refused && refused.until >= left + 30 * 60_000 }, { message: 'the time between is refused' }).toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await d.app.close().catch(() => {})
    rmSync(world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('with switching disabled Enterprise is only a search', async () => {
  const d = await launch()
  try {
    await expect(d.window.getByRole('navigation')).toBeVisible()
    await openSearch(d)
    const field = d.window.getByRole('dialog', { name: 'Search' }).getByRole('textbox')
    await field.fill('enterprise')
    await expect(d.window.getByRole('dialog', { name: 'Search' })).toContainText('open Daylens Enterprise on this computer')
    await expect(d.window.getByText('Ask “enterprise”')).toHaveCount(0)
    for (let i = 0; i < 4; i++) await field.press('Enter')
    await d.window.waitForTimeout(500)
    expect(await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  } finally {
    await d.app.close()
    rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('one Enter offers a missing Enterprise and cancelling leaves personal Daylens recording', async () => {
  test.skip(process.platform !== 'darwin')
  const d = await launch({}, (w) => {
    w.env.DAYLENS_SWITCH_DIR = switchDir(w)
    w.env.DAYLENS_TEST_INSTALL = JSON.stringify({ folders: [path.join(w.root, 'Applications')] })
  })
  try {
    await screen(d.window, 'Chat')
    await openSearch(d)
    const field = d.window.getByRole('dialog', { name: 'Search' }).getByRole('textbox')
    await field.fill('enterprise')
    const offer = d.window.getByRole('dialog', { name: 'Install Daylens Enterprise' })
    await field.press('Enter')
    await expect(offer).toBeVisible()
    await offer.getByRole('button', { name: 'Cancel' }).click()
    await expect(offer).toHaveCount(0)
    await expect(d.window.getByRole('navigation').getByRole('button', { name: /^Chat/ })).toHaveAttribute('aria-current', 'page')
    expect(recordedLast(d.world)).toBe('personal')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await d.app.close()
    rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('back from sign-in leaves personal recording in the same window with current exclusions', async () => {
  const d = await launch({}, (w) => installOther(w, 'enterprise', true))
  try {
    await screen(d.window, 'Chat')
    await openSearch(d)
    const field = d.window.getByRole('dialog', { name: 'Search' }).getByRole('textbox')
    await field.fill('enterprise')
    await field.press('Enter')
    await d.window.getByRole('button', { name: 'Switch only' }).click()
    await expect.poll(() => existsSync(path.join(switchDir(d.world), 'handed.json'))).toBe(true)
    expect(existsSync(path.join(switchDir(d.world), 'carry.json'))).toBe(true)
    await expect.poll(() => existsSync(path.join(switchDir(d.world), 'carry.json'))).toBe(false)
    await expect(d.window.getByRole('navigation').getByRole('button', { name: /^Chat/ })).toHaveAttribute('aria-current', 'page')
    expect(recordedLast(d.world)).toBe('personal')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await d.app.close().catch(() => {})
    rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
  }
})
