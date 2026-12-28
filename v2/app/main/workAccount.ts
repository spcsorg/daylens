import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { keyStore } from '../../retrieval/apiKey.ts'
import { productEvents } from '../shared/productEvents.ts'
import { dashboardSettings } from './localDashboard.ts'
import { paths } from './paths.ts'
import { TEST_BUILD, testOffsetMs } from './testEnv.ts'
import { createWorkEmail, WorkEmailError } from './workEmail.ts'

const config = path.join(path.dirname(paths.renderer), 'enterprise.json')

// Keep the edition marker separate so a missing or corrupt config never enables the personal record.
export const enterpriseEdition = existsSync(config) || readFileSync(paths.renderer, 'utf8').includes('name="daylens-enterprise"')

function startupMode() {
  const bench = process.env.DAYLENS_BENCH === '1'
  if (!enterpriseEdition) return bench ? 'bench' : 'personal'

  const env = process.env
  const isolated = env.DAYLENS_V2_HISTORY_HOME === os.homedir() && env.DAYLENS_V2_BROWSER_SOCKET
  const data = env.DAYLENS_V2_DATA_DIR
  const folder = data && (existsSync(data) ? realpathSync(data) : path.resolve(data))
  const standIn = folder && env.DAYLENS_HELPER && path.basename(path.dirname(folder)).toLowerCase() !== 'members'
  // Release validation runs the real helper under makeWorld's temporary home, with all test overrides stripped.
  const releaseCheck = app.isPackaged && !TEST_BUILD && isolated && path.basename(path.dirname(os.homedir())).startsWith('daylens-world-')
  if (bench && (standIn || releaseCheck)) return 'bench'
  if (testOffsetMs && isolated && standIn && env.DAYLENS_SHELL_DIR) {
    return !app.isPackaged && env.DAYLENS_TEST_WORK_ACCOUNT === '1' ? 'work-test' : 'isolated'
  }
  return 'work'
}

export const mode = startupMode()

function readDesktop() {
  const dir = process.env.LOCALAPPDATA
  if (process.platform !== 'win32' || !dir || !/^[a-z]:[\\/]/i.test(dir)) throw new Error('Missing local app directory')
  return readFileSync(path.join(dir, 'Daylens Dashboard', 'desktop.json'), 'utf8')
}

// Stands in for the sign-in service in the TEST app: any invented person's email, and one code. Nothing leaves this computer.
const standIn: typeof fetch = async (input, init) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.hostname !== 'test.clerk.accounts.dev') return fetch(input, init)
  const fields = new URLSearchParams(await request.text())
  const start = { id: 'sia_test', status: 'needs_first_factor', supported_first_factors: [{ strategy: 'email_code', email_address_id: 'idn_test' }] }
  if (url.pathname === '/v1/client/sign_ins') {
    const email = Buffer.from((fields.get('identifier') ?? '').trim().toLowerCase()).toString('base64url')
    return Response.json({ response: start }, { headers: { Authorization: 'Bearer ' + email } })
  }
  if (url.pathname.endsWith('/prepare_first_factor')) return Response.json({ response: { ...start, first_factor_verification: { strategy: 'email_code', status: 'unverified' } } })
  if (url.pathname.endsWith('/attempt_first_factor')) {
    if (fields.get('code') !== '424242') return Response.json({ errors: [{ code: 'form_code_incorrect' }] }, { status: 422 })
    return Response.json({ response: { ...start, status: 'complete', created_session_id: 'sess_test', first_factor_verification: { strategy: 'email_code', status: 'verified' } } })
  }
  if (url.pathname.endsWith('/tokens')) return Response.json({ jwt: 'test.' + request.headers.get('authorization')!.slice(7) + '.test' })
  return Response.json({})
}

export function openWorkEmail() {
  const vault = keyStore(path.join(app.getPath('userData'), 'work-session'), safeStorage)
  const { publishableKey, server, analytics, sentryDsn } = mode === 'work-test' ? {
    publishableKey: 'pk_test_' + Buffer.from('clerk.example.com$').toString('base64url'),
    server: 'https://work.example.com',
  } : dashboardSettings(readFileSync(config, 'utf8'), readDesktop)
  const request: typeof fetch | undefined = mode === 'work-test' ? (input, init) => globalThis.fetch(input, init) : standIn
  return { ...createWorkEmail({ publishableKey, server, fetch: request, vault }), analytics, sentryDsn, track: productEvents('desktop', analytics) }
}

export const workError = (e: unknown) => e instanceof WorkEmailError ? e.code : 'denied'
