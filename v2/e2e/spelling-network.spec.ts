import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { source } from '../app/tools/world.ts'
import { close, launch, screen } from './daylens.ts'

test.skip(process.platform !== 'linux' || !!process.env.DAYLENS_E2E_APP || process.env.VITE_DAYLENS_ENTERPRISE === '1', 'Personal Linux source build only')

test('starting Daylens does not download a spelling dictionary', async ({}, info) => {
  const file = info.outputPath('netlog.json')
  mkdirSync(path.dirname(file), { recursive: true })
  const d = await launch({}, undefined, [
    `--log-net-log=${file}`,
    '--host-resolver-rules=MAP * ~NOTFOUND',
    ...source().args,
  ])
  try {
    // An AI already picked, so there is a field to type in; nothing is sent.
    await d.window.evaluate(() => localStorage.setItem('daylens.chatPick', JSON.stringify({ harness: 'claude', model: 'opus', effort: null, name: 'Opus' })))
    await d.window.reload()
    await screen(d.window, 'Chat')
    const field = d.window.getByPlaceholder('Ask anything')
    await field.fill('Teh apricot order')
    await expect(field).toHaveValue('Teh apricot order')
  } finally {
    await close(d)
  }
  const { constants, events } = JSON.parse(readFileSync(file, 'utf8')) as {
    constants: { logEventTypes: { URL_REQUEST_START_JOB: number } }
    events: { type: number; params?: { url?: string } }[]
  }
  expect(events.length).toBeGreaterThan(0)
  const urls = events.filter(e => e.type === constants.logEventTypes.URL_REQUEST_START_JOB).map(e => e.params?.url ?? '')
  expect(urls.filter(url => /\.bdic(?:[?#]|$)/.test(url))).toEqual([])
})
