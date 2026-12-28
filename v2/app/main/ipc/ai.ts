// The person's own Anthropic key: saved encrypted by the platform's secure storage, checked with Anthropic before it
// is saved, and handed to the reader (Ask) and capture (hours) whenever it changes. No action returns it. Starting
// Daylens only looks for the file: macOS may stop to ask the person before it lets the key be read, so it is read once
// something is about to use it, and nothing waits for it.
import { MessageChannelMain, safeStorage } from 'electron'
import path from 'node:path'
import { checkKey } from '../../../engine/backends.ts'
import { keyStore, KeyStoreError, type PatientKeyStore } from '../../../retrieval/apiKey.ts'
import { keyCheckFailure, type AiAction, type AiProvider, type AiProviders, type ProviderProblem } from '../../shared/ai.ts'
import { serveCodex } from '../../../retrieval/codexPort.ts'
import type { CodexServer } from '../../../retrieval/codex.ts'
import { cancelSignIn, chosenProvider, selectProvider, signIn, signingIn, stopServer, subscription } from '../subscriptions.ts'
import type { ActionResult } from '../../shared/types.ts'
import { dataDir } from '../paths.ts'
import { PERSONAL_TEST } from '../testEnv.ts'
import type { ActionHandlers } from './context.ts'

const CHECK_TIMEOUT_MS = 15_000
// When to look again at an AI too slow to say it is signed in, as a computer starting up often is, and how often at most
// at a signed-out Codex, which takes starting its server.
const AGAIN_MS = 5 * 60_000

let store: PatientKeyStore | null = null
// safeStorage can be used only once the app is ready, so the store is made on first use.
const keys = () => (store ??= keyStore(path.join(dataDir(), 'anthropic-key'), safeStorage))

let active: AiProvider = 'none'
let problem: ProviderProblem | null = null
let selected: AiProvider | undefined
let route: { revision: number; key: string | null; unread?: boolean; claude?: string; codex?: CodexServer } = { revision: 0, key: null }
let key: string | null = null
let keyError: string | null = null
// One read a run, so a person who hasn't answered macOS, or said no, isn't asked again and again.
let reading: Promise<void> | null = null
let notify: (() => void) | undefined
let revision = 0
// The last look at the chosen AI's command found it signed out or missing.
let unready = false
let checking = false
let slow = false
let looked = 0
let later: NodeJS.Timeout | undefined

export function startAi(choice: AiProvider | undefined, fn: () => void): void {
  selected = choice
  notify = fn
  void changed()
}

export function aiConnection() {
  const { revision, key, unread, claude, codex } = route
  // Chat runs the AI picked beside its question, whichever is chosen here, unless that is No AI.
  const off = selected === 'none'
  if (!codex) return { message: { revision, key, unread, claude, off }, ports: [] }
  const { port1, port2 } = new MessageChannelMain()
  serveCodex(port1, codex)
  return { message: { revision, key: null, off }, ports: [port2] }
}

function readKey(): Promise<void> {
  if (reading) return reading
  const mine = keys().read().then((k) => ({ k, error: null }), (err: KeyStoreError) => ({ k: null, error: err.message })).then(async ({ k, error }) => {
    // Saved again or removed while macOS was asking.
    if (reading !== mine) return
    key = k
    keyError = error
    await changed()
  })
  return (reading = mine)
}

function setKey(k: string | null): void {
  key = k
  keyError = null
  reading = k === null ? null : Promise.resolve()
}

/** Something is about to use the saved key. */
export function keyNeeded(): void {
  if (route.unread) void readKey()
}

export function aiUnavailable(provider: string, reason: ProviderProblem, reported: number): void {
  if (reported !== revision || active !== (provider === 'claude-cli' ? 'claude' : provider)) return
  void changed(undefined, reason)
}

/** Looks again at a chosen AI that was found signed out or missing: that can be put right outside Daylens. */
export function checkAgain(): void {
  if (!unready || checking) return
  const wait = selected === 'codex' && !slow ? looked + AGAIN_MS - Date.now() : 0
  if (wait > 0) lookIn(wait)
  else void changed()
}

function lookIn(ms: number): void {
  clearTimeout(later)
  later = setTimeout(checkAgain, ms).unref()
}

async function changed(verified?: Awaited<ReturnType<typeof subscription>>, failure?: ProviderProblem): Promise<void> {
  const id = ++revision
  const choice = selected
  if (choice !== 'codex' || failure) stopServer()
  checking = true
  const sub = choice === 'claude' || choice === 'codex' ? verified ?? await subscription(choice, !failure) : null
  if (id !== revision) return
  checking = false
  unready = !!sub && !sub.isolationFailed && !sub.status.signedIn
  slow = !!sub?.slow
  looked = Date.now()
  clearTimeout(later)
  if (slow) lookIn(AGAIN_MS)
  const saved = choice !== 'none' && !sub && !keyError && keys().saved()
  problem = !sub ? null : sub.isolationFailed ? 'not_isolated' : !sub.status.installed ? 'not_installed'
    : failure ?? (!sub.status.signedIn ? 'signed_out' : null)
  active = selectProvider(choice, !!sub && !problem, saved)
  if (active !== 'codex') stopServer()
  route = { revision, key: saved ? key : null, unread: saved && key === null, claude: active === 'claude' ? sub?.claude : undefined, codex: active === 'codex' ? sub?.codex : undefined }
  notify?.()
}

const check = async (key: string) => keyCheckFailure(await checkKey({ apiKey: key, timeoutMs: CHECK_TIMEOUT_MS }))

const failed = (err: unknown): ActionResult => ({ ok: false, error: err instanceof KeyStoreError ? err.message : 'The key couldn’t be saved.' })

export const ai: ActionHandlers<AiAction> = {
  ai_providers: async () => {
    const [claude, codex] = await Promise.all([subscription('claude'), subscription('codex', active === 'codex')])
    if (unready && ((selected === 'claude' && claude.status.signedIn) || (selected === 'codex' && codex.status.signedIn))) await changed()
    // A key that couldn't be read doesn't count as saved here, so Settings offers to enter it again. Its file stays.
    const saved = !keyError && keys().saved()
    const result: AiProviders = { claude: claude.status, codex: codex.status, selected: chosenProvider(selected, saved), active, saved, keyError, problem, signingIn: signingIn() }
    return { ok: true, result }
  },
  ai_login: async (_, { provider }) => {
    if (provider !== 'claude' && provider !== 'codex') return { ok: false, error: 'Choose a subscription.' }
    try {
      const result = await signIn(provider)
      if (result.ok && selected === provider) await changed()
      return result
    } catch {}
    return { ok: false, error: 'Sign-in didn’t finish. Check the installed app and try again.' }
  },
  ai_login_cancel: async (_, { provider }) => {
    cancelSignIn(provider)
    return { ok: true }
  },
  ai_select: async (ctx, { provider }) => {
    if (PERSONAL_TEST && provider !== 'none') return { ok: false, error: 'Daylens TEST has its hours written already.' }
    let verified
    if (provider === 'claude' || provider === 'codex') {
      verified = await subscription(provider, true)
      if (!verified.status.signedIn) {
        if (provider === 'codex' && active !== 'codex') stopServer()
        if (verified.isolationFailed) return { ok: false, error: 'Daylens couldn’t isolate your Codex settings. Choose another provider.' }
        return { ok: false, error: 'Sign in to that subscription first.' }
      }
    } else if (provider === 'api') {
      if (keyError || !keys().saved()) return { ok: false, error: keyError ?? 'No key is saved.' }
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
  ai_key_save: async (_ctx, a) => {
    if (PERSONAL_TEST) return { ok: false, error: 'Daylens TEST keeps no keys.' }
    const key = a.key.trim()
    if (!key) return { ok: false, error: 'Paste your Anthropic API key first.' }
    const err = await check(key)
    if (err) return { ok: false, error: err }
    try {
      keys().save(key)
    } catch (e) {
      return failed(e)
    }
    setKey(key)
    await changed()
    return { ok: true }
  },
  ai_key_test: async () => {
    if (keys().saved()) await readKey()
    if (!key) return { ok: false, error: keyError ?? 'No key is saved.' }
    const err = await check(key)
    return err ? { ok: false, error: err } : { ok: true }
  },
  ai_key_clear: async () => {
    keys().clear()
    setKey(null)
    await changed()
    return { ok: true }
  },
}
