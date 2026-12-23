// Ask, in the reader: the record is read here, the question goes to the AI on the person's key, and each checked
// statement is posted to the asking screen as it streams. What was sent is logged on a connection of its own, since
// the reader's is read-only.
import { createHash } from 'node:crypto'
import type { MessagePortMain } from 'electron'
import { anthropicApi, askModel, ASK_EFFORT, ASK_MODEL } from '../../retrieval/anthropicApi.ts'
import { CODEX_MODEL } from '../../retrieval/codex.ts'
import { codexClient } from '../../retrieval/codexPort.ts'
import { ask, AskError, type AskModel, type AskResult } from '../../retrieval/ask.ts'
import { claudeCli } from '../../retrieval/claudeCli.ts'
import { AssistantStore } from '../../retrieval/assistantStore.ts'
import type { Reader } from '../../retrieval/reader.ts'
import type { productEvents } from '../shared/productEvents.ts'
import type { AskEvent, AskQuery } from '../shared/ai.ts'
import { parseEarlier, type Earlier } from '../shared/conversation.ts'

// hours-gold's measured limits for the invented record.
const LIMITS = { maxHours: 12, maxSources: 40, perGroup: 8 }
const TIMEOUT_MS = 60_000

let model: AskModel | null = null
let revision = 0
// Set while the saved key is there but not read yet: a question asks for it and waits for the next setModel.
let unread = false
const waiting: (() => void)[] = []
let server: MessagePortMain | undefined
let log: AssistantStore | null = null
// The same question after the same conversation, asked again before anything new is recorded or deleted, gets the answer it got before.
const answered = new Map<string, { state: string; result: AskResult }>()

export function setModel(id: number, key: string | null, claude?: string, codex?: MessagePortMain, keyUnread = false): void {
  revision = id
  unread = keyUnread
  server?.close()
  server = codex
  const opts = { timeoutMs: TIMEOUT_MS, effort: ASK_EFFORT } as const
  model = codex ? askModel('Codex', 'codex', CODEX_MODEL, codexClient(codex))
    : claude ? claudeCli({ ...opts, command: claude, model: ASK_MODEL })
    : key ? anthropicApi(ASK_MODEL, { ...opts, apiKey: key }) : null
  answered.clear()
  for (const go of waiting.splice(0)) go()
}

/** Which question an answer is to: the same words after the same conversation, on the same day. */
export function askedAs(question: string, earlier: readonly Earlier[], nowMs: number): string {
  // "Today" means another day after midnight, though nothing new was recorded.
  return createHash('sha256').update(JSON.stringify([new Date(nowMs).toDateString(), question.trim().toLowerCase(), earlier])).digest('hex')
}

/** Opens Ask's log as the reader starts. Only the reader sends Ask's questions, so one still out from an earlier reader got no answer. */
export function openLog(file: string): void {
  const store = AssistantStore.open(file)
  const left = `state = 'sending' AND kind IN ('answer', 'rewrite')`
  try {
    // Checked first, so a start with nothing left out never waits on capture for the write lock.
    if (store.db.prepare(`SELECT 1 FROM ai_sends WHERE ${left}`).get()) store.db.prepare(`UPDATE ai_sends SET state = 'failed' WHERE ${left}`).run()
  } catch (err) {
    store.close()
    throw err
  }
  log = store
}

export async function answer(finder: Reader, port: MessagePortMain, id: number, q: AskQuery, track?: ReturnType<typeof productEvents>, report?: (event: AskEvent) => void): Promise<void> {
  while (unread) {
    const read = new Promise<void>((resolve) => waiting.push(resolve))
    report?.({ e: 'ai_key_needed' })
    await read
  }
  const current = model
  try {
    // The interface is not trusted to send a well-formed question; nothing malformed reaches the cache, the log or the provider.
    if (typeof q.question !== 'string' || !q.question.trim() || !Number.isFinite(q.asked_at)) throw new TypeError('Ask got a question it can’t read.')
    const earlier = parseEarlier(q.earlier)
    void track?.('ask_requested')
    const store = log!
    const usage = store.db.prepare(
      'INSERT INTO usage_ledger (at_wall_ms, kind, provider, model, input_tokens, output_tokens, cost_micro_usd, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const send = store.db.prepare('INSERT INTO ai_sends (at_wall_ms, kind, provider, ref) VALUES (?, ?, ?, ?)')
    const settled = store.db.prepare('UPDATE ai_sends SET state = ? WHERE id = ?')
    const dropped = store.db.prepare('DELETE FROM ai_sends WHERE id = ?')
    // Heartbeats extend an observation in place, so the newest sighting of any of them counts as a change too.
    const state = String(store.db.prepare(`SELECT (SELECT coalesce(max(id), 0) || ':' || coalesce(max(last_seen_wall_ms), 0) FROM observations) || '/' || (SELECT coalesce(max(seq), 0) FROM change_log) || '/' || (SELECT coalesce(max(id), 0) FROM deletions)`).pluck().get())
    const asked = askedAs(q.question, earlier, q.asked_at)
    const before = answered.get(asked)
    if (before?.state === state) return void port.postMessage({ id, ok: true, result: before.result })
    const result = await ask(
      q.question,
      {
        reader: finder,
        now: () => q.asked_at,
        model,
        log: {
          recordRead: (r, mark) => store.recordRead(r, mark),
          recordUsage: (u) => {
            const row = usage.run(Date.now(), u.kind, u.provider, u.model, u.input_tokens, u.output_tokens, u.cost_micro_usd, u.ref ?? null)
            void track?.('ask_usage', u)
            return Number(row.lastInsertRowid)
          },
          // Not on the change log, so a send never stands in for a change to the record; open screens are told directly.
          recordSend: (s) => {
            const sent = Number(send.run(Date.now(), s.kind, s.provider, s.ref).lastInsertRowid)
            report?.({ e: 'ai_send' })
            return sent
          },
          settleSend: (sent, outcome) => {
            if (outcome === 'unsent') dropped.run(sent)
            else settled.run(outcome, sent)
            report?.({ e: 'ai_send' })
          },
        },
        onStatement: (statement) => port.postMessage({ e: 'ask', ask_id: q.ask_id, statement }),
        onReading: () => port.postMessage({ e: 'ask_reading', ask_id: q.ask_id }),
      },
      LIMITS,
      earlier,
    )
    if (model === current && (result.kind === 'answer' || result.kind === 'no_answer')) answered.set(asked, { state, result })
    port.postMessage({ id, ok: true, result })
  } catch (err) {
    if (err instanceof AskError) {
      if (current && current === model && current.provider !== 'anthropic') {
        const reason = /signed out/.test(err.message) ? 'signed_out' : /not installed/.test(err.message) ? 'not_installed'
          : /not isolated/.test(err.message) ? 'not_isolated' : null
        if (reason) report?.({ e: 'ai_unavailable', provider: current.provider, reason, revision })
      }
      try {
        const fallback = err.results ?? (await ask(q.question, { reader: finder, model: null, log: { recordRead: () => 0, recordUsage: () => 0, recordSend: () => 0, settleSend: () => {} }, now: () => q.asked_at }, LIMITS)).results
        return void port.postMessage({ id, ok: true, result: { kind: 'failed', message: err.message, results: fallback, stamp: finder.stamp() } satisfies AskResult })
      } catch {
        // A failed local read must still settle the question.
      }
    }
    port.postMessage({ id, ok: false, error: err instanceof Error ? err.message : 'failed' })
  }
}
