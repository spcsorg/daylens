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
    response.end(`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Return to Daylens Enterprise</title>
      <style>
        :root{color-scheme:light dark;--ink:#172d2c;--paper:#fafaf6;--muted:#506361;--accent:#146157}
        @media(prefers-color-scheme:dark){:root{--ink:#edf6f2;--paper:#172021;--muted:#b6c8c4;--accent:#97dfca}}
        body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--paper);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
        main{max-width:26em;text-align:center;padding:36px 24px}
        header{display:flex;align-items:center;justify-content:center;gap:10px;color:var(--accent);font-weight:600;font-size:15px}
        h1{font-size:clamp(25px,5vw,30px);line-height:1.2;letter-spacing:-.035em;margin:26px 0 12px}
        p{margin:0;color:var(--muted);text-wrap:pretty}
      </style>
      <main><header><svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
      <rect width="34" height="34" rx="10" fill="#c6e4e1"/>
      <circle cx="21" cy="12" r="6" fill="#fff1b8"/>
      <path d="M0 20Q10 12 21 19L34 15V24Q34 34 24 34H10Q0 34 0 24" fill="#76b2a5"/>
      <path d="M0 18Q17 25 34 21V24Q34 34 24 34H10Q0 34 0 24" fill="#246d65"/>
      </svg>Daylens Enterprise</header>
      <h1>You can close this tab</h1>
      <p>Daylens is finishing sign-in. If it doesn’t come to the front, open Daylens Enterprise to continue.</p></main></html>`)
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
