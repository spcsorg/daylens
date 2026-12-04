// The org API (v2/protocol/ORG.md) as calls that either return the answer or throw an OrgError naming what went wrong.
import type { Block, OrgMe, OrgProblem, Timesheet, TimesheetLine } from '../../shared/org.ts'

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>

export class OrgError extends Error {
  readonly problem: OrgProblem
  readonly status: number
  readonly code: string
  // Seconds, when the server asks to slow down.
  readonly retryAfter: number | null

  constructor(problem: OrgProblem, status: number, code: string, message: string, retryAfter: number | null = null) {
    super(message)
    this.problem = problem
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

export interface Connected {
  token: string
  deviceId: string
  org: { id: string; name: string; shortName: string }
  member: { id: string; name: string; email: string }
}

const TIMEOUT_MS = 30_000

export class OrgClient {
  readonly base: string
  private readonly fetch: Fetch
  private readonly token: () => string | null

  constructor(base: string, fetch: Fetch, token: () => string | null) {
    this.base = base.replace(/\/+$/, '')
    this.fetch = fetch
    this.token = token
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    const token = this.token()
    if (token) headers.authorization = `Bearer ${token}`
    let res: Awaited<ReturnType<Fetch>>
    try {
      res = await this.fetch(`${this.base}/api/org/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) })
    } catch {
      throw new OrgError('offline', 0, 'offline', 'Daylens can’t reach your firm.')
    }
    const text = await res.text().catch(() => '')
    if (res.status === 204) return undefined as T
    let json: unknown = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    if (res.status >= 200 && res.status < 300) return json as T
    const err = (json ?? {}) as { error?: string; message?: string; retryAfter?: number }
    const code = err.error ?? (res.status >= 500 ? 'unavailable' : 'failed')
    const retry = err.retryAfter ?? (Number(res.headers.get('retry-after')) || null)
    const problem: OrgProblem = code === 'signed_out' || res.status === 401 ? 'signed_out' : code === 'deactivated' ? 'deactivated' : code === 'not_in_org' ? 'not_in_org' : res.status >= 500 || res.status === 429 ? 'unavailable' : 'failed'
    throw new OrgError(problem, res.status, code, err.message ?? 'Your firm’s server refused that.', retry)
  }

  exchange(body: { code: string; code_verifier: string; redirect_uri: string }): Promise<Connected> {
    return this.call('POST', '/token', body)
  }

  signOut(): Promise<void> {
    return this.call('DELETE', '/device')
  }

  me(): Promise<OrgMe> {
    return this.call('GET', '/me')
  }

  heartbeat(body: { appVersion: string; platform: string; at: string }): Promise<void> {
    return this.call('POST', '/heartbeat', body)
  }

  blocks(blocks: Block[]): Promise<{ accepted: number; stale: number }> {
    return this.call('PUT', '/blocks', { blocks })
  }

  timesheet(weekStart: string): Promise<Timesheet> {
    return this.call('GET', `/timesheets/${weekStart}`)
  }

  saveTimesheet(weekStart: string, body: { version: number; lines: TimesheetLine[]; submit: boolean }): Promise<unknown> {
    return this.call('PUT', `/timesheets/${weekStart}`, body)
  }

  takeBack(weekStart: string, version: number): Promise<unknown> {
    return this.call('POST', `/timesheets/${weekStart}/take-back`, { version })
  }
}
