import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { QUOTA, type ApiRequest, type CallResult } from '../engine/backends.ts'
import { cliEnv, commandEnv, launchCli, START_MS } from './cli.ts'
import { stopCli, track } from './cliProcess.ts'

export const CODEX_MODEL = 'gpt-6.3-astra'
export const TOO_SLOW = 'Codex took too long'
const disable = [
  'shell_tool', 'unified_exec', 'shell_snapshot', 'hooks', 'plugins', 'apps', 'remote_plugin', 'multi_agent', 'multi_agent_v2',
  'image_generation', 'view_image', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use',
  'sleep_tool', 'goals', 'skill_search', 'skill_mcp_dependency_install', 'tool_suggest', 'memories', 'code_mode',
  'code_mode_host', 'guardian_approval', 'request_permissions_tool', 'token_budget', 'current_time_reminder', 'incremental_tools',
]
const args = [
  'app-server', '-c', 'model_provider="openai"', '-c', 'project_doc_max_bytes=0', '-c', 'web_search="disabled"',
  '-c', 'notify=[]', '-c', 'history.persistence="none"', '-c', 'include_environment_context=false',
  '-c', 'tools.experimental_request_user_input.enabled=false', '-c', 'tools.update_plan.enabled=false',
  '-c', 'skills.include_instructions=false', '-c', 'include_apps_instructions=false', '-c', 'include_collaboration_mode_instructions=false',
  '-c', 'developer_instructions=""', '-c', 'otel.log_user_prompt=false',
  ...['exporter', 'trace_exporter', 'metrics_exporter'].flatMap((to) => ['-c', `otel.${to}="none"`]),
  ...disable.flatMap((feature) => ['--disable', feature]),
]
export type Launch = (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean }) => ChildProcessWithoutNullStreams

const instructions = ['AGENTS.override.md', 'AGENTS.md']
const profile = `(version 1)(allow default)(deny file-read* file-write* file-test-existence (with errno ENOENT)
  ${['config.toml', ...instructions].map((f) => `(literal (string-append (param "ROOT") "/${f}"))`).join(' ')})`

export const launchCodex: Launch = (command, argv, opts) => {
  const home = opts.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
  if (process.platform === 'darwin') {
    const root = existsSync(home) ? realpathSync(home) : home
    return track(spawn('/usr/bin/sandbox-exec', ['-D', `ROOT=${root}`, '-p', profile, command, ...argv], { ...opts, detached: true, env: commandEnv(command, opts.env) }))
  }
  // Nothing turns these off, unlike what config.toml adds.
  if (instructions.some((f) => existsSync(path.join(home, f)))) throw new Error('Codex configuration not isolated')
  return launchCli(command, argv, opts)
}

// The server registers apply_patch and clock from model metadata even with shell and agent features disabled.
export const catalog = (models: readonly { id: string; efforts: string[] }[], outputTokens = 10_000) => JSON.stringify({ models: models.map(({ id, efforts }, i) => ({
  slug: id, display_name: id, visibility: 'list', priority: i + 1, supported_in_api: true,
  supported_reasoning_levels: efforts.map((effort) => ({ effort, description: effort })), default_reasoning_level: efforts[0],
  support_verbosity: false, truncation_policy: { mode: 'tokens', limit: outputTokens },
  shell_type: 'disabled', apply_patch_tool_type: null, tool_mode: 'direct', experimental_supported_tools: [],
  node_repl_disabled: true, use_responses_lite: true, base_instructions: 'Answer only from the supplied record.',
})) })

const answerInstructions = [
  'Return only the requested JSON. Follow the record and citation rules in the base instructions.',
  'Put the source of the exact event and time you name first in sources, since that is what the card will show. For a question about the preceding task, put the immediately preceding item first.',
  'For a summary check that every substantial task in work made it into a statement. Use short self-contained sentences with all their own sources. For plans on a past day, say “the following day”, not “tomorrow”.',
  'For a broad yes/no question, answer the natural reading, not a narrower one requiring a particular app or action that the person did not ask about.',
  'For totals, first identify whole projects. A continuous session bookended by work in the same project can include intervening notes and checks for one of its features. Count this once as one piece, not as separate activities. Keep unrelated jobs separate.',
].join('\n')

type Reply = {
  account?: { type: string; email?: string | null; planType?: string }
  config?: { openai_base_url?: string | null; chatgpt_base_url?: string; mcp_servers?: Record<string, unknown> }
  origins?: Record<string, { name: { type: string } }>
  thread?: { id: string; ephemeral: boolean }
  turn?: { id: string }
  model?: string
  instructionSources?: string[]
  data?: CodexModel[]
  rateLimits?: { primary: RateWindow | null; secondary: RateWindow | null }
}
export type CodexModel = { id: string; displayName: string; isDefault: boolean; supportedReasoningEfforts: { reasoningEffort: string }[] }
type RateWindow = { usedPercent: number; resetsAt: number | null }
export type Notice = {
  threadId: string
  turnId?: string
  delta?: string
  item?: { type: string; text?: string }
  // A try that failed, and whether Codex goes on trying.
  willRetry?: boolean
  error?: { codexErrorInfo?: unknown }
  turn?: { status: string; error?: { message?: string; codexErrorInfo?: unknown } }
  tokenUsage?: { total: { inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningOutputTokens: number } }
}

export class CodexServer {
  private readonly command: string
  private readonly launch: Launch
  // The only models it knows, with every tool of their own taken out; null leaves Codex its list, to read it.
  private readonly models: string | null
  private child?: ChildProcessWithoutNullStreams
  private ready?: Promise<void>
  protected cwd = ''
  private next = 0
  private pending = new Map<number, (result?: Reply) => void>()
  // What a thread's own tools do, for a thread given any.
  protected tools = new Map<string, (tool: string, args: Record<string, unknown>) => Promise<string>>()
  protected turns = new Map<string, (method: string, params: Notice) => void>()

  constructor(command: string, launch: Launch = launchCodex, models: string | null = catalog([{ id: CODEX_MODEL, efforts: ['low'] }])) {
    this.command = command
    this.launch = launch
    this.models = models
  }

  close(): void {
    if (this.child) stopCli(this.child)
    this.child = undefined
    this.ready = undefined
    for (const reply of this.pending.values()) reply()
    for (const [threadId, receive] of this.turns) receive('closed', { threadId })
    this.turns.clear()
  }

  private async start(): Promise<void> {
    const cwd = this.cwd = mkdtempSync(path.join(os.tmpdir(), 'daylens-'))
    let child: ChildProcessWithoutNullStreams
    try {
      const only: string[] = []
      if (this.models !== null) {
        const file = path.join(cwd, 'model.json')
        writeFileSync(file, this.models)
        only.push('-c', `model_catalog_json=${JSON.stringify(file).replace(/[&|<>^%!]/g, (c) => `\\u00${c.charCodeAt(0).toString(16)}`)}`)
      }
      child = this.child = this.launch(this.command, [...args, ...only], { cwd, env: cliEnv(), windowsHide: true })
    } catch (error) {
      rmSync(cwd, { recursive: true, force: true })
      throw error
    }
    const stop = () => { if (child === this.child) this.close() }
    child.on('error', stop)
    child.stdin.on('error', stop)
    child.stderr.resume()
    child.once('close', () => {
      stop()
      rmSync(cwd, { recursive: true, force: true })
    })
    createInterface({ input: child.stdout }).on('line', async (line) => {
      if (child !== this.child) return
      try {
        const m = JSON.parse(line)
        const tool = m.method === 'item/tool/call' && this.tools.get(m.params?.threadId)
        if (tool) {
          const text = await tool(m.params.tool, m.params.arguments ?? {})
          if (child !== this.child || this.tools.get(m.params.threadId) !== tool) return
          child.stdin.write(JSON.stringify({ id: m.id, result: { contentItems: [{ type: 'inputText', text }], success: true } }) + '\n')
        } else if (m.method && m.id != null) {
          child.stdin.write(JSON.stringify({ id: m.id, error: { code: -32601, message: 'No tools available' } }) + '\n')
        } else if (m.id != null) this.pending.get(m.id)?.(m.result)
        else this.turns.get(m.params?.threadId)?.(m.method, m.params)
      } catch {
        stop()
      }
    })
    await this.rpc('initialize', { clientInfo: { name: 'daylens', version: '2' }, capabilities: { experimentalApi: true } }, START_MS)
    child.stdin.write('{"method":"initialized"}\n')
  }

  protected rpc(method: string, params: object, timeout = 15_000): Promise<Reply> {
    const child = this.child
    if (!child) return Promise.reject(new Error('Codex stopped'))
    return new Promise((resolve, reject) => {
      const id = ++this.next
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(TOO_SLOW))
      }, timeout)
      this.pending.set(id, (reply) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (reply) resolve(reply)
        else reject(new Error(`Codex failed: ${method}`))
      })
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  /** Opens a thread with nothing of the person's own settings in it, or throws before anything is sent. */
  protected async thread(params: object): Promise<{ id: string; model?: string }> {
    const { config, origins } = await this.rpc('config/read', {})
    if (!config || config.openai_base_url || !config.chatgpt_base_url?.startsWith('https://chatgpt.com/')) throw new Error('Codex configuration not isolated')
    const features = Object.entries(origins ?? {}).flatMap(([key, { name }]) => (key.startsWith('features.') && name.type !== 'sessionFlags' ? [key.split('.')[1]!] : []))
    const { thread, model, instructionSources } = await this.rpc('thread/start', {
      cwd: this.cwd, ephemeral: true, modelProvider: 'openai', approvalPolicy: 'never', sandbox: 'read-only', environments: [],
      config: {
        mcp_servers: Object.fromEntries(Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }])),
        ...Object.fromEntries(features.map((name) => [`features.${name}`, false])),
      },
      ...params,
    })
    if (!thread?.id || !thread.ephemeral || instructionSources?.length !== 0) throw new Error('Codex configuration not isolated')
    return { id: thread.id, model }
  }

  async listModels(): Promise<CodexModel[]> {
    await this.started()
    return (await this.rpc('model/list', {})).data ?? []
  }

  private started(): Promise<void> {
    return (this.ready ??= this.start().catch((error) => { this.close(); throw error }))
  }

  async account() {
    await this.started()
    const { account } = await this.rpc('account/read', { refreshToken: false })
    return { signedIn: account?.type === 'chatgpt', plan: account?.type === 'chatgpt' ? account.planType ?? null : null }
  }

  /** Whose ChatGPT account it is signed in to. */
  async signedInAs(): Promise<{ email: string | null; plan: string | null }> {
    await this.started()
    const { account } = await this.rpc('account/read', { refreshToken: false })
    return { email: account?.email ?? null, plan: account?.planType ?? null }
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
      if (!(await this.account()).signedIn) {
        out.unavailable = 'signed_out'
        throw new Error('Codex signed out')
      }
      const thread = await this.thread({
        model: CODEX_MODEL, baseInstructions: req.system || 'Only answer from the supplied record. Never use tools.',
        developerInstructions: Object.hasOwn(req.schema?.properties ?? {}, 'statements') ? answerInstructions : 'Return only the requested JSON.',
      })
      threadId = thread.id
      out.model = thread.model ?? CODEX_MODEL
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
          else if (p.turn?.error?.codexErrorInfo === 'unauthorized' || /not signed in|not logged in|sign in again|token has expired|unauthorized/i.test(p.turn?.error?.message ?? '')) out.unavailable = 'signed_out'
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
        if (turnId) await this.rpc('turn/interrupt', { threadId, turnId }).catch(() => this.close())
      }
    } catch (e) {
      out.text = null
      if (e instanceof Error && e.message === 'Codex configuration not isolated') out.error = e.message
    } finally {
      signal.removeEventListener('abort', cancel)
      this.turns.delete(threadId)
      if (threadId) void this.rpc('thread/unsubscribe', { threadId }).catch(() => {})
    }
    if (!out.text) out.error ??= out.unavailable ? 'Codex signed out' : out.quota ? 'Codex usage limit' : 'Codex could not answer'
    out.latency_ms = Math.round(performance.now() - start)
    return out
  }
}
