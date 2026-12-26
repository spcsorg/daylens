// Chat through the person's own Claude Code. Daylens answers its tool calls itself, over the same pipe the question goes
// down, as the Claude Agent SDK's in-process servers do: nothing else is started, and no other tool exists to call.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { ChatModel } from '../app/shared/chat.ts'
import type { Outcome, Turn } from './chat.ts'
import { billedByUse, failure } from './claudeCli.ts'
import { cliEnv, launchCli, START_MS } from './cli.ts'
import { stopCli } from './cliProcess.ts'

type Launch = typeof launchCli

const PREFIX = 'mcp__daylens__'
// Longer than a slow model thinks between two events; a command that says nothing for this long has hung.
const IDLE_MS = 300_000
// The fourth time in a row it can't connect comes about four seconds in; it would go on trying for three minutes.
const TRIES = 4
// How long it gets to leave by itself once it has answered.
const LEAVE_MS = 5000
// The most of one lookup it passes to the model, in tokens: a month of days fits.
const MAX_OUTPUT = '60000'

const LOCKED = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  '--tools', '', '--strict-mcp-config', '--safe-mode', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
]

function start(command: string, args: string[], launch: Launch, files: Record<string, string> = {}) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'daylens-'))
  // On Windows something the command started can still hold the folder; it has only the instructions in it.
  const clean = () => {
    try {
      rmSync(cwd, { recursive: true, force: true })
    } catch {}
  }
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(cwd, name), text)
    const child = launch(command, [...LOCKED, ...args], { cwd, env: { ...cliEnv(), MAX_MCP_OUTPUT_TOKENS: MAX_OUTPUT }, windowsHide: true }) as ChildProcessWithoutNullStreams
    child.once('close', clean)
    child.once('error', clean)
    child.stdin.on('error', () => {})
    child.stderr.setEncoding('utf8')
    return { child, write: (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`) }
  } catch (err) {
    clean()
    throw err
  }
}

/** The models Claude Code offers this account now, newest of each kind only. */
export function claudeModels(command: string, launch: Launch = launchCli): Promise<ChatModel[]> {
  return new Promise((resolve, reject) => {
    const { child, write } = start(command, [], launch)
    const timer = setTimeout(() => finish(new Error('Claude Code did not list its models')), START_MS)
    const finish = (r: ChatModel[] | Error) => {
      clearTimeout(timer)
      stopCli(child)
      if (r instanceof Error) reject(r)
      else resolve(r)
    }
    child.stderr.resume()
    child.once('error', finish)
    child.once('close', () => finish(new Error('Claude Code did not list its models')))
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const e = JSON.parse(line)
        if (e.type !== 'control_response') return
        const all = e.response.response.models as { value: string; resolvedModel?: string; displayName: string; overflow?: boolean; supportedEffortLevels?: string[] }[]
        const first = all.find((m) => m.value === 'default')?.resolvedModel
        finish(all.filter((m) => m.value !== 'default' && !m.overflow).map((m) => ({ id: m.value, name: m.displayName, efforts: m.supportedEffortLevels ?? [], is_default: m.resolvedModel === first })))
      } catch {
        finish(new Error('Claude Code did not list its models'))
      }
    })
    write({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })
  })
}

type Setup = Pick<Turn, 'system' | 'model' | 'effort' | 'tools'>

/** One run of the command, for one question: started, told what tools there are, then given the question when there is one. */
export class ClaudeRun {
  private readonly setup: Setup
  private readonly child: ChildProcessWithoutNullStreams
  private readonly write: (message: object) => void
  private readonly ended = Promise.withResolvers<Outcome>()
  private turn: Turn | null = null
  private out: Outcome | null = null
  private resets: number | null = null
  private heard = ''
  private missed = 0
  private code: string | undefined
  private idle: NodeJS.Timeout | undefined
  over = false

  constructor(command: string, setup: Setup, launch: Launch = launchCli) {
    this.setup = setup
    const { child, write } = start(command, [
      '--model', setup.model, ...(setup.effort ? ['--effort', setup.effort] : []),
      '--mcp-config', JSON.stringify({ mcpServers: { daylens: { type: 'sdk', name: 'daylens' } } }),
      '--permission-mode', 'dontAsk', '--allowedTools', setup.tools.map((t) => PREFIX + t.name).join(','),
      '--system-prompt-file', 'instructions.txt',
    ], launch, { 'instructions.txt': setup.system })
    this.child = child
    this.write = write
    child.once('error', (err: NodeJS.ErrnoException) => {
      if (child.pid === undefined) this.turn?.unsent()
      this.out ??= { state: err.code === 'ENOENT' ? 'not_installed' : 'failed' }
      this.close()
    })
    child.stderr.on('data', (part: string) => { this.heard = (this.heard + part).slice(-4000) })
    child.once('close', () => this.close())
    createInterface({ input: child.stdout }).on('line', (line) => this.read(line))
    write({ type: 'control_request', request_id: 'start', request: { subtype: 'initialize' } })
  }

  fits(s: Setup): boolean {
    return !this.over && !this.turn && this.setup.model === s.model && this.setup.effort === s.effort && this.setup.system === s.system
  }

  stop(): void {
    this.end({ state: 'stopped' })
  }

  async ask(turn: Turn): Promise<Outcome> {
    if (turn.signal.aborted) {
      this.stop()
      return this.ended.promise
    }
    this.turn = turn
    const stop = () => this.stop()
    turn.signal.addEventListener('abort', stop, { once: true })
    this.idle = setTimeout(() => this.end({ state: 'failed' }), IDLE_MS)
    try {
      turn.sending()
      this.write({ type: 'user', message: { role: 'user', content: turn.message }, parent_tool_use_id: null, session_id: '' })
    } catch {
      this.stop()
    }
    try {
      return await this.ended.promise
    } finally {
      clearTimeout(this.idle)
      turn.signal.removeEventListener('abort', stop)
    }
  }

  private end(outcome: Outcome): void {
    this.out ??= outcome
    // One that has already gone may have left its process id to something else.
    if (!this.over) stopCli(this.child)
  }

  private close(): void {
    this.over = true
    this.ended.resolve(this.out ?? failed(this.heard, undefined, this.resets))
  }

  private async tool(m: { method: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } }): Promise<object> {
    if (m.method === 'initialize') return { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'daylens', version: '2' } }
    if (m.method === 'tools/list') return { tools: this.setup.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) }
    if (m.method === 'tools/call' && this.turn) return { content: [{ type: 'text', text: await this.turn.lookup(m.params?.name ?? '', m.params?.arguments ?? {}) }] }
    return {}
  }

  private async read(line: string): Promise<void> {
    if (this.out || !line.trim()) return
    this.idle?.refresh()
    try {
      const e = JSON.parse(line)
      if (e.type === 'control_request') {
        const response = e.request.subtype === 'mcp_message'
          ? { subtype: 'success', request_id: e.request_id, response: { mcp_response: { jsonrpc: '2.0', id: e.request.message.id ?? 0, result: await this.tool(e.request.message) } } }
          : { subtype: 'error', request_id: e.request_id, error: 'Not supported' }
        this.write({ type: 'control_response', response })
      } else if (e.type === 'system' && e.subtype === 'init') {
        // Checked before the model can act on anything: Daylens's reads are the only tools there are.
        if (!e.tools.every((t: string) => t.startsWith(PREFIX))) this.end({ state: 'not_isolated' })
        else if (billedByUse(e)) this.end({ state: 'signed_out' })
      } else if (e.type === 'system' && e.subtype === 'api_retry') {
        // No status: nothing answered at all.
        this.missed = e.error_status !== null ? 0 : e.attempt === 1 ? 1 : this.missed + 1
        if (this.missed === TRIES) this.end({ state: 'unreachable' })
      } else if (e.type === 'stream_event') {
        const { type, content_block: block, delta } = e.event
        if (type === 'content_block_start' && block.type === 'tool_use' && !block.name.startsWith(PREFIX)) this.end({ state: 'not_isolated' })
        else if (type === 'content_block_delta' && delta.type === 'text_delta') this.turn?.onText(delta.text)
      } else if (e.type === 'rate_limit_event' && e.rate_limit_info?.status === 'rejected') {
        this.resets = typeof e.rate_limit_info.resetsAt === 'number' ? e.rate_limit_info.resetsAt * 1000 : null
      } else if (e.type === 'assistant' && e.error) {
        this.code = e.error
      } else if (e.type === 'result') {
        if (e.is_error || e.subtype !== 'success' || typeof e.result !== 'string') return this.end(failed(e.result, e.error ?? this.code, this.resets))
        const u = e.usage
        this.out = {
          state: 'answered', text: e.result,
          usage: u && { model: Object.keys(e.modelUsage ?? {})[0] ?? this.setup.model, input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0 },
        }
        // The answer is whole; the command takes most of a second more to leave.
        this.ended.resolve(this.out)
        this.child.stdin.end()
        setTimeout(() => this.stop(), LEAVE_MS).unref()
      }
    } catch {
      this.end({ state: 'failed' })
    }
  }
}

function failed(said: unknown, code: string | undefined, resets_ms: number | null): Outcome {
  const why = failure(said, code)
  if (why === 'Claude Code signed out') return { state: 'signed_out' }
  return resets_ms !== null || why.startsWith('Claude Code usage limit') ? { state: 'limit', resets_ms } : { state: code === 'model_not_found' ? 'no_model' : code === 'overloaded' || /\b529\b/.test(String(said)) ? 'busy' : 'failed' }
}
