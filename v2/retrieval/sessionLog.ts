// Decode conversation text only while Chat is asking. The capture parsers identify the turn and who spoke.
import { ClaudeParser } from '../capture/agents/claude.ts'
import { CodexParser, looksInjected } from '../capture/agents/codex.ts'
import { readAppended, readCompressed, type LineSink } from '../capture/agents/tail.ts'
import { parseTime, type Agent } from '../capture/agents/types.ts'

export interface LogFile {
  path: string
  offset: number
  agent: Agent
  session_id: string
}

// Leave room for pictures in a message without increasing capture's memory budget.
const MESSAGE_LIMIT = 16 << 20

type Role = 'user' | 'assistant'
type Say = (turn: string, at: number, role: Role, text: string, typed: number) => void

// Mask whole messages before matching, making excerpts or splitting a long reply.
export function mask(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(/\b(?:bearer|basic)\s+[\w.+/~=-]+/gi, '[redacted]')
    .replace(/\b[\w-]{0,64}(?:api[ _-]?key|token|password|passwd|secret|authorization|access[ _-]?key|private[ _-]?key)["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '[redacted]')
    .replace(/\b(?:sk[-_]|pk_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|ASIA|npm_|glpat-|eyJ)[\w./+=-]{6,}/g, '[redacted]')
    .replace(/:\/\/[^\s/@]+:[^\s/@]+@/g, '://[redacted]@')
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, '[redacted]')
}

function words(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((c) => ['text', 'Text', 'input_text', 'output_text'].includes(c?.type) && typeof c.text === 'string').map((c) => c.text).join('\n')
}

export async function readLog(file: LogFile, say: Say, signal: AbortSignal): Promise<number> {
  const claude = file.agent === 'claude_code'
  const parser = claude ? new ClaudeParser(file.session_id, null, null) : new CodexParser(file.session_id, null)
  let turn: string | null = null
  let last: { role: Role; text: string; kind: string } | null = null
  const sink: LineSink = (decode, head, tail) => {
    let decoded: string | null | undefined
    const lineText = () => (decoded ??= decode?.() ?? null)
    const records = parser.line(lineText, head, tail)
    for (const r of records) {
      if (r.t === 'turn') {
        turn = !r.replayed && r.session === file.session_id ? r.key : null
        last = null
      } else if (r.t === 'end' && !claude) turn = null
    }
    if (!turn || !decode) return
    const user = records.find((r) => r.t === 'user')
    if (claude) {
      if (!user && !head.includes('"assistant"')) return
    } else if (!/"type"\s*:\s*"(?:message|user_message|agent_message|UserMessage|AgentMessage)"/.test(head)) return
    const line = lineText()
    if (!line) return
    let o
    try {
      o = JSON.parse(line)
    } catch {
      return
    }
    const at = parseTime(o?.timestamp)
    if (at === null) return
    if (claude) {
      if (o.sessionId !== file.session_id || o.isSidechain || o.isMeta || o.isCompactSummary || o.isApiErrorMessage || o.toolUseResult !== undefined) return
      if (o.type === 'assistant' && o.message?.role === 'assistant') {
        say(turn, at, 'assistant', words(o.message.content), at)
      } else if (user && ['prompt', 'steer', 'queued', 'suggestion'].includes(user.act)) {
        const text = o.type === 'attachment' ? o.attachment?.prompt : words(o.message?.content)
        if (typeof text === 'string' && !/^\s*<(?:local-command|bash-|command-|system-reminder|task-notification)/.test(text)) say(turn, at, 'user', text, user.at)
      }
      return
    }
    const p = o.payload
    if (!p) return
    let role: Role
    let text: string
    let typed = at
    if (o.type === 'response_item' && p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      role = p.role
      const meta = p.internal_chat_message_metadata_passthrough
      const kinds = meta?.content_item_kinds
      if (role === 'user' && Array.isArray(kinds)) {
        if (!Array.isArray(p.content)) return
        text = words(p.content.filter((_: unknown, i: number) => kinds[i] === 'user.text'))
      } else {
        text = words(p.content)
        if (role === 'user' && looksInjected(text)) return
      }
      if (role === 'user' && typeof meta?.create_time === 'number') typed = Math.round(meta.create_time * 1000)
    } else if (o.type === 'event_msg' && (p.type === 'user_message' || p.type === 'agent_message')) {
      role = p.type === 'user_message' ? 'user' : 'assistant'
      text = words(p.message)
      if (role === 'user' && looksInjected(text)) return
    } else if (o.type === 'event_msg' && p.type === 'item_completed' && ['UserMessage', 'AgentMessage'].includes(p.item?.type)) {
      role = p.item.type === 'UserMessage' ? 'user' : 'assistant'
      text = words(p.item.content)
      if (role === 'user' && !user) return
    } else return
    if (role === 'user') {
      if (/^\s*# Files (?:pasted|mentioned) by the user/.test(text)) text = text.split(/^## My request for Codex:\s*/m)[1] ?? ''
      text = text.replace(/<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content>|$)/gi, '')
    }
    // Desktop and CLI write the same message as an event and a response item, in either order.
    if (last?.role === role && last.text === text && last.kind !== o.type) return
    last = { role, text, kind: o.type }
    say(turn, at, role, text, typed)
  }
  const check = () => signal.throwIfAborted()
  if (file.path.endsWith('.zst')) return readCompressed(file.path, sink, check, MESSAGE_LIMIT)
  return (await readAppended(file.path, 0, file.offset, sink, check, Infinity, MESSAGE_LIMIT)).bytes
}
