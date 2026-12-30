import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DB_FILE } from '../capture/store.ts'
import { close, launch, sized, takeErrors } from './daylens.ts'
import { attach } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

test('same-name checkouts offer separate repository names and Undo', async () => {
  const d = await launch({}, (world) => {
    const db = new Database(path.join(world.data, DB_FILE))
    try {
      for (const [agent, owner] of [['claude', 'red'], ['codex', 'blue']] as const) {
        const dir = path.join(world.root, owner, 'larkspur-web')
        mkdirSync(path.join(dir, '.git'), { recursive: true })
        writeFileSync(path.join(dir, '.git', 'config'), `[remote "origin"]\n  url = https://github.com/${owner}/larkspur-web.git\n`)
        db.prepare("UPDATE agent_turns SET project_dir = ? WHERE lower(agent) LIKE ? AND project_dir LIKE '%larkspur-web'").run(dir, agent + '%')
      }
    } finally { db.close() }
  })
  try {
    await sized(d, { width: 1280, height: 680 })
    const p = d.window
    await p.locator('.session', { hasText: 'Larkspur web' }).first().click({ timeout: 15000 })
    await p.getByRole('button', { name: 'More for Larkspur web' }).click({ timeout: 15000 })
    await expect(p.getByText('Separate blue/larkspur-web', { exact: true })).toBeVisible()
    const red = p.getByText('Separate red/larkspur-web', { exact: true })
    await expect(red).toBeVisible()
    await attach(d, 'repository-choices')
    await red.click()
    await expect(p.locator('.toast')).toContainText('red/larkspur-web is its own project')
    await attach(d, 'repository-split')
    await p.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(p.locator('.toast')).toContainText('is part of Larkspur web')
    expect(takeErrors(d)).toEqual([])
  } finally { await close(d) }
})
