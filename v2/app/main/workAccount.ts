import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { keyStore } from '../../retrieval/apiKey.ts'
import { productEvents } from '../shared/productEvents.ts'
import { dashboardSettings } from './localDashboard.ts'
import { paths } from './paths.ts'
import { inventedStudyWorld } from './study.ts'
import { TEST_BUILD, testOffsetMs } from './testEnv.ts'
import { createWorkEmail, WorkEmailError } from './workEmail.ts'

const config = path.join(path.dirname(paths.renderer), 'enterprise.json')

// Keep the edition marker separate so a missing or corrupt config never enables the personal record.
const html = readFileSync(paths.renderer, 'utf8')
export const enterpriseEdition = existsSync(config) || html.includes('name="daylens-enterprise"')
export const volunteerEdition = html.includes('name="daylens-volunteer"')

function startupMode() {
  const bench = process.env.DAYLENS_BENCH === '1'
  if (!enterpriseEdition && !volunteerEdition) return bench ? 'bench' : 'personal'

  const env = process.env
  const isolated = env.DAYLENS_V2_HISTORY_HOME === os.homedir() && env.DAYLENS_V2_BROWSER_SOCKET
  const data = env.DAYLENS_V2_DATA_DIR
  const folder = data && (existsSync(data) ? realpathSync(data) : path.resolve(data))
  const standIn = folder && env.DAYLENS_HELPER && path.basename(path.dirname(folder)).toLowerCase() !== 'members'
  if (volunteerEdition) {
    if (enterpriseEdition || (app.isPackaged && !TEST_BUILD) || env.DAYLENS_SWITCH_DIR || !testOffsetMs || !isolated || !standIn
      || path.basename(paths.helperArgs[0] ?? '') !== 'demoHelper.ts'
      || !inventedStudyWorld(os.homedir(), data, env.DAYLENS_SHELL_DIR, env.DAYLENS_V2_BROWSER_SOCKET)) throw new Error('The volunteer preview needs an invented world')
    return 'personal'
  }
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

export function openWorkEmail() {
  const vault = keyStore(path.join(app.getPath('userData'), 'work-session'), safeStorage)
  const { publishableKey, server, analytics, sentryDsn } = mode === 'work-test' ? {
    publishableKey: 'pk_test_' + Buffer.from('clerk.example.com$').toString('base64url'),
    server: 'https://work.example.com',
  } : dashboardSettings(readFileSync(config, 'utf8'), readDesktop)
  const request: typeof fetch | undefined = mode === 'work-test' ? (input, init) => globalThis.fetch(input, init) : undefined
  return { ...createWorkEmail({ publishableKey, server, fetch: request, vault }), analytics, sentryDsn, track: productEvents('desktop', analytics) }
}

export const workError = (e: unknown) => e instanceof WorkEmailError ? e.code : 'denied'
