// Chat through the person's own Claude Code. Daylens answers its tool calls itself, over the same pipe the question goes
// down, as the Claude Agent SDK's in-process servers do: nothing else is started, and no other tool exists to call.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { ChatModel } from '../app/shared/chat.ts'
import type { Outcome, Turn } from './chat.ts'
import { failure } from './claudeCli.ts'
import { cliEnv, launchCli } from './cli.ts'
import { stopCli } from './cliProcess.ts'

type Launch = typeof launchCli

const PREFIX = 'mcp__daylens__'
// Longer than a slow model thinks between two events; a command that says nothing for this long has hung.
const IDLE_MS = 300_000
const MODELS_MS = 15_000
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
    const timer = setTimeout(() => finish(new Error('Claude Code did not list its models')), MODELS_MS)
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

export async function askClaude(command: string, turn: Turn, launch: Launch = launchCli): Promise<Outcome> {
  turn.signal.throwIfAborted()
  const { child, write } = start(command, [
    '--model', turn.model, ...(turn.effort ? ['--effort', turn.effort] : []),
    '--mcp-config', JSON.stringify({ mcpServers: { daylens: { type: 'sdk', name: 'daylens' } } }),
    '--permission-mode', 'dontAsk', '--allowedTools', turn.tools.map((t) => PREFIX + t.name).join(','),
    '--system-prompt-file', 'instructions.txt',
  ], launch, { 'instructions.txt': turn.system })
  return new Promise((resolve) => {
    let out: Outcome | null = null
    let resets: number | null = null
    let heard = ''
    const end = (outcome: Outcome) => {
      out ??= outcome
      stopCli(child)
    }
    const stop = () => end({ state: 'stopped' })
    turn.signal.addEventListener('abort', stop, { once: true })
    let idle = setTimeout(() => end({ state: 'failed' }), IDLE_MS)
    child.once('error', (err: NodeJS.ErrnoException) => {
      if (child.pid === undefined) turn.unsent()
      out ??= { state: err.code === 'ENOENT' ? 'not_installed' : 'failed' }
      done()
    })
    child.stderr.on('data', (part: string) => { heard = (heard + part).slice(-4000) })
    const done = () => {
      clearTimeout(idle)
      turn.signal.removeEventListener('abort', stop)
      resolve(out ?? failed(heard, undefined, resets))
    }
    child.once('close', done)

    const answerTool = (m: { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } }) => {
      if (m.method === 'initialize') return { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'daylens', version: '2' } }
      if (m.method === 'tools/list') return { tools: turn.tools.map((t) => ({ ...t, annotations: { readOnlyHint: true } })) }
      if (m.method === 'tools/call') return { content: [{ type: 'text', text: turn.lookup(m.params?.name ?? '', m.params?.arguments ?? {}) }] }
      return {}
    }
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (out || !line.trim()) return
      idle.refresh()
      try {
        const e = JSON.parse(line)
        if (e.type === 'control_request') {
          const response = e.request.subtype === 'mcp_message'
            ? { subtype: 'success', request_id: e.request_id, response: { mcp_response: { jsonrpc: '2.0', id: e.request.message.id ?? 0, result: answerTool(e.request.message) } } }
            : { subtype: 'error', request_id: e.request_id, error: 'Not supported' }
          write({ type: 'control_response', response })
        } else if (e.type === 'system' && e.subtype === 'init') {
          // Checked before the model can act on anything: Daylens's reads are the only tools there are.
          if (!e.tools.every((t: string) => t.startsWith(PREFIX))) end({ state: 'not_isolated' })
        } else if (e.type === 'stream_event') {
          const { type, content_block: block, delta } = e.event
          if (type === 'content_block_start' && block.type === 'tool_use' && !block.name.startsWith(PREFIX)) end({ state: 'not_isolated' })
          else if (type === 'content_block_delta' && delta.type === 'text_delta') turn.onText(delta.text)
        } else if (e.type === 'rate_limit_event' && e.rate_limit_info?.status === 'rejected') {
          resets = typeof e.rate_limit_info.resetsAt === 'number' ? e.rate_limit_info.resetsAt * 1000 : null
        } else if (e.type === 'result') {
          if (e.is_error || e.subtype !== 'success' || typeof e.result !== 'string') return end(failed(e.result, e.error, resets))
          const u = e.usage
          out = {
            state: 'answered', text: e.result,
            usage: u && { model: Object.keys(e.modelUsage ?? {})[0] ?? turn.model, input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0 },
          }
          child.stdin.end()
        }
      } catch {
        end({ state: 'failed' })
      }
    })
    try {
      turn.sending()
    } catch {
      return end({ state: 'stopped' })
    }
    write({ type: 'control_request', request_id: 'start', request: { subtype: 'initialize' } })
    write({ type: 'user', message: { role: 'user', content: turn.message }, parent_tool_use_id: null, session_id: '' })
  })
}

function failed(said: unknown, code: string | undefined, resets_ms: number | null): Outcome {
  const why = failure(said, code)
  if (why === 'Claude Code signed out') return { state: 'signed_out' }
  return resets_ms !== null || why.startsWith('Claude Code usage limit') ? { state: 'limit', resets_ms } : { state: 'failed' }
}
