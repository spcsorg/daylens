import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

const secret = () => randomBytes(32).toString('base64url')

/** A temporary loopback port returns only a single-use code. The verifier never goes through the browser. */
export async function browserSignIn(origin: string, open: (url: string) => Promise<void>, signal: AbortSignal) {
  signal.throwIfAborted()
  const state = secret()
  const verifier = secret()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const reply = Promise.withResolvers<string>()
  let port: string
  const listener = createServer((request, response) => {
    const url = URL.parse(request.url ?? '', 'http://127.0.0.1')
    const code = url?.searchParams.get('code')
    if (request.method !== 'GET' || request.headers.host !== '127.0.0.1:' + port ||
        url?.pathname !== '/sign-in' || url.searchParams.get('state') !== state || !code || !/^[\w-]{43}$/.test(code)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      Connection: 'close',
    })
    response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Daylens</title>
      <style>body{font:17px system-ui;color:#122b47;background:#f1f5fa;margin:18vh auto;padding:24px;max-width:440px}
      h1{font-size:28px;letter-spacing:-.025em}p{line-height:1.55;color:#405a74}</style>
      <h1>Return to Daylens</h1><p>You can close this tab. If the app didn’t come to the front, open Daylens Enterprise to finish signing in.</p></html>`)
    reply.resolve(code)
  })
  const cancel = () => reply.reject(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  listener.once('error', reply.reject)
  try {
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address()
      if (!address || typeof address === 'string' || signal.aborted) return cancel()
      port = String(address.port)
      const params = new URLSearchParams({ port, challenge, state })
      open(origin + '/sign-in/desktop?' + params).catch(reply.reject)
    })
    return { code: await reply.promise, verifier }
  } finally {
    signal.removeEventListener('abort', cancel)
    listener.close()
  }
}
