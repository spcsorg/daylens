// The person's own Anthropic key: saved encrypted by the platform's secure storage, checked with Anthropic before it
// is saved, and handed to the reader (Ask) and capture (hours) whenever it changes. No action returns it.
import { safeStorage } from 'electron'
import path from 'node:path'
import { checkKey } from '../../../engine/backends.ts'
import { HOUR_MODEL } from '../../../engine/hourWriter.ts'
import { keyStore, KeyStoreError, type KeyStore } from '../../../retrieval/apiKey.ts'
import { keyCheckFailure, type AiAction, type AiStatus } from '../../shared/ai.ts'
import type { ActionResult } from '../../shared/types.ts'
import { dataDir } from '../paths.ts'
import type { ActionHandlers, Ctx } from './context.ts'

const CHECK_TIMEOUT_MS = 15_000

let store: KeyStore | null = null
// safeStorage can be used only once the app is ready, so the store is made on first use.
const keys = () => (store ??= keyStore(path.join(dataDir(), 'anthropic-key'), safeStorage))

const listeners = new Set<(key: string | null) => void>()

export function onKeyChange(fn: (key: string | null) => void): void {
  listeners.add(fn)
}

export function savedKey(): string | null {
  try {
    return keys().load()
  } catch {
    return null
  }
}

function changed(): void {
  const key = savedKey()
  for (const fn of listeners) fn(key)
}

const check = async (ctx: Ctx, key: string): Promise<string | null> => {
  const result = await checkKey({ apiKey: key, timeoutMs: CHECK_TIMEOUT_MS }, HOUR_MODEL)
  if (result.usage) {
    try {
      await ctx.recordKeyUsage(result)
    } catch {
      return 'Anthropic checked the key, but Daylens couldn’t save its test cost. No key was changed. Try again.'
    }
  }
  return keyCheckFailure(result.error)
}

const failed = (err: unknown, fallback: string): ActionResult => ({ ok: false, error: err instanceof KeyStoreError ? err.message : fallback })

export const ai: ActionHandlers<AiAction> = {
  ai_status: async () => {
    try {
      return { ok: true, result: { saved: keys().load() !== null } satisfies AiStatus }
    } catch (err) {
      return failed(err, 'The saved key couldn’t be read. Try again.')
    }
  },
  ai_key_save: async (ctx, a) => {
    const key = a.key.trim()
    if (!key) return { ok: false, error: 'Paste your Anthropic API key first.' }
    try {
      const err = await check(ctx, key)
      if (err) return { ok: false, error: err }
      keys().save(key)
    } catch (e) {
      return failed(e, 'The key couldn’t be saved. Try again.')
    }
    changed()
    return { ok: true }
  },
  ai_key_test: async (ctx) => {
    try {
      const key = keys().load()
      if (!key) return { ok: false, error: 'No key is saved.' }
      const err = await check(ctx, key)
      return err ? { ok: false, error: err } : { ok: true }
    } catch (e) {
      return failed(e, 'The key couldn’t be tested. Try again.')
    }
  },
  ai_key_clear: async () => {
    try {
      keys().clear()
    } catch (e) {
      return failed(e, 'The key couldn’t be removed. Try again.')
    }
    changed()
    return { ok: true }
  },
}
