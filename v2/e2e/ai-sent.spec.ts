// Settings › AI lists what was sent to AI and when, from the sends the hour writer and Ask record as they go out.
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, screen, shows, sized, takeErrors } from './daylens.ts'

const at = (iso: string) => Date.parse(iso)

test('Settings › AI: Sent to AI lists each hour summary and Ask question with where it went, and marks a send that got no answer, or was left out when Daylens last stopped, as failed', async ({}, info) => {
  const d = await launch({}, (w) => {
    const db = new Database(path.join(w.data, DB_FILE))
    try {
      const send = db.prepare('INSERT INTO ai_sends (at_wall_ms, kind, provider, ref, state) VALUES (?, ?, ?, ?, ?)')
      send.run(at('2031-03-04T23:02:00Z'), 'hour', 'claude-cli', `hour:${at('2031-03-04T22:00:00Z')}`, 'answered')
      const read = db
        .prepare('INSERT INTO assistant_reads (assistant, at_wall_ms, tool, from_wall_ms, to_wall_ms, query) VALUES (?, ?, ?, ?, ?, ?)')
        .run('Ask Daylens', at('2031-03-05T00:09:00Z'), 'ask', at('2031-03-04T07:00:00Z'), at('2031-03-05T07:00:00Z'), 'When did I send the pricing memo?').lastInsertRowid
      send.run(at('2031-03-05T00:09:00Z'), 'answer', 'anthropic', `read:${read}`, 'failed')
      send.run(at('2031-03-05T00:10:00Z'), 'answer', 'anthropic', `read:${read}`, 'answered')
      send.run(at('2031-03-05T00:11:00Z'), 'answer', 'codex', `read:${read}`, 'sending')
    } finally {
      db.close()
    }
  })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    await screen(d.window, 'Settings')
    await main.getByRole('tab', { name: 'AI', exact: true }).click()
    // The log is folded into one row that says how many there are, and opens in place.
    const open = main.getByRole('button', { name: /^Sent to AI/ })
    await expect(open).toHaveAttribute('aria-expanded', 'false')
    await expect(open).toContainText('4')
    const sent = open.locator('..').locator('.settings-disclosure-body')
    await expect(sent.locator('.settings-row').first()).toBeHidden()
    await open.click()
    await expect(open).toHaveAttribute('aria-expanded', 'true')
    await sent.scrollIntoViewIfNeeded()
    await shows(sent, ['Ask Daylens: When did I send the pricing memo?', 'Anthropic API · Tue 4 Mar, 5 PM', 'Summary of the 3 PM hour', 'Claude · Tue 4 Mar, 4 PM'])
    const rows = sent.locator('.settings-row')
    await expect(rows).toHaveCount(4)
    await expect(rows.first()).toContainText('ChatGPT · Tue 4 Mar, 5 PM · Failed: no answer came back')
    await expect(rows.nth(1)).toContainText('Ask Daylens: When did I send the pricing memo?')
    await expect(rows.nth(1)).not.toContainText('Failed')
    await expect(rows.nth(2)).toContainText('Anthropic API · Tue 4 Mar, 5 PM · Failed: no answer came back')
    await expect(rows.last()).not.toContainText('Failed')
    await d.window.screenshot({ path: info.outputPath('settings-ai-sent.png'), animations: 'disabled' })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
