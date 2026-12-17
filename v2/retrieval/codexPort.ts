import type { MessagePortMain } from 'electron'
import type { ApiRequest, CallResult } from '../engine/backends.ts'
import type { CodexServer } from './codex.ts'

type Request = { id: number; system?: string; schema?: Record<string, unknown>; message?: string; cancel?: boolean }
type Response = { id: number; ready?: boolean; delta?: string; result?: CallResult }

export function serveCodex(port: MessagePortMain, server: CodexServer): void {
  const jobs = new Map<number, { stop: AbortController; send: (s: string) => void }>()
  const cancel = (id: number) => {
    const job = jobs.get(id)
    job?.stop.abort()
    job?.send('')
  }
  port.on('close', () => { for (const id of jobs.keys()) cancel(id) })
  port.on('message', ({ data }: { data: Request }) => {
    const { id, system, schema, message } = data
    if (data.cancel) return cancel(id)
    if (message !== undefined) return jobs.get(id)?.send(message)
    const stop = new AbortController()
    const prompt = Promise.withResolvers<string>()
    jobs.set(id, { stop, send: prompt.resolve })
    const onText = (delta: string) => port.postMessage({ id, delta })
    void server.call({ system, schema, message: '', signal: stop.signal, onText }, () => {
      port.postMessage({ id, ready: true })
      return prompt.promise
    }).then((result) => {
      jobs.delete(id)
      if (!stop.signal.aborted) port.postMessage({ id, result })
    })
  })
  port.start()
}

export function codexClient(port: MessagePortMain) {
  let next = 0
  let closed = false
  const pending = new Map<number, (r?: Response) => void>()
  port.on('close', () => {
    closed = true
    for (const finish of pending.values()) finish()
  })
  port.on('message', ({ data }: { data: Response }) => pending.get(data.id)?.(data))
  port.start()
  return (req: ApiRequest) => new Promise<CallResult>((resolve, reject) => {
    if (closed) return reject(new Error('Codex disconnected'))
    req.signal?.throwIfAborted()
    const id = ++next
    const abort = () => {
      pending.delete(id)
      port.postMessage({ id, cancel: true })
      reject(req.signal?.reason)
    }
    req.signal?.addEventListener('abort', abort, { once: true })
    pending.set(id, (r) => {
      try {
        if (!r) throw new Error('Codex disconnected')
        if (r.ready) {
          req.beforeSend?.()
          return port.postMessage({ id, message: req.message })
        }
        if (r.delta !== undefined) return req.onText?.(r.delta)
        if (r.result) resolve(r.result)
      } catch (err) {
        if (!closed) port.postMessage({ id, cancel: true })
        reject(err)
      }
      req.signal?.removeEventListener('abort', abort)
      pending.delete(id)
    })
    port.postMessage({ id, system: req.system, schema: req.schema })
  })
}
