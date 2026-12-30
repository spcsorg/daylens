import os from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { cliEnv, findCli, launchCli, START_MS } from '../../retrieval/cli.ts'
import { stopCli } from '../../retrieval/cliProcess.ts'
import { CodexServer, TOO_SLOW } from '../../retrieval/codex.ts'
import type { AiProvider, ProviderStatus, Subscription } from '../shared/ai.ts'
import type { ActionResult } from '../shared/types.ts'

export function selectProvider(choice: AiProvider | undefined, signedIn: boolean, saved: boolean): AiProvider {
  if (choice === 'none') return 'none'
  if (choice === 'claude' || choice === 'codex') return signedIn ? choice : 'none'
  return saved ? 'api' : 'none'
}

/** The choice as Settings shows it: a key saved before there was a choice counts as one, and nothing else does. */
export const chosenProvider = (choice: AiProvider | undefined, saved: boolean): AiProvider | null => choice ?? (saved ? 'api' : null)

export function claudeStatus(status: Record<string, unknown>) {
  const signedIn = status.loggedIn === true && status.authMethod === 'claude.ai'
  return { signedIn, plan: signedIn && typeof status.subscriptionType === 'string' ? status.subscriptionType : null }
}

async function run(command: string, args: string[], env: NodeJS.ProcessEnv, timeout: number, read: (part: string) => void, signal?: AbortSignal) {
  // Cancelled while the command was being found: never start it, so no browser opens.
  if (signal?.aborted) return 'cancelled'
  const child = launchCli(command, args, { cwd: os.tmpdir(), env, windowsHide: true })
  child.stdin.end()
  child.stdout.setEncoding('utf8').on('data', read)
  if (args.includes('--json')) child.stderr.resume()
  else child.stderr.setEncoding('utf8').on('data', read)
  const { promise, resolve, reject } = Promise.withResolvers<'ok' | 'timeout' | 'failed' | 'cancelled'>()
  const timer = setTimeout(() => {
    resolve('timeout')
    stopCli(child)
  }, timeout)
  const cancel = () => {
    resolve('cancelled')
    stopCli(child)
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    child.once('error', reject)
    child.once('close', (code) => resolve(code === 0 ? 'ok' : 'failed'))
    return await promise
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

let server: CodexServer | undefined
let generation = 0

export function stopServer(): void {
  generation++
  server?.close()
  server = undefined
}

// What each command last said of its sign-in.
const said = new Map<string, ProviderStatus>()

/** On a busy computer a check can be too slow: what the command last said then stands, and one that never said gets a minute. */
export async function subscription(provider: Subscription, selected = false, env = cliEnv(), timeout?: number): Promise<{ status: ProviderStatus; email?: string; claude?: string; codex?: CodexServer; isolationFailed?: boolean; slow?: boolean; uncertain?: boolean }> {
  const started = generation
  const command = await findCli(provider, env)
  const status = { installed: !!command, signedIn: false, plan: null }
  if (!command) return { status }
  const last = said.get(command)
  const limit = timeout ?? (last ? 10_000 : START_MS)
  const says = (s: Omit<ProviderStatus, 'installed'>) => {
    const now = { installed: true, ...s }
    said.set(command, now)
    return now
  }
  try {
    if (provider === 'claude') {
      let out = ''
      const result = await run(command, ['auth', 'status', '--json'], env, limit, (part) => { out += part })
      if (result === 'timeout') return { status: last ?? status, claude: command, slow: true }
      const told = JSON.parse(out)
      if (typeof told?.loggedIn !== 'boolean' || (result !== 'ok' && told.loggedIn)) return { status, uncertain: true }
      return { status: says(claudeStatus(told)), claude: command, ...(typeof told.email === 'string' && { email: told.email }) }
    }
    if (!selected) {
      let chatgpt = false
      const result = await run(command, ['login', 'status'], env, limit, (part) => { chatgpt ||= /logged in using ChatGPT/i.test(part) })
      return { status: result === 'timeout' ? last ?? status : says({ signedIn: result === 'ok' && chatgpt, plan: null }) }
    }
    if (started !== generation) return { status }
    const codex = server ??= new CodexServer(command)
    const late = wait(limit, null, { ref: false }).then(() => { throw new Error(TOO_SLOW) })
    return { status: says(await Promise.race([codex.account(), late])), codex }
  } catch (e) {
    if (e instanceof Error && e.message === TOO_SLOW && started === generation && server) return { status: last ?? status, codex: server, slow: true }
    return { status, uncertain: true, isolationFailed: e instanceof Error && e.message === 'Codex configuration not isolated' }
  }
}

export async function login(provider: Subscription, env = cliEnv(), timeout = 300_000, signal?: AbortSignal): Promise<ActionResult> {
  const file = await findCli(provider, env)
  const name = provider === 'claude' ? 'Claude Code' : 'Codex'
  if (!file) return { ok: false, error: `Install ${name} before signing in.` }
  const args = provider === 'claude' ? ['auth', 'login', '--claudeai'] : ['login']
  let error = provider === 'claude' ? 'Claude Code couldn’t finish signing in. Check your browser and try again.' : `${name} couldn’t finish signing in. Try again in your terminal.`
  const result = await run(file, args, env, timeout, (part) => {
    if (/cancelled|canceled|access denied/i.test(part)) error = `${name} sign-in was cancelled.`
    if (/could not open|failed to open|unable to open/i.test(part)) error = provider === 'claude' ? 'Claude Code couldn’t open your browser. Check your default browser and try again.' : `${name} couldn’t open your browser. Sign in from your terminal.`
    if (/network error|connection failed|\boffline\b/i.test(part)) error = `Check your connection and sign in to ${name} again.`
  }, signal)
  if (result === 'cancelled') return { ok: false, error: `${name} sign-in was cancelled.` }
  if (result === 'timeout') return { ok: false, error: `${name} sign-in timed out. Try again.` }
  if (result !== 'ok') return { ok: false, error }
  if (provider === 'codex') stopServer()
  said.delete(file)
  return (await subscription(provider, false, env)).status.signedIn ? { ok: true } : { ok: false, error }
}

// The sign-ins running now, so Settings can show and cancel one after it was closed and opened again.
const signings = new Map<Subscription, AbortController>()

/** Signs in with the command's own login. Signing in again while one runs stops that one and starts over. */
export async function signIn(provider: Subscription, env = cliEnv(), timeout = 300_000): Promise<ActionResult> {
  signings.get(provider)?.abort()
  const signing = new AbortController()
  signings.set(provider, signing)
  try {
    return await login(provider, env, timeout, signing.signal)
  } finally {
    if (signings.get(provider) === signing) signings.delete(provider)
  }
}

export const cancelSignIn = (provider: Subscription): void => signings.get(provider)?.abort()

export const signingIn = (): Subscription[] => [...signings.keys()]
