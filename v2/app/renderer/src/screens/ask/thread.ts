// Ask's thread, as data: what a question carries of the conversation before it, and what a correction leaves of it.
import type { AskResult, Statement } from '../../../../shared/ai.ts'
import type { Earlier } from '../../../../shared/conversation.ts'
import type { WorkEdit } from '../../../../shared/workEdit.ts'

export interface Turn {
  id: number
  question: string
  asked_at: number
  reading: boolean
  streamed: Statement[]
  result: AskResult | null
  error: string | null
  stale: boolean
  // Since a correction: the exchange as it was answered, carried on without its answer.
  outdated: Earlier | null
  edit?: { preview?: WorkEdit; busy?: boolean; message?: string; editId?: number }
}

/** The exchange a turn adds to the conversation: one the person saw answered, or saw search results for. */
function exchange(t: Turn): Earlier | null {
  if (t.outdated) return t.outdated
  const r = t.result
  if (t.stale || !r || (r.kind !== 'answer' && r.kind !== 'search_only' && r.kind !== 'failed')) return null
  const answer = r.kind === 'answer' ? r.statements.map((s) => s.text).join(' ') : null
  return { question: t.question, answer, asked_at: t.asked_at, stamp: r.stamp }
}

/** Every exchange a new question is asked after, oldest first. */
export function earlierOf(turns: readonly Turn[]): Earlier[] {
  return turns.flatMap((t) => exchange(t) ?? [])
}

/** A retry keeps its original place and time. A delayed key save must not bring back a cleared turn. */
export function beginTurn(turns: readonly Turn[], id: number, ask: string | Turn) {
  const index = typeof ask === 'string' ? turns.length : turns.indexOf(ask)
  if (index < 0) return null
  const { question, asked_at } = typeof ask === 'string' ? { question: ask, asked_at: Date.now() } : ask
  const next = turns.slice()
  next[index] = { id, question, asked_at, reading: false, streamed: [], result: null, error: null, stale: false, outdated: null }
  return { next, question, asked_at, earlier: earlierOf(turns.slice(0, index)) }
}

/** After a correction every answer may be wrong, so none is shown or carried; the questions stay. */
export function corrected(turns: readonly Turn[]): Turn[] {
  return turns.map((t) => {
    if (t.edit) return t
    const e = exchange(t)
    return { ...t, outdated: e && { ...e, answer: null }, result: null, streamed: [], error: null, stale: true }
  })
}
