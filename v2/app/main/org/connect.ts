// Connecting a computer: OAuth 2.0 authorization code with PKCE over a loopback redirect (RFC 8252). The browser signs
// the person in with their work account and asks them to connect; the one-time code comes back to a listener on
// 127.0.0.1 that lives only as long as the sign-in.
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { OrgError, type Connected, type OrgClient } from './client.ts'

export interface ConnectOptions {
  client: OrgClient
  open(url: string): Promise<void>
  name: string
  platform: 'windows' | 'macos' | 'linux'
  appVersion: string
  signal: AbortSignal
  timeoutMs?: number
}

const base64url = (b: Buffer) => b.toString('base64url')

const PAGE = (heading: string, line: string) =>
  `<!doctype html><meta charset="utf-8"><title>Daylens</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:20vh auto;padding:0 1.5rem;color:#1c1f23"><h1 style="font-size:22px;font-weight:600">${heading}</h1><p>${line}</p></body>`

export async function connect(o: ConnectOptions): Promise<Connected> {
  const verifier = base64url(randomBytes(32))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  const state = base64url(randomBytes(16))
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`
  try {
    const code = await new Promise<string>((resolve, reject) => {
      const fail = (problem: 'cancelled' | 'timed_out' | 'not_in_org' | 'failed', message: string) => reject(new OrgError(problem, 0, problem, message))
      const timer = setTimeout(() => fail('timed_out', 'Signing in took too long.'), o.timeoutMs ?? 10 * 60_000)
      const abort = () => fail('cancelled', 'Signing in was cancelled.')
      o.signal.addEventListener('abort', abort, { once: true })
      const done = () => {
        clearTimeout(timer)
        o.signal.removeEventListener('abort', abort)
      }
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', redirect)
        // Anything but the callback for this sign-in, such as a page probing the port, is turned away without ending it.
        if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
          res.writeHead(404).end()
          return
        }
        const error = url.searchParams.get('error')
        const got = url.searchParams.get('code')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(error || !got ? PAGE('Daylens didn’t connect', 'Go back to Daylens to see why or to try again. You can close this tab.') : PAGE('Back to Daylens', 'This computer is connecting. You can close this tab.'))
        done()
        if (error === 'access_denied') fail('cancelled', 'Signing in was cancelled.')
        else if (error === 'not_in_org') fail('not_in_org', 'This account isn’t part of a firm that uses Daylens.')
        else if (error || !got) fail('failed', 'Signing in didn’t finish.')
        else resolve(got)
      })
      const q = new URLSearchParams({ redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state, device_name: o.name, platform: o.platform, app_version: o.appVersion })
      o.open(`${o.client.base}/connect?${q}`).catch(() => {
        done()
        fail('failed', 'Daylens couldn’t open your browser.')
      })
    })
    return await o.client.exchange({ code, code_verifier: verifier, redirect_uri: redirect })
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
