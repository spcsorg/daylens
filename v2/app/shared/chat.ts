// Chat: a front end for the Claude Code or Codex on this computer, with Daylens's record to look things up in.

export type Harness = 'claude' | 'codex'

export interface ChatModel {
  id: string
  name: string
  // The effort levels it takes, lightest first; empty when it takes none.
  efforts: string[]
  is_default: boolean
}

/** An installed AI and what it offers now, as its own command reports it. */
export interface ChatHarness {
  id: Harness
  state: 'ready' | 'signed_out' | 'not_installed' | 'not_isolated' | 'failed'
  models: ChatModel[]
}

/** Something an answer cites, as the record holds it, so a click opens the thing itself. */
export type ChatSource =
  | { kind: 'page'; title: string; url: string; at_ms: number | null }
  | { kind: 'file' | 'window'; title: string; app: string | null; at_ms: number | null }
  | { kind: 'hour'; title: string | null; hour_start_ms: number }
  | { kind: 'agent'; title: string; agent: string; session_id: string; at_ms: number | null }

// off: No AI is chosen in Settings. changed: the record was corrected or deleted from while the answer was written.
export type ChatState = 'answering' | 'answered' | 'stopped' | 'limit' | 'signed_out' | 'not_installed' | 'not_isolated' | 'off' | 'changed' | 'failed'

export interface Exchange {
  id: number
  chat_id: number
  question: string
  asked_ms: number
  harness: Harness
  model: string
  effort: string | null
  state: ChatState
  // Plain text citing sources as [1], [2]; what was written before a stop is kept.
  answer: string | null
  sources: ChatSource[]
  worked_ms: number | null
  // When the limit it stopped at resets, if the AI said.
  resets_ms: number | null
  // An hour it looked at has been corrected since.
  outdated: boolean
}

/** One read of the record while an answer is worked out. */
export interface Lookup {
  id: number
  tool: string
  args: Record<string, unknown>
  done: boolean
}

export interface ChatDay {
  // Local date, YYYY-MM-DD.
  day: string
  chats: { id: number; title: string; updated_ms: number }[]
}

export interface Pick {
  harness: Harness
  model: string
  effort: string | null
}

export type ChatQuery =
  | { q: 'chat_harnesses' }
  | { q: 'chats' }
  | { q: 'chat'; chat_id: number }
  // chat_id null starts a conversation. Both answer at once with the exchange; the answer follows as events.
  | { q: 'chat_ask'; chat_id: number | null; question: string; pick: Pick }
  | { q: 'chat_retry'; exchange_id: number; pick: Pick }
  | { q: 'chat_stop'; exchange_id: number }
  | { q: 'chat_delete'; chat_id: number }

export interface ChatResults {
  chat_harnesses: ChatHarness[]
  chats: ChatDay[]
  chat: Exchange[]
  chat_ask: Exchange
  chat_retry: Exchange
  chat_stop: null
  chat_delete: null
}

// chat_text adds to the answer; a lookup that starts after some text means that text was not the answer, so it clears it.
export type ChatEvent =
  | { e: 'chat_lookup'; exchange_id: number; lookup: Lookup }
  | { e: 'chat_text'; exchange_id: number; text: string }
  | { e: 'chat_done'; exchange: Exchange }
