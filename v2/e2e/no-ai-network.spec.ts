import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import { once } from 'node:events'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DB_FILE } from '../capture/store.ts'
import type { AiProviders } from '../app/shared/ai.ts'
import type { SyncPayload } from '../app/shared/desktopSync.ts'
import type { ActionResult, ShellState } from '../app/shared/types.ts'
import { close, launch, screen, shows, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

const edition = process.env.DAYLENS_NO_AI_EDITION
const enterprise = edition === 'enterprise'
test.skip(!edition || process.platform !== 'linux', 'Run in the isolated namespace with bash e2e/no-ai-network.sh')

const member = { memberId: 'member_1', orgId: 'org_1', name: 'Example Employee', email: 'staff@example.test', orgName: 'Example Firm', role: 'employee' }
const issuer = 'https://clerk.daylens.test'
const server = 'http://127.0.0.1:43210'
const dueHour = Date.parse('2031-03-04T23:00:00Z')
const saved = (file: string, value: string) => writeFileSync(file, Buffer.from(value).reverse(), { mode: 0o600 })

test('No AI records and answers locally even with all three providers ready', async () => {
  const uploads: SyncPayload[] = []
  const unexpected: string[] = []
  const calls: string[] = []
  const route: RequestListener = async (req, res) => {
    const key = `${req.method} ${req.headers.host}${req.url}`
    calls.push(key)
    let answer: unknown
    if (req.headers.origin === 'daylens://app') {
      if (key === 'POST clerk.daylens.test/v1/client/sessions/sess_1/tokens?_is_native=1&__clerk_api_version=2026-08-20' && req.headers.authorization === 'Bearer fixture-client-token') {
        answer = { jwt: 'fixture-session-token' }
      } else if (req.headers.authorization === 'Bearer fixture-session-token') {
        if (key === 'GET 127.0.0.1:43210/api/desktop/me') answer = member
        if (req.headers['x-daylens-org'] === member.orgId && req.headers['x-daylens-member'] === member.memberId) {
          if (key === 'GET 127.0.0.1:43210/api/desktop/sync') answer = { clients: [], projects: [], timeZone: fixtures.zone }
          if (key === 'POST 127.0.0.1:43210/api/desktop/sync') {
            const parts: Buffer[] = []
            for await (const part of req) parts.push(part as Buffer)
            uploads.push(JSON.parse(Buffer.concat(parts).toString()) as SyncPayload)
            answer = { ok: true }
          }
        }
      }
    }
    if (!answer) unexpected.push(key)
    res.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer ?? {}))
  }

  const services = []
  if (enterprise) {
    const dir = process.env.DAYLENS_NO_AI_FIXTURES!
    services.push(
      createTlsServer({ key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) }, route).listen(443, '127.0.0.2'),
      createServer(route).listen(43210, '127.0.0.1'),
    )
  }
  let data: string
  try {
    await Promise.all(services.map(service => once(service, 'listening')))
    const d = await launch({}, w => {
      let prefs = w.shell
      data = w.data
      if (enterprise) {
        delete w.env.DAYLENS_V2_HISTORY_HOME
        const base = path.join(w.shell, 'Enterprise')
        const members = path.join(base, 'members')
        mkdirSync(members, { recursive: true })
        prefs = data = path.join(members, createHash('sha256').update(JSON.stringify([member.orgId, member.memberId])).digest('hex'))
        renameSync(w.data, data)
        saved(path.join(base, 'work-session'), JSON.stringify({ issuer, me: server + '/api/desktop/me', session: 'sess_1', token: 'fixture-client-token' }))
      }
      writeFileSync(path.join(prefs, 'shell.json'), JSON.stringify({ onboarded: true, sawFirm: true, appearance: 'system', sharing: false, aiProvider: 'none' }))
      saved(path.join(data, 'anthropic-key'), 'sk-ant-invented-no-ai-test')
      const db = new Database(path.join(data, DB_FILE))
      try {
        const update = db.prepare("UPDATE hours SET status = 'facts', title = NULL, summary = NULL, detail = NULL, writer = NULL WHERE start_wall_ms = ?")
        expect(update.run(dueHour).changes).toBe(1)
      } finally { db.close() }
      const bin = path.join(w.home, 'bin')
      mkdirSync(bin)
      w.env.PATH = `${bin}:${w.env.PATH}`
      for (const [name, home, args, answer] of [
        ['claude', '.claude', 'auth status --json', '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}'],
        ['codex', '.codex', 'login status', 'Logged in using ChatGPT'],
      ] as const) {
        writeFileSync(path.join(w.home, home, 'auth.json'), JSON.stringify({ token: 'invented-' + name }))
        writeFileSync(path.join(bin, name), `#!/bin/sh
if [ "$*" = '${args}' ] && [ -s "$HOME/${home}/auth.json" ]; then
  printf '%s\\n' '${answer}'
else
  node -e "require('node:net').connect(443, '192.0.2.19').on('error', () => process.exit(1))"
fi
`, { mode: 0o700 })
      }
    }, [
      '--inspect=127.0.0.1:43111',
      '--remote-debugging-port=43112',
      fileURLToPath(new URL('./no-ai-keyring.ts', import.meta.url)),
    ])
    try {
      await sized(d)
      const p = d.window
      const sql = (text: string) => {
        const db = new Database(path.join(data, DB_FILE), { readonly: true, fileMustExist: true })
        try { return db.prepare(text).pluck().get() } finally { db.close() }
      }
      const state = () => p.evaluate(() => (window as unknown as { daylens: { shell(): Promise<ShellState> } }).daylens.shell())
      await expect.poll(state).toMatchObject({ capture: 'running', helper: { running: true }, ...(enterprise && { workAccount: { member } }) })
      await expect.poll(() => sql("SELECT count(*) FROM observations WHERE source = 'demo' AND kind = 'focus'")).toBeGreaterThan(0)
      if (enterprise) await expect(p.getByRole('main').getByText('Notion', { exact: true }).last()).toBeVisible()
      else {
        // What the recorder saw since the start is in the session going on now.
        await p.locator('.session[data-current]').click()
        await expect(p.locator('.session-card').getByText('Pricing research', { exact: true })).toBeVisible()
        await p.keyboard.press('Escape')
        await expect(p.locator('.session-card')).toHaveCount(0)
      }
      await expect(p.getByRole('main')).toContainText(fixtures.hour.open)
      await p.getByText(fixtures.hour.open, { exact: true }).click()
      const hour = enterprise ? p.getByRole('dialog', { name: fixtures.hour.open }) : p.locator('.session-card')
      await shows(hour, (enterprise ? fixtures.hour.expect : fixtures.hour.session).slice(0, 1))
      await p.keyboard.press('Escape')
      await expect(hour).toHaveCount(0)

      if (enterprise) await p.getByRole('banner').getByRole('button', { name: 'Ask Daylens', exact: true }).click()
      else await screen(p, 'Chat')
      const ask = p.getByRole(enterprise ? 'complementary' : 'main')
      // Personal Chat has nothing to ask with while AI is off, and says so.
      if (!enterprise) await expect(ask.getByRole('heading', { name: 'AI is off in Settings' })).toBeVisible()
      const field = ask.getByRole('textbox', { name: 'Ask Daylens' })
      for (const [i, { question, expect: [match] }] of fixtures.ask.slice(0, enterprise ? 2 : 0).entries()) {
        await field.fill(question)
        await ask.getByRole('button', { name: 'Send', exact: true }).click()
        await shows(ask.locator('.ask-exchange').nth(i), [question, match!])
      }
      if (enterprise) {
        await ask.getByRole('button', { name: 'Close Ask Daylens' }).click()
        await p.keyboard.press('Control+Comma')
      } else await screen(p, 'Settings')
      await p.getByRole('tab', { name: enterprise ? 'Account' : 'AI', exact: true }).click()
      await expect(p.getByRole('radio', { name: 'No AI', exact: true })).toBeChecked()
      const options = await p.evaluate(() => (window as unknown as { daylens: { action(input: { a: string }): Promise<ActionResult> } }).daylens.action({ a: 'ai_providers' }))
      expect(options).toMatchObject({ ok: true })
      if (!options.ok) throw new Error(options.error)
      expect(options.result as AiProviders).toMatchObject({
        selected: 'none', active: 'none', saved: true,
        claude: { installed: true, signedIn: true }, codex: { installed: true, signedIn: true },
      })
      expect(sql('SELECT count(*) FROM ai_sends')).toBe(0)
      expect(sql(`SELECT status FROM hours WHERE start_wall_ms = ${dueHour}`)).toBe('facts')
      if (enterprise) {
        await expect.poll(() => uploads.flatMap(sync => sync.blocks).length).toBeGreaterThan(0)
        expect(calls).toContain('GET 127.0.0.1:43210/api/desktop/sync')
        for (const upload of uploads) {
          expect(Object.keys(upload).sort()).toEqual(['appVersion', 'blocks', 'deviceId', 'platform'])
          for (const block of upload.blocks) {
            expect(Object.keys(block).sort()).toEqual(['app', 'attribution', 'clientId', 'confidence', 'deleted', 'endMs', 'id', 'kind', 'label', 'projectId', 'revision', 'startMs', 'summary'])
            expect(block.summary).toBeNull()
          }
        }
        for (const text of ['Pricing research', fixtures.hour.open, ...fixtures.ask.slice(0, 2).map(row => row.question)]) {
          expect(JSON.stringify(uploads)).not.toContain(text)
        }
      }
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
    expect(unexpected).toEqual([])
  } finally {
    await Promise.all(services.map(service => new Promise<void>(resolve => service.close(() => resolve()))))
  }
})
