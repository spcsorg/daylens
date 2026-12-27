// Chat's calls to the firm's server. The reader works out what to ask; the main process alone holds the sign-in, so it
// makes the call and passes the answer back as it arrives.
import type { Post } from '../../retrieval/chatDaylens.ts'

type Up = { id: number; body: string } | { id: number; stop: true }
type Down = { id: number; status: number } | { id: number; part: Uint8Array } | { id: number; end: true } | { id: number; failed: true }

/** The part of Electron's MessagePortMain used here. */
export interface Port {
  postMessage(message: unknown): void
  on(event: 'message', fn: (e: { data: unknown }) => void): unknown
  on(event: 'close', fn: () => void): unknown
  start(): void
}

/** The reader's end. */
export function askOver(port: Port): Post {
  let last = 0
  const waiting = new Map<number, (m: Down) => void>()
  port.on('message', (e) => {
    const m = e.data as Down
    waiting.get(m.id)?.(m)
  })
  port.start()
  return (body, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason)
      const id = ++last
      let out: ReadableStreamDefaultController<Uint8Array> | undefined
      const settle = () => {
        waiting.delete(id)
        signal.removeEventListener('abort', stop)
      }
      const fail = (err: unknown) => {
        settle()
        if (out) out.error(err)
        else reject(err)
      }
      const stop = () => {
        port.postMessage({ id, stop: true } satisfies Up)
        fail(signal.reason)
      }
      signal.addEventListener('abort', stop, { once: true })
      waiting.set(id, (m) => {
        if ('status' in m) {
          const answer = new ReadableStream<Uint8Array>({
            start: (c) => void (out = c),
            cancel: () => {
              settle()
              port.postMessage({ id, stop: true } satisfies Up)
            },
          })
          resolve(new Response(answer, { status: m.status, headers: { 'Content-Type': m.status === 200 ? 'text/event-stream' : 'application/json' } }))
        } else if ('part' in m) out!.enqueue(m.part)
        else if ('end' in m) {
          settle()
          out!.close()
        } else fail(new TypeError('The connection was lost.'))
      })
      port.postMessage({ id, body } satisfies Up)
    })
}

/** The main process's end. `send` throws when the server can't be reached. */
export function answerOver(port: Port, send: Post): void {
  const running = new Map<number, AbortController>()
  const say = (m: Down) => port.postMessage(m)
  port.on('message', async (e) => {
    const m = e.data as Up
    if ('stop' in m) return running.get(m.id)?.abort()
    const { id, body } = m
    const stop = new AbortController()
    running.set(id, stop)
    try {
      const answer = await send(body, stop.signal)
      say({ id, status: answer.status })
      if (answer.body) for await (const part of answer.body as unknown as AsyncIterable<Uint8Array>) say({ id, part })
      say({ id, end: true })
    } catch {
      say({ id, failed: true })
    } finally {
      running.delete(id)
    }
  })
  // The reader has gone: nobody is left to hear it.
  port.on('close', () => running.forEach((r) => r.abort()))
  port.start()
}
