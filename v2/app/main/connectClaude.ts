import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { cliEnv } from '../../retrieval/cli.ts'
import type { ActionResult } from '../shared/types.ts'
import { signIn, subscription } from './subscriptions.ts'

interface ClaudeSetup {
  check(): Promise<{ installed: boolean; signedIn: boolean; slow?: boolean }>
  install(command: string, args: string[]): Promise<void>
  login(): Promise<ActionResult>
}

const setup: ClaudeSetup = {
  async check() {
    const { status, slow } = await subscription('claude', false, cliEnv(), 10_000)
    return { ...status, slow }
  },
  async install(command, args) {
    await promisify(execFile)(command, args, { windowsHide: true, timeout: 180_000, env: cliEnv() })
  },
  login: () => signIn('claude'),
}

export async function connectClaude(ops: ClaudeSetup, local: string | undefined): Promise<ActionResult> {
  try {
    let status = await ops.check()
    if (!status.installed) {
      if (!local || !path.win32.isAbsolute(local)) return { ok: false, error: 'Install Claude Code, then try again.' }
      const winget = path.win32.join(local, 'Microsoft', 'WindowsApps', 'winget.exe')
      await ops.install(winget, ['install', '--id', 'Anthropic.ClaudeCode', '--exact', '--source', 'winget',
        '--scope', 'user', '--silent', '--disable-interactivity', '--accept-source-agreements', '--accept-package-agreements'])
      status = await ops.check()
      if (!status.installed) return { ok: false, error: 'Daylens couldn’t find Claude Code. Restart Daylens and try again.' }
    }
    if (status.slow) return { ok: false, error: 'Claude Code is taking a while to open. Try again in a moment.' }
    if (status.signedIn) return { ok: true }
    const result = await ops.login()
    return result.ok || !result.error.includes('terminal') ? result : { ok: false, error: 'Claude Code couldn’t finish signing in. Check your browser and try again.' }
  } catch {
    return { ok: false, error: 'Couldn’t set up Claude Code. Check your connection and Windows App Installer, then try again.' }
  }
}

let connecting: Promise<ActionResult> | undefined

export function connectWorkClaude() {
  return connecting ??= connectClaude(setup, process.platform === 'win32' ? process.env.LOCALAPPDATA : undefined)
    .finally(() => { connecting = undefined })
}
