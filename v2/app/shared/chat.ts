// Chat: a front end for the Claude Code or Codex on this computer, with Daylens's record to look things up in. A firm
// picks which of them its people use, or answers through its own server instead.

import type { AgentStatus } from '../../retrieval/agentStatus.ts'
import type { PageView } from './page.ts'

export type Cli = 'claude' | 'codex'
export type Harness = Cli | 'daylens'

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
  // off: No AI is chosen in Settings, so neither is even started.
  state: 'ready' | 'signed_out' | 'not_installed' | 'not_isolated' | 'failed' | 'off'
  models: ChatModel[]
  // In a firm's Daylens, whose account it is signed in to, as far as it says.
  account?: string
  firmOffer?: boolean
}

/** Something an answer cites, as the record holds it, so a click opens the thing itself. */
export interface TimeOn {
  app_id: string | null
  site: string | null
  from: string
  to: string
}

export type ChatSource =
  | { kind: 'page'; title: string; url: string; at_ms: number | null }
  | { kind: 'file' | 'window'; title: string; app_id: string | null; app: string | null; at_ms: number | null }
  | { kind: 'hour'; title: string | null; hour_start_ms: number }
  // All the time on an app or a site between two local dates, both included.
  | ({ kind: 'time'; title: string } & TimeOn)
  | { kind: 'agent'; agent: string; session_id: string; project: string | null; branch: string | null; status: AgentStatus; resets_ms: number | null; at_ms: number | null }

// off: No AI is chosen in Settings. changed: the record was corrected or deleted from while the answer was written.
// not_on, too_long: from the firm's server, whose Chat is off or can't take a conversation this long.
export type ChatState = 'answering' | 'answered' | 'stopped' | 'limit' | 'unreachable' | 'signed_out' | 'not_installed' | 'not_isolated' | 'no_model' | 'busy' | 'off' | 'changed' | 'not_on' | 'too_long' | 'failed'

export interface Exchange {
  previous?: { role: 'user' | 'assistant' | 'instructions'; rating: 'up' | 'down' | null }
  id: number
  chat_id: number
  question: string
  asked_ms: number
  harness: Harness
  model: string
  effort: string | null
  state: ChatState
  // Plain text citing sources as [1], [2]; what was written before a stop or a lost connection is kept.
  answer: string | null
  sources: ChatSource[]
  // What was looked up for it, in order.
  lookups: Lookup[]
  // How long until its words began, or until it stopped.
  worked_ms: number | null
  // When the limit it stopped at resets, if the AI said.
  resets_ms: number | null
  // An hour it looked at has been corrected since.
  outdated: boolean
}

/** One read of the record while an answer is worked out. */
export interface Lookup {
  tool: string
  args: Record<string, unknown>
}

export interface ChatDay {
  // Local date, YYYY-MM-DD.
  day: string
  chats: { id: number; title: string; updated_ms: number }[]
}

/** A commit in a coding agent's folder during one of its sessions. Never stored, and never sent to an AI. */
export interface ChatCommit {
  subject: string
  at_ms: number
  project: string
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
  // Gets the AI started before there is a question, so its answer comes sooner. Nothing is sent.
  | { q: 'chat_warm'; pick: Pick }
  // The commits made in the days a question about what shipped is about, read from the folders each time.
  | { q: 'chat_commits'; exchange_id: number }
  // The page an answer made, drawn from the record each time.
  | { q: 'chat_page'; exchange_id: number }
  // What a total in an answer counts, as it was when asked, drawn as a page.
  | { q: 'chat_time'; exchange_id: number; of: TimeOn }
  | { q: 'chat_rename'; chat_id: number; title: string }
  | { q: 'chat_delete'; chat_id: number }

export interface ChatResults {
  chat_harnesses: ChatHarness[]
  chats: ChatDay[]
  chat: Exchange[]
  chat_ask: Exchange
  chat_retry: Exchange
  chat_stop: null
  chat_warm: null
  chat_commits: ChatCommit[]
  chat_page: PageView | null
  chat_time: PageView | null
  chat_rename: null
  chat_delete: null
}

// chat_text adds to the answer and carries everything cited so far; a lookup that starts after some text means that text was not the answer, so it clears it.
export type ChatEvent =
  // The firm picked another AI for Chat.
  | { e: 'chat_ai' }
  | { e: 'chat_lookup'; exchange_id: number; lookup: Lookup }
  | { e: 'chat_text'; exchange_id: number; text: string; sources: ChatSource[] }
  | { e: 'chat_done'; exchange: Exchange }
