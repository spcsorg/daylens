// Chat, in the reader: finds the person's Claude Code and Codex, asks what each offers and keeps the conversations. A
// firm's Daylens uses neither: its server answers.
import { AssistantStore } from '../../retrieval/assistantStore.ts'
import { CHAT_PROMPT, CHAT_TOOLS, Chats, type Outcome, type Turn } from '../../retrieval/chat.ts'
import { ClaudeRun, claudeModels } from '../../retrieval/chatClaude.ts'
import { SHIPPED, spanOf } from '../../retrieval/chatOpening.ts'
import { sessionCommits } from '../../retrieval/commits.ts'
import { CodexChat, codexModels } from '../../retrieval/chatCodex.ts'
import { askDaylens, type Post } from '../../retrieval/chatDaylens.ts'
import { findCli } from '../../retrieval/cli.ts'
import type { Reader } from '../../retrieval/reader.ts'
import { subscription } from '../main/subscriptions.ts'
import type { ChatCommit, ChatHarness, ChatQuery, ChatResults, Cli, Pick } from '../shared/chat.ts'
import type { Query, ReaderEvent } from '../shared/types.ts'
import { Reader as ScreenReader } from './queries.ts'
import { Projects } from './work.ts'

// How long an AI is kept ready for the next question, then closed.
const WARM_MS = 5 * 60_000

export const isChat = (q: Query): q is ChatQuery => q.q.startsWith('chat')

export class ChatHost {
  private readonly store: AssistantStore
  private readonly chats: Chats
  private readonly off: () => boolean
  private readonly firm: Post | null
  private codex: Promise<CodexChat> | null = null
  private server: CodexChat | null = null
  private listing: AbortController | null = null
  private claudeSpare: ClaudeRun | null = null
  private readonly reader: Reader
  private asking = 0
  private closed = false
  private cooling: NodeJS.Timeout | undefined

  constructor(reader: Reader, file: string, off: () => boolean, emit: (e: ReaderEvent) => void, firm: Post | null = null) {
    this.store = AssistantStore.open(file)
    this.off = off
    this.firm = firm
    this.reader = reader
    this.chats = new Chats({ reader, store: this.store, off, emit, onSend: () => emit({ e: 'ai_send' }), run: firm ? { daylens: (t) => askDaylens(firm, t) } : { claude: (t) => this.claude(t), codex: (t) => this.askCodex(t) } })
  }

  close(): void {
    this.closed = true
    clearTimeout(this.cooling)
    this.chats.close()
    this.cool()
    this.store.close()
  }

  /** No AI was just chosen: what is being answered stops, and nothing is kept ready. */
  turnedOff(): void {
    this.chats.close()
    this.claudeSpare?.stop()
    this.claudeSpare = null
    this.closeCodex()
  }

  async handle(q: ChatQuery): Promise<ChatResults[ChatQuery['q']]> {
    switch (q.q) {
      case 'chat_harnesses':
        if (this.firm) return [{ id: 'daylens', state: 'ready', models: [{ id: 'daylens', name: 'Daylens', efforts: [], is_default: true }] }]
        return Promise.all((['claude', 'codex'] as const).map((id) => (this.off() ? { id, state: 'off' as const, models: [] } : harness(id))))
      case 'chats':
        return this.chats.list()
      case 'chat':
        return this.chats.read(q.chat_id)
      case 'chat_ask':
        return this.chats.ask(q.chat_id, q.question, q.pick)
      case 'chat_retry':
        return this.chats.retry(q.exchange_id, q.pick)
      case 'chat_stop':
        this.chats.stop(q.exchange_id)
        return null
      case 'chat_warm':
        await this.warm(q.pick)
        return null
      case 'chat_commits':
        return this.commits(q.exchange_id)
      case 'chat_page':
        return this.chats.page(q.exchange_id)
      case 'chat_time':
        return this.chats.time(q.exchange_id, q.of)
      case 'chat_rename':
        this.chats.rename(q.chat_id, q.title)
        return null
      case 'chat_delete':
        this.chats.delete(q.chat_id)
        return null
    }
  }

  /** Every AI kept ready goes, once nothing has been asked for a while. */
  private cool(): void {
    this.claudeSpare?.stop()
    this.claudeSpare = null
    if (this.asking === 0 || this.closed) this.closeCodex()
  }

  private closeCodex(): void {
    this.listing?.abort()
    this.server?.close()
    this.server = this.codex = null
  }

  private rest(): void {
    clearTimeout(this.cooling)
    if (this.asking === 0 && !this.closed) this.cooling = setTimeout(() => this.cool(), WARM_MS)
  }

  private async warm(pick: Pick): Promise<void> {
    this.chats.checkPick(pick)
    if (this.off()) return this.cool()
    const { harness: id, model, effort } = pick
    if (id === 'daylens') return
    const setup = { system: CHAT_PROMPT, model, effort, tools: CHAT_TOOLS }
    const command = await findCli(id)
    if (!command || this.closed) return
    this.rest()
    // Only the one picked waits; the other goes unless it is answering.
    if (id === 'claude') {
      if (this.asking === 0) this.closeCodex()
      if (this.claudeSpare?.fits(setup)) return
      this.claudeSpare?.stop()
      this.claudeSpare = new ClaudeRun(command, setup)
    } else {
      this.claudeSpare?.stop()
      this.claudeSpare = null
      const server = await this.codexFor(command)
      await server.warm(setup)
      if (this.closed) server.close()
    }
  }

  private codexFor(command: string): Promise<CodexChat> {
    if (this.codex) return this.codex
    this.listing = new AbortController()
    const starting: Promise<CodexChat> = codexModels(command, undefined, this.listing.signal).then((models) => {
      // Let go of while its models were being read: nobody would close it later.
      if (this.codex !== starting) throw new Error('Codex is no longer wanted')
      return (this.server = new CodexChat(command, models))
    })
    this.codex = starting
    starting.catch(() => { if (this.codex === starting) this.codex = null })
    return starting
  }

  private async during(run: () => Promise<Outcome>): Promise<Outcome> {
    clearTimeout(this.cooling)
    this.asking++
    try {
      return await run()
    } finally {
      this.asking--
      this.rest()
    }
  }

  private claude(turn: Turn): Promise<Outcome> {
    return this.during(async () => {
      const spare = this.claudeSpare?.fits(turn) ? this.claudeSpare : null
      if (spare) {
        this.claudeSpare = null
        return spare.ask(turn)
      }
      const command = await findCli('claude')
      return command ? new ClaudeRun(command, turn).ask(turn) : { state: 'not_installed' }
    })
  }

  private askCodex(turn: Turn): Promise<Outcome> {
    return this.during(async () => {
      const command = await findCli('codex')
      if (!command) return { state: 'not_installed' }
      try {
        return await (await this.codexFor(command)).ask(turn)
      } catch (err) {
        return { state: isolation(err) }
      }
    })
  }

  /** Read from the folders each time, and only for the person's eyes. */
  private async commits(id: number): Promise<ChatCommit[]> {
    const x = this.chats.one(id)
    if (!x || !SHIPPED.test(x.question)) return []
    const day = 86_400_000
    const [from, to] = spanOf(x.question, x.asked_ms) ?? [x.asked_ms - 7 * day, x.asked_ms]
    const work = this.reader.agentWork(Math.max(from, this.chats.cutoff() ?? 0), Math.min(to + day, x.asked_ms)) ?? []
    const projects = new Projects(new ScreenReader(this.reader.db))
    const byFolder = Map.groupBy(work.filter((s) => s.project_dir !== null), (s) => s.project_dir!)
    const all = await Promise.all([...byFolder].map(async ([dir, sessions]) => {
      const r = await sessionCommits(dir, sessions.flatMap((s) => s.turns))
      return 'commits' in r ? r.commits.map((c) => ({ subject: c.subject, at_ms: c.at_ms, project: projects.title(dir) ?? '' })) : []
    }))
    return all.flat().sort((a, b) => b.at_ms - a.at_ms)
  }
}

const isolation = (err: unknown) => (err instanceof Error && err.message === 'Codex configuration not isolated' ? 'not_isolated' : 'failed')

async function harness(id: Cli): Promise<ChatHarness> {
  const { status } = await subscription(id)
  if (!status.installed) return { id, state: 'not_installed', models: [] }
  if (!status.signedIn) return { id, state: 'signed_out', models: [] }
  try {
    const command = (await findCli(id))!
    return { id, state: 'ready', models: await (id === 'claude' ? claudeModels(command) : codexModels(command)) }
  } catch (err) {
    return { id, state: isolation(err), models: [] }
  }
}
