// Decode conversation text only while Chat is asking. The capture parsers identify the turn and who spoke.
import { isAscii } from 'node:buffer'
import { ClaudeParser, isInjected } from '../capture/agents/claude.ts'
import { ANSWER, CodexParser, looksInjected, userWrapper } from '../capture/agents/codex.ts'
import { readAppended, readCompressed, type LineSink, type Sink } from '../capture/agents/tail.ts'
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
    .replace(/\bauthorization["']?\s*[:=]\s*(?:basic|bearer)\s+[\w.+/~=-]+/gi, '[redacted]')
    .replace(/\bbearer\s+(?!bonds?(?:\s|[.,!?]|$))[\w.+/~=-]+/gi, '[redacted]')
    .replace(/\bbasic\s+([a-z0-9+/]{6,}={0,2})/gi, (all, value: string) =>
      /[+/=0-9]/.test(value) || Buffer.from(value, 'base64').includes(58) ? '[redacted]' : all)
    .replace(/\b[\w-]{0,64}(?:api[ _-]?key|(?:token|secret|authorization)(?!:\s+(?:we|you|they|it|keep|only|the|a|an) [a-z])|password|passwd|access[ _-]?key|private[ _-]?key)["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '[redacted]')
    .replace(/\b(?:sk[-_]|pk_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|ASIA|npm_|glpat-|eyJ)[\w./+=-]{6,}/g, '[redacted]')
    .replace(/:\/\/[^\s/@]+:[^\s/@]+@/g, '://[redacted]@')
}

function withoutPastes(text: string): string {
  return text.replace(/<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content>|$)/gi, '')
}

function claudeInput(text: string): string {
  const clean = withoutPastes(text).trim()
  if (/^<command-(?:message|name)>/.test(clean)) return /<command-args>([\s\S]*?)<\/command-args>/.exec(clean)?.[1]?.trim() ?? ''
  return isInjected(clean) || /^<(?:ide_opened_file|ide_selection|local-command-|command-|bash-)/.test(clean) ? '' : clean
}

function words(content: unknown, input?: (text: string) => string): string {
  if (typeof content === 'string') return input ? input(content) : content
  if (!Array.isArray(content)) return ''
  return content.filter((c) => ['text', 'Text', 'input_text', 'output_text'].includes(c?.type) && typeof c.text === 'string').map((c) => input ? input(c.text) : c.text).filter(Boolean).join('\n')
}

// A newline can also be the join between two text blocks. Verify the whole phrase after parsing.
export function phraseFilter(query: string) {
  const phrase = JSON.stringify(query.split('\n', 1)[0]).slice(1, -1)
  const needle = Buffer.from(phrase)
  const ascii = isAscii(needle)
  const fold = (b: number) => b >= 65 && b <= 90 ? b + 32 : b
  const skip = new Uint32Array(256).fill(needle.length)
  for (let i = 0; i < needle.length - 1; i++) skip[needle[i]!] = needle.length - i - 1
  return (line: Buffer) => {
    const head = line.subarray(0, 512)
    if (head.includes('"type":"tool_result"') || head.includes('"payload":{"type":"function_call') || head.includes('"payload":{"type":"custom_tool_call')) return false
    if ((head.includes('"type":"image"') || head.includes('"type":"input_image"') || head.includes('"type":"tool_use"')) && !line.includes('"text"')) return false
    // Escapes can change the spelling and stripping a paste can join two parts of a phrase.
    if (line.includes('\\u') || line.includes('\\/') || line.includes('<pasted_content')) return true
    if (!isAscii(line) && (!ascii || line.includes('K') || line.includes('İ'))) return line.toString('utf8').toLowerCase().includes(phrase)
    if (!ascii) return false
    // Horspool search with ASCII case folding, without allocating a lowercase copy of each record.
    for (let end = needle.length - 1; end < line.length; end += skip[fold(line[end]!)]!) {
      let i = needle.length - 1
      while (i >= 0 && fold(line[end - needle.length + 1 + i]!) === needle[i]) i--
      if (i < 0) return true
    }
    return false
  }
}

export async function readLog(file: LogFile, say: Say, signal: AbortSignal, possible?: (line: Buffer) => boolean): Promise<void> {
  const check = () => signal.throwIfAborted()
  const scan = (sink: Sink) => file.path.endsWith('.zst')
    ? readCompressed(file.path, sink, check, MESSAGE_LIMIT)
    : readAppended(file.path, 0, file.offset, sink, check, Infinity, MESSAGE_LIMIT)
  // Only replay possible matches. The preceding records establish live turns and queued typing times.
  if (possible) {
    const found = Symbol()
    try {
      await scan({ raw(line) { if (possible(line)) throw found } })
      return
    } catch (err) {
      if (err !== found) throw err
    }
  }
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
    if (!decode || (!turn && !claude)) return
    const user = records.find((r) => r.t === 'user')
    if (claude) {
      if (!user && !head.includes('"assistant"') && !head.includes('<command-')) return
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
      // In older logs a slash command opens its turn only when the reply arrives.
      if (o.type === 'user' && !o.origin && typeof o.uuid === 'string' && /^\s*<command-(message|name)>/.test(words(o.message?.content))) {
        say(o.uuid, at, 'user', words(o.message.content, claudeInput), user?.at ?? at)
        return
      }
      if (!turn) return
      if (o.type === 'assistant' && o.message?.role === 'assistant') {
        say(turn, at, 'assistant', words(o.message.content), at)
      } else if (user && ['prompt', 'steer', 'queued', 'suggestion'].includes(user.act)) {
        const content = o.type === 'attachment' ? o.attachment?.prompt : o.message?.content
        say(turn, at, 'user', words(content, claudeInput), user.at)
      }
      return
    }
    const p = o.payload
    if (!turn || !p) return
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
      const clean = withoutPastes(text).trimStart()
      if (clean.startsWith(ANSWER)) return
      const request = /^## My request for Codex:\s*/m.exec(clean)
      text = request ? clean.slice(request.index + request[0].length) : clean.startsWith('#') && userWrapper(clean) ? '' : clean
    }
    // Desktop and CLI write the same message as an event and a response item, in either order.
    if (last?.role === role && last.text === text && last.kind !== o.type) return
    last = { role, text, kind: o.type }
    say(turn, at, role, text, typed)
  }
  await scan(sink)
}
