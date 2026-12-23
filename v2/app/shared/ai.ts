// Ask, and the person's own Anthropic key. The key goes from the interface to the shell only to be saved; no read or
// action ever returns it.
import type { AskResult, Statement } from '../../retrieval/ask.ts'
import type { Earlier } from './conversation.ts'

export type { AskResult, Citation, Piece, Statement, Thing, Visual } from '../../retrieval/ask.ts'

export type AskQuery = { q: 'ask'; ask_id: number; question: string; asked_at: number; earlier: Earlier[] }

export interface AskResults {
  ask: AskResult
}

// Ask Daylens signals when it starts reading the record, then sends each statement once it passes the checks.
export type AskEvent = { e: 'ask'; ask_id: number; statement: Statement } | { e: 'ask_reading'; ask_id: number }
  | { e: 'ai_unavailable'; provider: string; reason: ProviderProblem; revision: number }
  // A question is waiting for the saved key, which hasn't been read yet.
  | { e: 'ai_key_needed' }
  // A send to the AI went out or ended, so Sent to AI refreshes.
  | { e: 'ai_send' }

export type Subscription = 'claude' | 'codex'
export type AiProvider = Subscription | 'api' | 'none'
export type ProviderStatus = { installed: boolean; signedIn: boolean; plan: string | null }
export type ProviderProblem = 'signed_out' | 'not_installed' | 'not_isolated'
// keyError: why a saved key couldn't be read. signingIn: the sign-ins still running, so Settings can show one again.
export type AiProviders = Record<Subscription, ProviderStatus> & {
  // Null until the person chooses, so No AI never looks chosen while Chat can still send, and can always be chosen.
  selected: AiProvider | null
  active: AiProvider
  saved: boolean
  keyError: string | null
  problem: ProviderProblem | null
  signingIn: Subscription[]
}

export type AiAction =
  | { a: 'ai_status' } | { a: 'ai_key_save'; key: string } | { a: 'ai_key_test' } | { a: 'ai_key_clear' }
  | { a: 'ai_providers' }
  | { a: 'ai_login'; provider: Subscription }
  | { a: 'ai_login_cancel'; provider: Subscription }
  | { a: 'ai_select'; provider: AiProvider }

export interface AiStatus {
  saved: boolean
}

const OFFLINE = 'You’re offline. Connect to the internet and try again.'
const UNREACHABLE = 'Couldn’t reach Anthropic. Check your connection and try again.'
// The engine's reasons when the SDK couldn't get a request through.
const NO_INTERNET = /no internet connection/
const NO_ANTHROPIC = /could not connect to Anthropic|timed? ?out/i

/** What Ask says when it couldn't answer, from the reason the call failed. */
export function askFailure(message: string): string {
  if (/Codex signed out/.test(message)) return 'Sign in to Codex with ChatGPT to use your subscription.'
  if (/Codex configuration not isolated/.test(message)) return 'Daylens couldn’t isolate your Codex settings. Choose another provider.'
  if (/Codex usage limit/.test(message)) return 'You’ve reached your ChatGPT usage limit. Try again later.'
  if (/Codex could not answer/.test(message)) return 'Codex couldn’t answer. Check that it works in your terminal.'
  if (/Claude Code: not installed/.test(message)) return 'Install Claude Code to use your subscription.'
  if (/Claude Code signed out/.test(message)) return 'Sign in to Claude Code to use your subscription.'
  const limit = /Claude Code usage limit(?: resets (\d{1,2}(?::\d\d)?\s*(?:am|pm)?))?/i.exec(message)
  if (limit) return `You’ve reached your Claude Code usage limit.${limit[1] ? ` It resets at ${limit[1]}.` : ' Try again later.'}`
  if (/Claude Code timed out/.test(message)) return 'Claude Code took too long to answer. Try again.'
  if (/Claude Code could not answer|could not start Claude Code|no answer from Claude Code/.test(message)) return 'Claude Code couldn’t answer. Check that it works in your terminal.'
  if (/key was refused/.test(message)) return 'Anthropic didn’t accept your key. Check it in Settings.'
  if (/429|rate limit|credit balance|quota/i.test(message)) return 'Your Anthropic account is out of credit or over its limit, so Ask Daylens couldn’t answer.'
  if (NO_INTERNET.test(message)) return OFFLINE
  if (NO_ANTHROPIC.test(message)) return UNREACHABLE
  if (/record changed/i.test(message)) return 'Your record changed. Ask again.'
  if (/being deleted|deletion began/.test(message)) return 'Part of your record is being deleted. Ask again in a moment.'
  return 'Ask Daylens couldn’t answer that. Try again.'
}

/** What the key form says when Anthropic didn't accept a key, from checkKey's reason; null when it did. */
export function keyCheckFailure(err: string | null): string | null {
  if (err === null) return null
  if (err === 'the API key was refused') return 'Anthropic didn’t accept this key. Check it and try again.'
  if (NO_INTERNET.test(err)) return OFFLINE
  if (NO_ANTHROPIC.test(err)) return UNREACHABLE
  return 'Anthropic couldn’t check the key right now. Try again in a moment.'
}
