// Chat, in the reader: finds the person's Claude Code and Codex, asks what each offers and keeps the conversations.
import { AssistantStore } from '../../retrieval/assistantStore.ts'
import { Chats, type Outcome, type Turn } from '../../retrieval/chat.ts'
import { askClaude, claudeModels } from '../../retrieval/chatClaude.ts'
import { CodexChat, codexModels } from '../../retrieval/chatCodex.ts'
import { findCli } from '../../retrieval/cli.ts'
import type { Reader } from '../../retrieval/reader.ts'
import { subscription } from '../main/subscriptions.ts'
import type { ChatHarness, ChatQuery, ChatResults, Harness } from '../shared/chat.ts'
import type { Query, ReaderEvent } from '../shared/types.ts'

// Codex's server is kept warm between questions, then closed.
const WARM_MS = 5 * 60_000

export const isChat = (q: Query): q is ChatQuery => q.q.startsWith('chat')

export class ChatHost {
  private readonly store: AssistantStore
  private readonly chats: Chats
  private readonly off: () => boolean
  private codex: Promise<CodexChat> | null = null
  private server: CodexChat | null = null
  private asking = 0
  private cooling: NodeJS.Timeout | undefined

  constructor(reader: Reader, file: string, off: () => boolean, emit: (e: ReaderEvent) => void) {
    this.store = AssistantStore.open(file)
    this.off = off
    this.chats = new Chats({ reader, store: this.store, off, emit, onSend: () => emit({ e: 'ai_send' }), run: { claude: (t) => this.claude(t), codex: (t) => this.askCodex(t) } })
  }

  close(): void {
    clearTimeout(this.cooling)
    this.chats.close()
    this.closeCodex()
    this.store.close()
  }

  async handle(q: ChatQuery): Promise<ChatResults[ChatQuery['q']]> {
    switch (q.q) {
      case 'chat_harnesses':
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
      case 'chat_delete':
        this.chats.delete(q.chat_id)
        return null
    }
  }

  private closeCodex(): void {
    this.server?.close()
    this.server = this.codex = null
  }

  private async claude(turn: Turn): Promise<Outcome> {
    const command = await findCli('claude')
    return command ? askClaude(command, turn) : { state: 'not_installed' }
  }

  private async askCodex(turn: Turn): Promise<Outcome> {
    clearTimeout(this.cooling)
    this.asking++
    try {
      const command = await findCli('codex')
      if (!command) return { state: 'not_installed' }
      this.codex ??= codexModels(command).then((models) => (this.server = new CodexChat(command, models)))
      return await (await this.codex).ask(turn)
    } catch (err) {
      this.codex = null
      return { state: isolation(err) }
    } finally {
      if (--this.asking === 0) this.cooling = setTimeout(() => this.closeCodex(), WARM_MS)
    }
  }
}

const isolation = (err: unknown) => (err instanceof Error && err.message === 'Codex configuration not isolated' ? 'not_isolated' : 'failed')

async function harness(id: Harness): Promise<ChatHarness> {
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
