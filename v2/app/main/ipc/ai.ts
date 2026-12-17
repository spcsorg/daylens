// The person's own Anthropic key: saved encrypted by the platform's secure storage, checked with Anthropic before it
// is saved, and handed to the reader (Ask) and capture (hours) whenever it changes. No action returns it.
import { MessageChannelMain, safeStorage } from 'electron'
import path from 'node:path'
import { checkKey } from '../../../engine/backends.ts'
import { keyStore, KeyStoreError, type KeyStore } from '../../../retrieval/apiKey.ts'
import { keyCheckFailure, type AiAction, type AiProvider, type AiProviders, type AiStatus } from '../../shared/ai.ts'
import { serveCodex } from '../../../retrieval/codexPort.ts'
import type { CodexServer } from '../../../retrieval/codex.ts'
import { login, selectProvider, subscription } from '../subscriptions.ts'
import type { ActionResult } from '../../shared/types.ts'
import { dataDir } from '../paths.ts'
import type { ActionHandlers } from './context.ts'

const CHECK_TIMEOUT_MS = 15_000

let store: KeyStore | null = null
// safeStorage can be used only once the app is ready, so the store is made on first use.
const keys = () => (store ??= keyStore(path.join(dataDir(), 'anthropic-key'), safeStorage))

let active: AiProvider = 'none'
let selected: AiProvider | undefined
let route: { key: string | null; claude?: string; codex?: CodexServer } = { key: null }
let notify: (() => void) | undefined
let revision = 0

export function startAi(choice: AiProvider | undefined, fn: () => void): void {
  selected = choice
  notify = fn
  void changed()
}

export function aiConnection() {
  const { key, claude, codex } = route
  if (!codex) return { message: { key, claude }, ports: [] }
  const { port1, port2 } = new MessageChannelMain()
  serveCodex(port1, codex)
  return { message: { key: null }, ports: [port2] }
}

function savedKey(): string | null {
  try {
    return keys().load()
  } catch {
    return null
  }
}

async function changed(verified?: Awaited<ReturnType<typeof subscription>>): Promise<void> {
  const id = ++revision
  const choice = selected
  const sub = choice === 'claude' || choice === 'codex' ? verified ?? await subscription(choice) : null
  if (id !== revision) return
  const key = choice === 'none' || sub?.status.signedIn ? null : savedKey()
  active = selectProvider(choice, !!sub?.status.signedIn, !!key)
  route = active === 'claude' ? { key: null, claude: sub?.claude }
    : active === 'codex' ? { key: null, codex: sub?.codex } : { key }
  notify?.()
}

const check = async (key: string) => keyCheckFailure(await checkKey({ apiKey: key, timeoutMs: CHECK_TIMEOUT_MS }))

const failed = (err: unknown): ActionResult => ({ ok: false, error: err instanceof KeyStoreError ? err.message : 'The key couldn’t be saved.' })

export const ai: ActionHandlers<AiAction> = {
  ai_providers: async () => {
    const [claude, codex] = await Promise.all([subscription('claude'), subscription('codex')])
    const saved = savedKey() !== null
    return { ok: true, result: { claude: claude.status, codex: codex.status, selected: selected ?? (saved ? 'api' : 'none'), active, saved } satisfies AiProviders }
  },
  ai_login: async (_, { provider }) => {
    if (provider !== 'claude' && provider !== 'codex') return { ok: false, error: 'Choose a subscription.' }
    try {
      if (await login(provider)) {
        if (selected === provider) await changed()
        return { ok: true }
      }
    } catch {}
    return { ok: false, error: 'Sign-in didn’t finish. Check the installed app and try again.' }
  },
  ai_select: async (ctx, { provider }) => {
    let verified
    if (provider === 'claude' || provider === 'codex') {
      verified = await subscription(provider)
      if (!verified.status.signedIn) return { ok: false, error: 'Sign in to that subscription first.' }
    } else if (provider === 'api') {
      if (!savedKey()) return { ok: false, error: 'No key is saved.' }
    } else if (provider !== 'none') return { ok: false, error: 'Choose a provider.' }
    try {
      ctx.savePrefs({ aiProvider: provider })
    } catch {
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
