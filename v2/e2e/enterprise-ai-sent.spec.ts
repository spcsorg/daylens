// Daylens Enterprise's Account lists what was sent to AI and when, as Settings › AI does in the personal app, drawn
// as Account's own rows. Runs only on a build made with VITE_DAYLENS_ENTERPRISE=1.
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, shows, sized, takeErrors } from './daylens.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1', 'Daylens Enterprise only: build and run with VITE_DAYLENS_ENTERPRISE=1')

const at = (iso: string) => Date.parse(iso)

test('Account: Sent to AI lists each hour summary and Ask question with where it went, and a send that got no answer as failed, in Account’s rows', async ({}, info) => {
  const d = await launch({}, (w) => {
    const db = new Database(path.join(w.data, DB_FILE))
    try {
      const send = db.prepare('INSERT INTO ai_sends (at_wall_ms, kind, provider, ref, state) VALUES (?, ?, ?, ?, ?)')
      send.run(at('2031-03-04T23:01:00Z'), 'hour', 'codex', `hour:${at('2031-03-04T22:00:00Z')}`, 'failed')
      send.run(at('2031-03-04T23:02:00Z'), 'hour', 'codex', `hour:${at('2031-03-04T22:00:00Z')}`, 'answered')
      const read = db
        .prepare('INSERT INTO assistant_reads (assistant, at_wall_ms, tool, from_wall_ms, to_wall_ms, query) VALUES (?, ?, ?, ?, ?, ?)')
        .run('Ask Daylens', at('2031-03-05T00:10:00Z'), 'ask', at('2031-03-04T07:00:00Z'), at('2031-03-05T07:00:00Z'), 'Which client took most of Tuesday?').lastInsertRowid
      send.run(at('2031-03-05T00:10:00Z'), 'answer', 'claude-cli', `read:${read}`, 'answered')
    } finally {
      db.close()
    }
  })
  try {
    await sized(d)
    await d.window.getByRole('navigation').getByRole('button', { name: 'Profile and settings' }).click()
    await d.window.getByRole('menu', { name: 'Profile' }).getByRole('menuitem', { name: 'Profile' }).click()
    const account = d.window.getByRole('dialog', { name: 'Settings' }).getByRole('tabpanel', { name: 'Account' })
    const sent = account.getByRole('heading', { name: 'Sent to AI' }).locator('..')
    await sent.scrollIntoViewIfNeeded()
    await shows(sent, ['Ask Daylens: Which client took most of Tuesday?', 'Claude · Tue 4 Mar, 5 PM', 'Summary of the 3 PM hour', 'ChatGPT · Tue 4 Mar, 4 PM'])
    await expect(sent.locator('.settings-row').last()).toContainText('ChatGPT · Tue 4 Mar, 4 PM · Failed: no answer came back')
    await expect(sent.locator('.settings-row').nth(1)).not.toContainText('Failed')
    await expect(sent.locator('.settings-row').first()).toContainText('Ask Daylens')
    // Account's own rows: a line under each on the panel, not the personal app's card.
    const card = sent.locator('.settings-card')
    await expect(card).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(card).toHaveCSS('border-top-width', '0px')
    await expect(sent.locator('.settings-row')).toHaveCount(3)
    await expect(sent.locator('.settings-row').last()).toHaveCSS('border-bottom-width', '1px')
    await expect(account.getByRole('heading', { name: 'Sent to AI' })).toHaveCSS('font-size', '12px')
    const row = sent.locator('.settings-row').first()
    const line = account.locator('.ent-row').first()
    await expect(row).toHaveCSS('min-height', await line.evaluate((e) => getComputedStyle(e).minHeight))
    await expect(row.locator('.settings-row-label')).toHaveCSS('font-size', await line.locator('.ent-row-label').evaluate((e) => getComputedStyle(e).fontSize))
    await d.window.screenshot({ path: info.outputPath('enterprise-account-ai-sent.png'), animations: 'disabled' })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
