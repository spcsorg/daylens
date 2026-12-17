import { spawn } from 'node:child_process'
import os from 'node:os'
import { cliEnv, findCli, invocation, launchCli } from '../../retrieval/cli.ts'
import { CodexServer } from '../../retrieval/codex.ts'
import type { AiProvider, ProviderStatus, Subscription } from '../shared/ai.ts'

export function selectProvider(choice: AiProvider | undefined, signedIn: boolean, saved: boolean): AiProvider {
  if (choice === 'none') return 'none'
  if ((choice === 'claude' || choice === 'codex') && signedIn) return choice
  return saved ? 'api' : 'none'
}

export function claudeStatus(status: Record<string, unknown>) {
  const signedIn = status.loggedIn === true && status.authMethod === 'claude.ai'
  return { signedIn, plan: signedIn && typeof status.subscriptionType === 'string' ? status.subscriptionType : null }
}

async function account(command: string) {
  const child = launchCli(command, ['auth', 'status', '--json'], { cwd: os.tmpdir(), env: cliEnv(), windowsHide: true })
  child.stdin.end()
  child.stderr.resume()
  let stdout = ''
  child.stdout.setEncoding('utf8').on('data', (part) => { stdout += part })
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000)
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', () => resolve())
    })
    return claudeStatus(JSON.parse(stdout))
  } finally {
    clearTimeout(timer)
  }
}

let server: CodexServer | undefined

export function stopServer(): void {
  server?.close()
  server = undefined
}

export async function subscription(provider: Subscription): Promise<{ status: ProviderStatus; claude?: string; codex?: CodexServer }> {
  const command = await findCli(provider)
  const status = { installed: !!command, signedIn: false, plan: null }
  if (!command) return { status }
  try {
    if (provider === 'claude') return { status: { installed: true, ...await account(command) }, claude: command }
    const codex = server ??= new CodexServer(command)
    return { status: { installed: true, ...await codex.account() }, codex }
  } catch {
    return { status }
  }
}

export async function login(provider: Subscription): Promise<boolean> {
  const file = await findCli(provider)
  if (!file) return false
  const cmd = invocation(file, provider === 'claude' ? ['auth', 'login', '--claudeai'] : ['login'])
  const authenticated = await new Promise<boolean>((resolve) => {
    const child = spawn(cmd.command, cmd.args, {
      cwd: os.tmpdir(), env: cliEnv(), windowsHide: true, windowsVerbatimArguments: cmd.windowsVerbatimArguments,
      stdio: 'ignore', timeout: 300_000,
    })
    child.once('error', () => resolve(false))
    child.once('close', (code) => resolve(code === 0))
  })
  if (authenticated && provider === 'codex') stopServer()
  return authenticated && (await subscription(provider)).status.signedIn
}
