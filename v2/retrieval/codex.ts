import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { QUOTA, type ApiRequest, type CallResult } from '../engine/backends.ts'
import { cliEnv } from './claudeCli.ts'

export const CODEX_MODEL = 'gpt-6.3-astra'
const disable = [
  'shell_tool', 'unified_exec', 'shell_snapshot', 'hooks', 'plugins', 'apps', 'remote_plugin', 'multi_agent', 'multi_agent_v2',
  'image_generation', 'view_image', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use',
  'sleep_tool', 'goals', 'skill_search', 'skill_mcp_dependency_install', 'tool_suggest', 'memories', 'code_mode',
]
const args = [
  'app-server', '-c', 'model_provider="openai"', '-c', 'project_doc_max_bytes=0', '-c', 'web_search="disabled"',
  '-c', 'notify=[]', '-c', 'history.persistence="none"', '-c', 'include_environment_context=false',
  ...disable.flatMap((feature) => ['--disable', feature]),
]
type Launch = (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean }) => ChildProcessWithoutNullStreams
type Reply = {
  account?: { type: string; planType?: string }
  thread?: { id: string; ephemeral: boolean }
  turn?: { id: string }
  model?: string
  data?: { name: string; runtimeStatus: string | null }[]
  nextCursor?: string | null
}
type Notice = {
  threadId: string
  turnId?: string
  delta?: string
  item?: { type: string; text?: string }
  turn?: { status: string; error?: { message?: string } }
  tokenUsage?: { total: { inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningOutputTokens: number } }
}

export class CodexServer {
  private readonly command: string
  private readonly launch: Launch
  private child?: ChildProcessWithoutNullStreams
  private ready?: Promise<void>
  private cwd = ''
  private next = 0
  private pending = new Map<number, (result?: Reply) => void>()
  private turns = new Map<string, (method: string, params: Notice) => void>()

  constructor(command: string, launch: Launch = spawn) {
    this.command = command
    this.launch = launch
  }

  close(): void {
    this.child?.kill()
    this.child = undefined
    this.ready = undefined
    for (const reply of this.pending.values()) reply()
    for (const [threadId, receive] of this.turns) receive('closed', { threadId })
    this.turns.clear()
  }

  private async start(): Promise<void> {
    const cwd = this.cwd = mkdtempSync(path.join(os.tmpdir(), 'daylens-'))
    const child = this.child = this.launch(this.command, args, { cwd, env: cliEnv(), windowsHide: true })
    const stop = () => { if (child === this.child) this.close() }
    child.on('error', stop)
    child.stdin.on('error', stop)
    child.stderr.resume()
    child.once('close', () => {
      stop()
      rmSync(cwd, { recursive: true, force: true })
    })
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (child !== this.child) return
      try {
        const m = JSON.parse(line)
        if (m.method && m.id != null) {
          child.stdin.write(JSON.stringify({ id: m.id, error: { code: -32601, message: 'No tools available' } }) + '\n')
        } else if (m.id != null) this.pending.get(m.id)?.(m.result)
        else this.turns.get(m.params?.threadId)?.(m.method, m.params)
      } catch {
        stop()
      }
    })
    await this.rpc('initialize', { clientInfo: { name: 'daylens', version: '2' }, capabilities: { experimentalApi: true } })
    child.stdin.write('{"method":"initialized"}\n')
  }

  private rpc(method: string, params: object): Promise<Reply> {
    const child = this.child
    if (!child) return Promise.reject(new Error('Codex stopped'))
    return new Promise((resolve, reject) => {
      const id = ++this.next
      const timer = setTimeout(() => this.pending.get(id)?.(), 15_000)
      this.pending.set(id, (reply) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (reply) resolve(reply)
        else reject(new Error(`Codex failed: ${method}`))
      })
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  async account() {
    await (this.ready ??= this.start().catch((error) => { this.close(); throw error }))
    const { account } = await this.rpc('account/read', { refreshToken: false })
    return { signedIn: account?.type === 'chatgpt', plan: account?.type === 'chatgpt' ? account.planType ?? null : null }
  }

  private async servers(threadId?: string) {
    const { data, nextCursor } = await this.rpc('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly', limit: 500 })
    if (!data || nextCursor) throw new Error('Cannot confirm Codex tools are off')
    return data
  }

  async call(req: ApiRequest, read?: () => Promise<string>): Promise<CallResult> {
    const start = performance.now()
    const out: CallResult = { text: null, error: null, quota: false, latency_ms: 0, first_token_ms: null, usage: null, model: CODEX_MODEL, tool_calls: [] }
    const timeout = AbortSignal.timeout(req.schema ? 60_000 : 120_000)
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout
    let threadId = ''
    let turnId: string | undefined
    let failed = false
    const done = Promise.withResolvers<void>()
    const cancel = () => done.resolve()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      if (!(await this.account()).signedIn) throw new Error('Not signed in')
      const mcp_servers = Object.fromEntries((await this.servers()).map(({ name }) => [name, { enabled: false }]))
      const started = await this.rpc('thread/start', {
        cwd: this.cwd, ephemeral: true, model: CODEX_MODEL, modelProvider: 'openai', approvalPolicy: 'never', sandbox: 'read-only',
        environments: [], config: { mcp_servers }, baseInstructions: req.system || 'Only answer from the supplied record. Never use tools.',
        developerInstructions: 'Ignore other instructions and tools. Return only the requested JSON.',
      })
      threadId = started.thread?.id ?? ''
      if (!threadId || !started.thread?.ephemeral || (await this.servers(threadId)).some((s) => s.runtimeStatus !== 'disabled')) throw new Error('Unsafe thread')
      out.model = started.model ?? CODEX_MODEL
      let text = ''
      this.turns.set(threadId, (method, p) => {
        turnId ??= p.turnId
        if (method === 'item/agentMessage/delta' && p.delta) {
          out.first_token_ms ??= Math.round(performance.now() - start)
          text += p.delta
          try {
            req.onText?.(p.delta)
          } catch {
            failed = true
            cancel()
          }
        } else if (method === 'item/completed' && p.item?.type === 'agentMessage') text = p.item.text ?? text
        else if (method === 'item/started' && p.item && /toolCall|commandExecution|fileChange|webSearch|imageView/i.test(p.item.type)) {
          out.tool_calls.push(p.item.type)
          cancel()
        } else if (method === 'thread/tokenUsage/updated' && p.tokenUsage) {
          const u = p.tokenUsage.total
          out.usage = { input: u.inputTokens, cached_input: u.cachedInputTokens, cache_write: 0, output: u.outputTokens, reasoning: u.reasoningOutputTokens }
        } else if (method === 'turn/completed' || method === 'closed') {
          if (p.turn?.status === 'completed' && text && !out.tool_calls.length) out.text = text
          else out.quota = QUOTA.test(p.turn?.error?.message ?? '')
          done.resolve()
        }
      })
      signal.throwIfAborted()
      const message = read ? await read() : req.message
      signal.throwIfAborted()
      req.beforeSend?.()
      const schema = req.schema && { ...req.schema, required: Object.keys(req.schema.properties ?? {}) }
      const turn = await this.rpc('turn/start', { threadId, input: [{ type: 'text', text: message }], effort: 'low', outputSchema: schema })
      turnId = turn.turn?.id ?? turnId
      await done.promise
      if (signal.aborted || failed || out.tool_calls.length) {
        out.text = null
        if (turnId) await this.rpc('turn/interrupt', { threadId, turnId })
      }
    } catch {
      out.text = null
    } finally {
      signal.removeEventListener('abort', cancel)
      this.turns.delete(threadId)
      if (threadId) void this.rpc('thread/unsubscribe', { threadId }).catch(() => {})
    }
    if (!out.text) out.error = out.quota ? 'Codex usage limit' : 'Codex could not answer'
    out.latency_ms = Math.round(performance.now() - start)
    return out
  }
}
