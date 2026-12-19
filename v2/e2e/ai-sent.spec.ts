// Settings › AI lists what was sent to AI and when, from the usage the hour writer and Ask record.
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, screen, shows, sized, takeErrors } from './daylens.ts'

const at = (iso: string) => Date.parse(iso)

test('Settings › AI: Sent to AI lists each hour summary and Ask question with where it went', async ({}, info) => {
  const d = await launch({}, (w) => {
    const db = new Database(path.join(w.data, DB_FILE))
    try {
      const usage = db.prepare('INSERT INTO usage_ledger (at_wall_ms, kind, provider, model, input_tokens, output_tokens, cost_micro_usd, ref) VALUES (?, ?, ?, ?, 1, 1, 0, ?)')
      usage.run(at('2031-03-04T23:02:00Z'), 'hour', 'claude-cli', 'm', `hour:${at('2031-03-04T22:00:00Z')}`)
      const read = db
        .prepare('INSERT INTO assistant_reads (assistant, at_wall_ms, tool, from_wall_ms, to_wall_ms, query) VALUES (?, ?, ?, ?, ?, ?)')
        .run('Ask Daylens', at('2031-03-05T00:10:00Z'), 'ask', at('2031-03-04T07:00:00Z'), at('2031-03-05T07:00:00Z'), 'When did I send the pricing memo?').lastInsertRowid
      usage.run(at('2031-03-05T00:10:00Z'), 'answer', 'anthropic', 'm', `read:${read}`)
    } finally {
      db.close()
    }
  })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    await screen(d.window, 'Settings')
    await main.getByRole('tab', { name: 'AI', exact: true }).click()
    const sent = main.getByRole('heading', { name: 'Sent to AI' }).locator('..')
    await sent.scrollIntoViewIfNeeded()
    await shows(sent, ['Ask Daylens: When did I send the pricing memo?', 'Anthropic API · Tue 4 Mar, 5 PM', 'Summary of the 3 PM hour', 'Claude · Tue 4 Mar, 4 PM'])
    await expect(sent.locator('.settings-row').first()).toContainText('Ask Daylens')
    await d.window.screenshot({ path: info.outputPath('settings-ai-sent.png'), animations: 'disabled' })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
