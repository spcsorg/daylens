import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { ApiOptions, ApiRequest, CallResult } from '../engine/backends.ts'
import { askModel } from './anthropicApi.ts'
import type { AskModel } from './ask.ts'
import { stopCli } from './cliProcess.ts'

import { cliEnv, launchCli } from './cli.ts'

type Options = Pick<ApiOptions, 'timeoutMs' | 'effort'> & { command: string; model: string }
type Launch = (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean }) => ChildProcessWithoutNullStreams

export function claudeCli(opts: Options, launch?: Launch): AskModel {
  return askModel('Claude Code', 'claude-cli', opts.model, claudeClient(opts, launch))
}

/** Whether Claude Code would answer on a key billed by use, not the person's subscription, from the first thing it says. */
export const billedByUse = (init: { apiKeySource?: string }) => ![undefined, 'none', 'oauth'].includes(init.apiKeySource)

export function failure(result: unknown, code?: string): string {
  const message = typeof result === 'string' ? result : ''
  if (code === 'authentication_failed' || /not (?:logged|signed) in|please run (?:claude auth login|\/login)|failed to authenticate|authentication (?:failed|required)|invalid api key/i.test(message)) return 'Claude Code signed out'
  if (code === 'rate_limit' || /usage limit|you.ve hit your (?:session |weekly |plan |claude )?limit/i.test(message)) {
    const reset = /\bresets? (?:at )?((?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:am|pm)?)(?=\s|$|[.,])/i.exec(message)
    return `Claude Code usage limit${reset ? ` resets ${reset[1]!.trim()}` : ''}`
  }
  return 'Claude Code could not answer'
}

export function claudeClient(opts: Options, launch: Launch = launchCli) {
  return async (req: ApiRequest): Promise<CallResult> => {
    const start = performance.now()
    const out: CallResult = { text: null, error: null, quota: false, latency_ms: 0, first_token_ms: null, usage: null, model: null, tool_calls: [] }
    const args = [
      '-p', '--model', opts.model, '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--tools', '', '--strict-mcp-config', '--safe-mode', '--setting-sources', '', '--disable-slash-commands',
      '--no-session-persistence',
      ...(opts.effort ? ['--effort', opts.effort] : []),
      ...(req.schema ? ['--json-schema', JSON.stringify(req.schema)] : []),
    ]
    const cwd = mkdtempSync(path.join(os.tmpdir(), 'daylens-'))
    try {
      req.signal?.throwIfAborted()
      if (req.system && process.platform === 'win32' && /\.cmd$/i.test(opts.command)) {
        writeFileSync(path.join(cwd, 'instructions.txt'), req.system)
        args.push('--system-prompt-file', 'instructions.txt')
      } else args.push('--system-prompt', req.system ?? '')
      req.beforeSend?.()
      const child = launch(opts.command, args, { cwd, env: cliEnv(), windowsHide: true })
      await new Promise<void>((resolve) => {
        const fail = (reason: string) => {
          out.error ??= reason
          stopCli(child)
        }
        const cancel = () => fail('Claude Code cancelled')
        req.signal?.addEventListener('abort', cancel, { once: true })
        const timer = setTimeout(() => fail('Claude Code timed out'), opts.timeoutMs)
        child.once('error', (error: NodeJS.ErrnoException) => {
          clearTimeout(timer)
          if (child.pid === undefined) req.unsent?.()
          out.error ??= error.code === 'ENOENT' ? 'could not start Claude Code: not installed' : 'could not start Claude Code'
          resolve()
        })
        child.stdin.on('error', () => fail('could not deliver the request'))
        let signedOut = false
        child.stderr.setEncoding('utf8').on('data', (part) => { signedOut ||= failure(part) === 'Claude Code signed out' })
        let structured = false
        createInterface({ input: child.stdout }).on('line', (line) => {
          if (out.error || !line.trim()) return
          try {
            const e = JSON.parse(line)
            if (e.type === 'system' && e.subtype === 'init' && billedByUse(e)) return fail('Claude Code signed out')
            if (e.type === 'stream_event') {
              const { type, content_block: block, delta } = e.event
              if (type === 'content_block_start') {
                structured = !!req.schema && block.name === 'StructuredOutput'
                if (block.type === 'tool_use' && !structured) return fail('unexpected tool call')
              }
              if (type !== 'content_block_delta') return
              const text = req.schema ? structured && delta.partial_json : delta.text
              if (typeof text !== 'string' || !text) return
              out.first_token_ms ??= Math.round(performance.now() - start)
              try {
                req.onText?.(text)
              } catch {
                fail('could not deliver the answer')
              }
            } else if (e.type === 'result') {
              const u = e.usage
              if (u) {
                const cached = u.cache_read_input_tokens ?? 0
                const written = u.cache_creation_input_tokens ?? 0
                out.usage = { input: (u.input_tokens ?? 0) + cached + written, cached_input: cached, cache_write: written, output: u.output_tokens ?? 0, reasoning: null }
              }
              out.model = Object.keys(e.modelUsage ?? {})[0] ?? opts.model
              if (e.permission_denials?.length) return fail('unexpected tool call')
              if (e.is_error || e.subtype !== 'success') out.error = failure(e.result, e.error)
              else if (req.schema && e.structured_output != null) out.text = JSON.stringify(e.structured_output)
              else if (!req.schema && typeof e.result === 'string') out.text = e.result
            }
          } catch {
            fail('unreadable Claude Code response')
          }
        })
        child.once('close', (code) => {
          clearTimeout(timer)
          req.signal?.removeEventListener('abort', cancel)
          if (code && signedOut && (!out.error || out.error === 'Claude Code could not answer')) out.error = 'Claude Code signed out'
          if (code !== 0 || out.text === null) out.error ??= 'no answer from Claude Code'
          if (out.error) out.text = null
          resolve()
        })
        child.stdin.end(req.message)
      })
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
    out.quota = out.error?.startsWith('Claude Code usage limit') ?? false
    if (out.error === 'Claude Code signed out') out.unavailable = 'signed_out'
    if (out.error?.includes('not installed')) out.unavailable = 'not_installed'
    out.latency_ms = Math.round(performance.now() - start)
    return out
  }
}
