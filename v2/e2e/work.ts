// A signed-in member of an invented firm, for the Enterprise specs.
import { test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Firm, QueueRow } from '../app/shared/firm.ts'
import type { SyncConfig, SyncPayload, TimesheetUnsent } from '../app/shared/desktopSync.ts'
import type { Daylens } from './daylens.ts'
import { member } from './member.ts'

export { member }

export async function attach(d: Daylens, name: string) {
  const theme = /-(light|dark)$/.exec(name)?.[1]
  // The OS change can reach the renderer after Playwright has already disabled animations for the screenshot.
  if (theme) {
    await d.window.waitForFunction(expected => {
      if (document.documentElement.dataset.theme !== expected) return false
      return !document.getAnimations().some(a => a instanceof CSSTransition && a.transitionProperty.endsWith('color') && (a.pending || a.playState === 'running'))
    }, theme, { timeout: 5000 })
  }
  await test.info().attach(name, {
    body: await d.window.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled', scale: 'css' }), contentType: 'image/png',
  })
}

// Keep the real account, IPC and vault paths. Stub the network, browser and OS keyring.
export async function fakeServices(d: Daylens, offline = false, person: typeof member & Pick<SyncConfig, 'appRules'> = member) {
  return d.app.evaluateHandle(({ safeStorage, shell }, { person, offline }) => {
    safeStorage.isEncryptionAvailable = () => true
    if (process.platform === 'linux') safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
    safeStorage.encryptString = (value) => Buffer.from(value).reverse()
    safeStorage.decryptString = (value) => Buffer.from(value).reverse().toString()
    const factor = { strategy: 'email_code', email_address_id: 'idn_1' }
    const start = { id: 'sia_1', status: 'needs_first_factor', supported_first_factors: [factor] }
    const headers = { Authorization: 'Bearer fixture-client-token' }
    const sync = { offline, removed: false, reads: 0, failed: [] as SyncPayload[], accepted: [] as SyncPayload[], opened: [] as string[], timesheet: null as TimesheetUnsent | null,
      // The firm's pages: none until a test gives them, as on a server from before them.
      firm: null as { firm: Firm; answers: Partial<Record<string, unknown>> } | null, firmMs: 0, read: [] as string[], changes: [] as { change: string; body: unknown }[], refuse: null as string | null, closed: [] as string[],
      holdFolders: null as PromiseWithResolvers<void> | null,
      holdReview: null as PromiseWithResolvers<void> | null,
      holdApprovals: null as PromiseWithResolvers<void> | null,
      // Chat's replies in order: what the AI streams, or a refusal. And what was asked for each.
      chat: [] as (string | { status: number; body: object })[], asked: [] as unknown[] }
    // The server's own part of each change, as far as the app shows it.
    const apply = (change: string, body: any) => {
      const { firm, answers } = sync.firm!
      if (change === 'folders') return answers.folders = { ...answers.folders as object, selected: body }
      if (change === 'request-project') {
        answers['my-week'] = { ...answers['my-week'] as object, projectRequest: { status: 'pending', with: 'Amara Quill' } }
        return answers['my-week']
      }
      if (change === 'review-project') {
        answers.approvals = { ...answers.approvals as object, projectInbox: undefined }
        return {}
      }
      if (change === 'request-change') {
        answers['my-week'] = { ...answers['my-week'] as object, changeRequest: body.reason }
        return answers['my-week']
      }
      if (change === 'my-week') {
        answers['my-week'] = { ...answers['my-week'] as object, version: body.version + 1, lines: body.lines, status: body.submit ? 'submitted' : 'draft' }
        return answers['my-week']
      }
      const status = change === 'approve' ? 'approved' : change === 'send-back' ? 'rejected' : 'submitted'
      const queue = answers.approvals as { people: QueueRow[] }
      for (const { id, version } of body.sheets ?? [body.sheet]) {
        const row = queue.people.find((p) => p.sheet?.id === id)!
        row.status = status
        row.sheet!.version = version + 1
        answers['approval ' + id] = { ...answers['approval ' + id] as object, version: version + 1, status, note: body.comment ?? body.reason ?? null }
      }
      firm.waiting = queue.people.filter((p) => p.status === 'submitted').length
      return {}
    }
    shell.openExternal = async (url) => {
      sync.opened.push(url)
    }
    let email: string | null = null
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const auth = request.headers.get('authorization')
      if (request.headers.get('origin') !== 'daylens://app') throw new Error('Unexpected origin')
      if (request.method === 'GET' && request.url === 'https://work.example.com/api/desktop/me' && auth === 'Bearer fixture-session-token') {
        return email === person.email && !sync.removed ? Response.json(person) : Response.json({}, { status: 403 })
      }
      if (url.origin === 'https://work.example.com' && url.pathname.startsWith('/api/desktop/firm')) {
        if (sync.removed || auth !== 'Bearer fixture-session-token' || request.headers.get('X-Daylens-Member') !== person.memberId) return Response.json({ error: 'denied' }, { status: 403 })
        const page = url.pathname.slice('/api/desktop/firm/'.length)
        if (request.method === 'GET') sync.read.push(page)
        if (!sync.firm) return new Response('<!doctype html>', { status: 404 })
        if (page === 'folders' && sync.holdFolders) await sync.holdFolders.promise
        if (page === 'approval' && sync.holdReview) await sync.holdReview.promise
        if (page === 'approvals' && sync.holdApprovals) await sync.holdApprovals.promise
        if (sync.firmMs) await new Promise((resolve) => setTimeout(resolve, sync.firmMs))
        if (sync.offline) return Response.json({ error: 'unavailable' }, { status: 503 })
        if (request.method === 'POST') {
          if (sync.refuse) return Response.json({ error: 'refused', message: sync.refuse }, { status: 400 })
          const body = await request.json()
          sync.changes.push({ change: page, body })
          return Response.json({ data: apply(page, body) })
        }
        if (sync.closed.includes(page)) return Response.json({ error: 'refused', message: 'You don’t have access to this page' }, { status: 403 })
        const id = url.searchParams.get('id')
        return Response.json(page ? { data: sync.firm.answers[id ? page + ' ' + id : page] } : sync.firm.firm)
      }
      if (request.url === 'https://work.example.com/api/desktop/chat/v1/messages') {
        if (sync.removed || auth !== 'Bearer fixture-session-token' || request.headers.get('X-Daylens-Member') !== person.memberId) return Response.json({ error: 'denied' }, { status: 403 })
        sync.asked.push(await request.json())
        const reply = sync.chat.shift()
        if (!reply) throw new Error('Unexpected question')
        return typeof reply === 'string' ? new Response(reply, { headers: { 'Content-Type': 'text/event-stream' } }) : Response.json(reply.body, { status: reply.status })
      }
      if (request.url === 'https://work.example.com/api/desktop/sync') {
        if (sync.removed || email !== person.email || auth !== 'Bearer fixture-session-token' || request.headers.get('X-Daylens-Org') !== person.orgId ||
            request.headers.get('X-Daylens-Member') !== person.memberId) return Response.json({}, { status: 403 })
        if (request.method === 'GET') {
          sync.reads++
          return Response.json({
            clients: [{ id: 'cafe', name: 'Corner Café', code: 'CAF', aliases: [], domains: ['cornercafe.example'], emailDomains: [] }],
            projects: [{ id: 'billing', clientId: 'cafe', name: 'Billing', code: 'BIL', keywords: ['invoice for October'] }],
            timeZone: 'America/Phoenix',
            timesheet: sync.timesheet, appRules: person.appRules,
          } satisfies SyncConfig & { timesheet: TimesheetUnsent | null })
        }
        if (request.method === 'POST' && request.headers.get('content-type') === 'application/json') {
          const payload = await request.json() as SyncPayload
          if (sync.offline) {
            sync.failed.push(payload)
            return Response.json({}, { status: 503 })
          }
          sync.accepted.push(payload)
          return Response.json({ ok: true })
        }
      }
      if (request.url === 'https://work.example.com/api/desktop/sign-in') {
        const fields = new URLSearchParams(await request.text())
        if (fields.get('code') !== 'x'.repeat(43) || !fields.get('verifier')) throw new Error('Invalid code')
        return Response.json({ memberId: person.memberId, orgId: person.orgId, ticket: 'fixture-sign-in-ticket' })
      }
      if (request.method !== 'POST' || url.origin !== 'https://clerk.example.com' || url.searchParams.get('_is_native') !== '1') throw new Error('Unexpected request')
      const fields = new URLSearchParams(await request.text())
      if (url.pathname === '/v1/client/sign_ins' && !auth) {
        if (fields.get('strategy') === 'ticket' && fields.get('ticket') === 'fixture-sign-in-ticket') {
          email = person.email
          return Response.json({ response: { status: 'complete', created_session_id: 'sess_1' } }, { headers })
        }
        email = fields.get('identifier')
        return Response.json({ response: start }, { headers })
      }
      if (auth !== headers.Authorization) throw new Error('Expected the native client token')
      if (url.pathname === '/v1/client/sign_ins/sia_1/prepare_first_factor' && fields.get('strategy') === 'email_code') {
        return Response.json({ response: { ...start, first_factor_verification: { strategy: 'email_code', status: 'unverified' } } })
      }
      if (url.pathname === '/v1/client/sign_ins/sia_1/attempt_first_factor' && fields.get('strategy') === 'email_code') {
        if (fields.get('code') !== '424242') return Response.json({ errors: [{ code: 'form_code_incorrect' }] }, { status: 422 })
        return Response.json({ response: { ...start, status: 'complete', created_session_id: 'sess_1', first_factor_verification: { strategy: 'email_code', status: 'verified' } } })
      }
      if (url.pathname === '/v1/client/sessions/sess_1/tokens') return Response.json({ jwt: 'fixture-session-token' })
      if (url.pathname === '/v1/client/sessions/sess_1/remove') return Response.json({})
      throw new Error('Unexpected Clerk request')
    }
    return sync
  }, { person, offline })
}

// Seeds a returning member's own folder, leaving the signed-out app with no session.
export const returning = (prefs: object) => (w: Daylens['world']) => {
  w.env.DAYLENS_TEST_WORK_ACCOUNT = '1'
  const id = createHash('sha256').update(JSON.stringify([member.orgId, member.memberId])).digest('hex')
  const members = path.join(w.shell, 'Enterprise', 'members')
  mkdirSync(members, { recursive: true })
  renameSync(w.data, path.join(members, id))
  writeFileSync(path.join(members, id, 'shell.json'), JSON.stringify({ ...JSON.parse(readFileSync(path.join(w.shell, 'shell.json'), 'utf8')), ...prefs }))
}

/** Leaves a returning member signed in, as Daylens last closed. Without `known`, as Daylens saved it before it kept who the person was. */
export const signedIn = (known = true) => (w: Daylens['world']) => {
  returning({ sawFirm: true })(w)
  const saved = { token: 'fixture-client-token', session: 'sess_1', issuer: 'https://clerk.example.com', me: 'https://work.example.com/api/desktop/me', ...(known && { member: { ...member, email: undefined } }) }
  writeFileSync(path.join(w.shell, 'Enterprise', 'work-session'), Buffer.from(JSON.stringify(saved)).reverse(), { mode: 0o600 })
}

export async function signIn({ window }: Daylens): Promise<void> {
  await window.getByRole('button', { name: 'Use an email code instead' }).click()
  await window.getByRole('textbox', { name: 'Work email' }).fill(member.email)
  await window.getByRole('button', { name: 'Continue', exact: true }).click()
  await window.locator('input[autocomplete="one-time-code"]').fill('424242')
}

/** The Account page in Settings, from the person's menu. */
export async function openAccount({ window }: Daylens) {
  await window.getByRole('navigation').getByRole('button', { name: /, account$/ }).click()
  await window.getByRole('menuitem', { name: 'What Example Firm sees' }).click()
  return window.getByRole('main')
}
