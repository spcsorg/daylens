// The person's own Anthropic key: saved encrypted by the platform's secure storage, checked with Anthropic before it
// is saved, and handed to the reader (Ask) and capture (hours) whenever it changes. No action returns it.
import { MessageChannelMain, safeStorage } from 'electron'
import path from 'node:path'
import { checkKey } from '../../../engine/backends.ts'
import { keyStore, KeyStoreError, type KeyStore } from '../../../retrieval/apiKey.ts'
import { keyCheckFailure, type AiAction, type AiProvider, type AiProviders, type AiStatus, type ProviderProblem, type Subscription } from '../../shared/ai.ts'
import { serveCodex } from '../../../retrieval/codexPort.ts'
import type { CodexServer } from '../../../retrieval/codex.ts'
import { login, selectProvider, stopServer, subscription } from '../subscriptions.ts'
import type { ActionResult } from '../../shared/types.ts'
import { dataDir } from '../paths.ts'
import type { ActionHandlers } from './context.ts'

const CHECK_TIMEOUT_MS = 15_000

let store: KeyStore | null = null
// safeStorage can be used only once the app is ready, so the store is made on first use.
const keys = () => (store ??= keyStore(path.join(dataDir(), 'anthropic-key'), safeStorage))

let active: AiProvider = 'none'
let problem: ProviderProblem | null = null
let selected: AiProvider | undefined
let route: { revision: number; key: string | null; claude?: string; codex?: CodexServer } = { revision: 0, key: null }
let notify: (() => void) | undefined
let revision = 0
// The sign-ins running now, so Settings can cancel one and a second click doesn't start another.
const logins = new Map<Subscription, AbortController>()

export function startAi(choice: AiProvider | undefined, fn: () => void): void {
  selected = choice
  notify = fn
  void changed()
}

export function aiConnection() {
  const { revision, key, claude, codex } = route
  if (!codex) return { message: { revision, key, claude }, ports: [] }
  const { port1, port2 } = new MessageChannelMain()
  serveCodex(port1, codex)
  return { message: { revision, key: null }, ports: [port2] }
}

function savedKey(): string | null {
  try {
    return keys().load()
  } catch {
    return null
  }
}

export function aiUnavailable(provider: string, reason: ProviderProblem, reported: number): void {
  if (reported !== revision || active !== (provider === 'claude-cli' ? 'claude' : provider)) return
  void changed(undefined, reason)
}

async function changed(verified?: Awaited<ReturnType<typeof subscription>>, failure?: ProviderProblem): Promise<void> {
  const id = ++revision
  const choice = selected
  if (choice !== 'codex' || failure) stopServer()
  const sub = choice === 'claude' || choice === 'codex' ? verified ?? await subscription(choice, !failure) : null
  if (id !== revision) return
  const key = choice === 'none' || sub ? null : savedKey()
  problem = !sub ? null : sub.isolationFailed ? 'not_isolated' : !sub.status.installed ? 'not_installed'
    : failure ?? (!sub.status.signedIn ? 'signed_out' : null)
  active = selectProvider(choice, !!sub && !problem, !!key)
  if (active !== 'codex') stopServer()
  route = { revision, key, claude: active === 'claude' ? sub?.claude : undefined, codex: active === 'codex' ? sub?.codex : undefined }
  notify?.()
}

const check = async (key: string) => keyCheckFailure(await checkKey({ apiKey: key, timeoutMs: CHECK_TIMEOUT_MS }))

const failed = (err: unknown): ActionResult => ({ ok: false, error: err instanceof KeyStoreError ? err.message : 'The key couldn’t be saved.' })

export const ai: ActionHandlers<AiAction> = {
  ai_providers: async () => {
    const [claude, codex] = await Promise.all([subscription('claude'), subscription('codex', active === 'codex')])
    const saved = savedKey() !== null
    return { ok: true, result: { claude: claude.status, codex: codex.status, selected: selected ?? (saved ? 'api' : 'none'), active, saved, problem } satisfies AiProviders }
  },
  ai_login: async (_, { provider }) => {
    if (provider !== 'claude' && provider !== 'codex') return { ok: false, error: 'Choose a subscription.' }
    if (logins.has(provider)) return { ok: false, error: 'Sign-in is already open in your browser.' }
    const signing = new AbortController()
    logins.set(provider, signing)
    try {
      const result = await login(provider, undefined, undefined, signing.signal)
      if (result.ok && selected === provider) await changed()
      return result
    } catch {
    } finally {
      logins.delete(provider)
    }
    return { ok: false, error: 'Sign-in didn’t finish. Check the installed app and try again.' }
  },
  ai_login_cancel: async (_, { provider }) => {
    logins.get(provider)?.abort()
    return { ok: true }
  },
  ai_select: async (ctx, { provider }) => {
    let verified
    if (provider === 'claude' || provider === 'codex') {
      verified = await subscription(provider, true)
      if (!verified.status.signedIn) {
        if (provider === 'codex' && active !== 'codex') stopServer()
        if (verified.isolationFailed) return { ok: false, error: 'Daylens couldn’t isolate your Codex settings. Choose another provider.' }
        return { ok: false, error: 'Sign in to that subscription first.' }
      }
    } else if (provider === 'api') {
      if (!savedKey()) return { ok: false, error: 'No key is saved.' }
    } else if (provider !== 'none') return { ok: false, error: 'Choose a provider.' }
    try {
      ctx.savePrefs({ aiProvider: provider })
    } catch {
      if (active !== 'codex') stopServer()
      return { ok: false, error: 'Couldn’t save this choice.' }
    }
    selected = provider
    await changed(verified)
    return { ok: true }
  },
  ai_status: async () => {
    try {
      return { ok: true, result: { saved: keys().load() !== null } satisfies AiStatus }
    } catch (err) {
      return failed(err)
    }
  },
  ai_key_save: async (_ctx, a) => {
    const key = a.key.trim()
    if (!key) return { ok: false, error: 'Paste your Anthropic API key first.' }
    const err = await check(key)
    if (err) return { ok: false, error: err }
    try {
      keys().save(key)
    } catch (e) {
      return failed(e)
    }
    await changed()
    return { ok: true }
  },
  ai_key_test: async () => {
    const key = savedKey()
    if (!key) return { ok: false, error: 'No key is saved.' }
    const err = await check(key)
    return err ? { ok: false, error: err } : { ok: true }
  },
  ai_key_clear: async () => {
    keys().clear()
    await changed()
    return { ok: true }
  },
}
