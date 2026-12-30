import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { cliEnv } from '../../retrieval/cli.ts'
import type { ActionResult } from '../shared/types.ts'
import { login, subscription } from './subscriptions.ts'

type PolicyCheck = () => Promise<ActionResult>

interface ClaudeSetup {
  check(): Promise<{ installed: boolean; signedIn: boolean; slow?: boolean }>
  install(command: string, args: string[], signal?: AbortSignal): Promise<void>
  login(signal?: AbortSignal): Promise<ActionResult>
}

const setup: ClaudeSetup = {
  async check() {
    const { status, slow } = await subscription('claude', false, cliEnv(), 10_000)
    return { ...status, slow }
  },
  async install(command, args, signal) {
    await promisify(execFile)(command, args, { windowsHide: true, timeout: 180_000, env: cliEnv(), signal })
  },
  login: (signal) => login('claude', cliEnv(), 300_000, signal),
}

export async function connectClaude(ops: ClaudeSetup, local: string | undefined, signal?: AbortSignal, recheck?: PolicyCheck): Promise<ActionResult> {
  try {
    signal?.throwIfAborted()
    let status = await ops.check()
    signal?.throwIfAborted()
    if (!status.installed) {
      if (!local || !path.win32.isAbsolute(local)) return { ok: false, error: 'Install Claude Code, then try again.' }
      const winget = path.win32.join(local, 'Microsoft', 'WindowsApps', 'winget.exe')
      await ops.install(winget, ['install', '--id', 'Anthropic.ClaudeCode', '--exact', '--source', 'winget',
        '--scope', 'user', '--silent', '--disable-interactivity', '--accept-source-agreements', '--accept-package-agreements'], signal)
      signal?.throwIfAborted()
      // The install can take several minutes. Ask the firm again before opening the login page.
      const allowed = await recheck?.()
      signal?.throwIfAborted()
      if (allowed && !allowed.ok) return allowed
      status = await ops.check()
      signal?.throwIfAborted()
      if (!status.installed) return { ok: false, error: 'Daylens couldn’t find Claude Code. Restart Daylens and try again.' }
    }
    if (status.slow) return { ok: false, error: 'Claude Code is taking a while to open. Try again in a moment.' }
    if (status.signedIn) return { ok: true }
    const result = await ops.login(signal)
    signal?.throwIfAborted()
    return result
  } catch {
    if (signal?.aborted) return { ok: false, error: 'cancelled' }
    return { ok: false, error: 'Couldn’t set up Claude Code. Check your connection and Windows App Installer, then try again.' }
  }
}

export function connectWorkClaude(signal: AbortSignal, recheck: PolicyCheck) {
  return connectClaude(setup, process.platform === 'win32' ? process.env.LOCALAPPDATA : undefined, signal, recheck)
}
