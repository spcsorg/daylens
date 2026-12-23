import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, screen, takeErrors } from './daylens.ts'
import { fakeClaude } from './fakeClaude.ts'
import fixtures from './fixtures.json' with { type: 'json' }

test.skip(process.env.VITE_DAYLENS_ENTERPRISE === '1', 'A saved Anthropic key is personal only')

test('with a saved key nobody lets Daylens read, it still records, opens and shows history', async () => {
  test.skip(!!process.env.DAYLENS_E2E_APP, 'The key store is replaced from source only')
  let key = ''
  const d = await launch({}, (world) => {
    key = path.join(world.data, 'anthropic-key')
    writeFileSync(key, 'sealed')
    fakeClaude(world)
  }, [fileURLToPath(new URL('./key-never-answers.ts', import.meta.url))])
  try {
    const db = new Database(path.join(d.world.data, DB_FILE), { readonly: true, fileMustExist: true })
    try {
      const recorded = db.prepare('SELECT count(*) FROM observations WHERE last_seen_wall_ms >= ?').pluck()
      await expect.poll(() => recorded.get(Date.parse(fixtures.now))).toBeGreaterThan(0)
    } finally {
      db.close()
    }
    await expect(d.window.getByRole('main')).toContainText('Answered the Thursday review notes')
    await screen(d.window, 'Chat')
    await expect(d.window.getByRole('main').getByRole('button', { name: 'Use Claude Code' })).toBeVisible()
    expect(readFileSync(key, 'utf8')).toBe('sealed')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a key saved by an earlier Daylens can still be read', async () => {
  // The world's home has no keychain, so macOS would stop and ask about that. Playwright turns on Chromium's pretend one
  // only when it runs Daylens from source.
  const d = await launch({ world: 'empty' }, undefined, process.env.DAYLENS_E2E_APP ? ['--use-mock-keychain'] : undefined)
  try {
    // Without a keyring, as on GitHub's Linux, no key could have been saved.
    test.skip(!await d.app.evaluate(({ safeStorage }) => safeStorage.isEncryptionAvailable()), 'No secure storage here')
    expect(await d.app.evaluate(async ({ safeStorage }) => (await safeStorage.decryptStringAsync(safeStorage.encryptString('sk-ant-example'))).result)).toBe('sk-ant-example')
  } finally {
    await close(d)
  }
})
