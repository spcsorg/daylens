// Chat through the person's own Codex: its app server, with Daylens's reads as the only tools a thread has.
import type { ChatModel } from '../app/shared/chat.ts'
import { QUOTA } from '../engine/backends.ts'
import type { Outcome, Turn } from './chat.ts'
import { catalog, CodexServer, launchCodex, type Launch, type Notice } from './codex.ts'

const IDLE_MS = 300_000
// The fourth time in a row it can't connect comes about four seconds in; with no network it would wait for one forever.
const TRIES = 4
// The most of one lookup it passes to the model, in tokens: a month of days fits.
const MAX_OUTPUT = 60_000
// The items a turn made only of words and Daylens's reads has.
const EXPECTED = new Set(['userMessage', 'agentMessage', 'reasoning', 'dynamicToolCall'])

async function brief<T>(command: string, launch: Launch, signal: AbortSignal | undefined, ask: (server: CodexServer) => Promise<T>): Promise<T> {
  const server = new CodexServer(command, launch, null)
  signal?.addEventListener('abort', () => server.close(), { once: true })
  try {
    return await ask(server)
  } finally {
    server.close()
  }
}

const listed = async (server: CodexServer): Promise<ChatModel[]> =>
  (await server.listModels()).map((m) => ({ id: m.id, name: m.displayName, efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort), is_default: m.isDefault }))

export const codexModels = (command: string, launch: Launch = launchCodex, signal?: AbortSignal): Promise<ChatModel[]> => brief(command, launch, signal, listed)

/** Its models, and whose account they are used on. */
export const codexOffer = (command: string, launch: Launch = launchCodex) =>
  brief(command, launch, undefined, async (server) => ({ models: await listed(server), ...(await server.signedInAs()) }))

/** Whether a try failed with nothing answering at all: an answer, even a refusal, has a status. */
const unanswered = (info: unknown) => info !== null && typeof info === 'object' && Object.values(info).some((v) => v?.httpStatusCode === null)

type Setup = Pick<Turn, 'system' | 'model' | 'tools'>

export class CodexChat extends CodexServer {
  // A thread opened before there is a question for it. Each question gets its own.
  private spare: { model: string; id: Promise<string> } | null = null

  constructor(command: string, models: readonly ChatModel[], launch: Launch = launchCodex) {
    super(command, launch, catalog(models, MAX_OUTPUT))
  }

  private async open(s: Setup): Promise<string> {
    const tools = s.tools.map(({ name, description, inputSchema }) => ({ type: 'function', name, description, inputSchema }))
    return (await this.thread({ model: s.model, baseInstructions: s.system, dynamicTools: tools })).id
  }

  async warm(s: Setup): Promise<void> {
    if (!(await this.account()).signedIn || this.spare?.model === s.model) return
    const id = this.open(s)
    id.catch(() => {})
    this.spare = { model: s.model, id }
  }

  async ask(turn: Turn): Promise<Outcome> {
    let threadId = ''
    try {
      turn.signal.throwIfAborted()
      if (!(await this.account()).signedIn) return { state: 'signed_out' }
      const spare = this.spare?.model === turn.model ? this.spare.id : null
      if (spare) this.spare = null
      threadId = await (spare?.catch(() => this.open(turn)) ?? this.open(turn))
      turn.signal.throwIfAborted()
      return await this.run(turn, threadId)
    } catch (err) {
      if (turn.signal.aborted) return { state: 'stopped' }
      return { state: err instanceof Error && err.message === 'Codex configuration not isolated' ? 'not_isolated' : 'failed' }
    } finally {
      this.turns.delete(threadId)
      this.tools.delete(threadId)
      if (threadId) void this.rpc('thread/unsubscribe', { threadId }).catch(() => {})
    }
  }

  private async run(turn: Turn, threadId: string): Promise<Outcome> {
    const ended = Promise.withResolvers<Outcome | { state: 'limit_reached' }>()
    const stop = () => ended.resolve({ state: 'stopped' })
    turn.signal.addEventListener('abort', stop, { once: true })
    const idle = setTimeout(() => ended.resolve({ state: 'failed' }), IDLE_MS)
    let turnId: string | undefined
    let text = ''
    let missed = 0
    let usage: { model: string; input: number; output: number } | undefined
    this.tools.set(threadId, (tool, args) => {
      idle.refresh()
      missed = 0
      text = ''
      return turn.lookup(tool, args)
    })
    this.turns.set(threadId, (method: string, p: Notice) => {
      if (method === 'error' && p.willRetry) {
        missed = unanswered(p.error?.codexErrorInfo) ? missed + 1 : 0
        if (missed === TRIES) ended.resolve({ state: 'unreachable' })
        return
      }
      idle.refresh()
      turnId ??= p.turnId
      if (method === 'item/agentMessage/delta' && p.delta) {
        missed = 0
        text += p.delta
        turn.onText(p.delta)
      } else if (method === 'item/started' && p.item && !EXPECTED.has(p.item.type)) ended.resolve({ state: 'not_isolated' })
      else if (method === 'thread/tokenUsage/updated' && p.tokenUsage) usage = { model: turn.model, input: p.tokenUsage.total.inputTokens, output: p.tokenUsage.total.outputTokens }
      else if (method === 'closed') ended.resolve({ state: 'failed' })
      else if (method === 'turn/completed') {
        const { status, error } = p.turn ?? {}
        if (status === 'completed' && text) ended.resolve({ state: 'answered', text, usage })
        else if (error?.codexErrorInfo === 'unauthorized' || /not (?:signed|logged) in|sign in again|token has expired|unauthorized/i.test(error?.message ?? '')) ended.resolve({ state: 'signed_out' })
        else if (error?.codexErrorInfo === 'usageLimitExceeded' || QUOTA.test(error?.message ?? '')) ended.resolve({ state: 'limit_reached' })
        else if (error?.codexErrorInfo === 'modelNotFound') ended.resolve({ state: 'no_model' })
        else if (error?.codexErrorInfo === 'serverOverloaded') ended.resolve({ state: 'busy' })
        else ended.resolve({ state: 'failed' })
      }
    })
    try {
      turn.sending()
      const begun = await this.rpc('turn/start', { threadId, input: [{ type: 'text', text: turn.message, text_elements: [] }], ...(turn.effort ? { effort: turn.effort } : {}) })
      turnId = begun.turn?.id ?? turnId
      const out = await ended.promise
      if (out.state === 'limit_reached') return { state: 'limit', resets_ms: await this.resets() }
      // Still going: a stop, or something it should not have. The server is shared, so if it won't stop it goes.
      if (out.state !== 'answered' && turnId) await this.rpc('turn/interrupt', { threadId, turnId }).catch(() => this.close())
      return out
    } finally {
      clearTimeout(idle)
      turn.signal.removeEventListener('abort', stop)
    }
  }

  /** When the used-up limit that resets last does. */
  private async resets(): Promise<number | null> {
    const { rateLimits } = await this.rpc('account/rateLimits/read', {}).catch(() => ({ rateLimits: undefined }))
    const full = [rateLimits?.primary, rateLimits?.secondary].flatMap((w) => (w && w.usedPercent >= 100 && w.resetsAt ? [w.resetsAt * 1000] : []))
    return full.length ? Math.max(...full) : null
  }
}
