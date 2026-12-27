// Clerk Frontend API 2026-08-20. The native client token stays in main. Only Daylens receives a session JWT.
import type { KeyStore } from '../../retrieval/apiKey.ts'
import type { SyncConfig, SyncPayload, TimesheetDue } from '../shared/desktopSync.ts'
import type { WorkUpdate } from './updates.ts'
import { workRelease } from '../shared/workRelease.ts'
import { workPages, workServer, type WorkMember, type WorkPage } from '../shared/onboarding.ts'

export type { WorkMember }
type Reason = 'wrong' | 'expired' | 'network' | 'denied' | 'storage' | 'removed'

export class WorkEmailError extends Error {
  readonly code: Reason
  constructor(code: Reason) {
    super(code)
    this.code = code
  }
}

interface SignIn {
  id: string
  status: string
  supported_first_factors?: { strategy: string; email_address_id?: string }[]
  first_factor_verification?: { strategy: string; status: string }
  created_session_id?: string
}

// `member`: who the server last said this is, without their email, so the app can open before it is asked again.
type Session = { token: string; session: string; member?: WorkMember }
type Options = { publishableKey: string; server: string; vault: KeyStore; fetch?: typeof fetch }
type Call = { body?: string | URLSearchParams; headers?: Record<string, string>; signal?: AbortSignal; rotate?: (token: string) => void; removed?: boolean }

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new WorkEmailError('denied')
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function memberOf({ memberId, orgId, name, email, role, orgName }: WorkMember): WorkMember {
  requireValid([memberId, orgId, name, email, orgName].every(text) && ['owner', 'admin', 'employee', 'approver'].includes(role))
  return { memberId, orgId, name, email, role, orgName }
}

export function createWorkEmail({ publishableKey, server, vault, fetch: request = fetch }: Options) {
  const key = /^pk_(?:live|test)_([a-zA-Z0-9_-]+={0,2})$/.exec(publishableKey)
  const host = Buffer.from(key?.[1] ?? '', 'base64url').toString()
  requireValid(/^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z0-9-]+\$$/.test(host))
  const issuer = 'https://' + host.slice(0, -1)
  const api = workServer(server, publishableKey)
  requireValid(api)
  const origin = api.origin
  const me = origin + '/api/desktop/me'
  const syncURL = origin + '/api/desktop/sync'
  const updateURL = origin + '/api/desktop/update?platform=' + process.platform
  let pending: { id: string; token: string; email: string } | null = null
  let firstSync: { orgId: string; memberId: string; jwt: string; minted: number } | undefined
  let generation = 0

  async function call<T>(url: string, token: string, { body, headers, signal, rotate, removed }: Call = {}): Promise<T> {
    try {
      const timeout = AbortSignal.timeout(12_000)
      const response = await request(url, {
        method: body ? 'POST' : 'GET',
        headers: { Origin: 'daylens://app', ...(token && { Authorization: 'Bearer ' + token }), ...headers },
        body, redirect: 'error', credentials: 'omit', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      const next = response.headers.get('Authorization')?.replace(/^Bearer /i, '')
      if (next) rotate?.(next)
      if (response.status >= 500 || response.status === 429) throw new WorkEmailError('network')
      const data = await response.json() as T & { error?: string; errors?: { code?: string }[] }
      if (!response.ok) {
        if (url === syncURL && body && response.status === 400 && data?.error === 'invalid_attribution') return data
        // A saved session that Clerk still honours but the server no longer matches to an active member was removed by the firm.
        if (removed && response.status === 403) throw new WorkEmailError('removed')
        const reason = data?.errors?.[0]?.code
        if (reason === 'form_code_incorrect') throw new WorkEmailError('wrong')
        if (reason === 'verification_expired') throw new WorkEmailError('expired')
        throw new WorkEmailError('denied')
      }
      requireValid(data && typeof data === 'object')
      return data
    } catch (e) {
      if (e instanceof WorkEmailError) throw e
      throw new WorkEmailError(e instanceof SyntaxError ? 'denied' : 'network')
    }
  }

  function clerk(client: { token: string }, path: string, fields: Record<string, string> = {}, signal?: AbortSignal) {
    const url = issuer + '/v1/client/' + path + '?_is_native=1&__clerk_api_version=2026-08-20'
    return call<{ response?: SignIn; jwt?: string }>(url, client.token, {
      body: new URLSearchParams(fields), signal, rotate: (token) => { client.token = token },
    })
  }

  function load(): Session | null {
    let raw: string | null
    try {
      raw = vault.load()
    } catch {
      throw new WorkEmailError('storage')
    }
    try {
      if (raw === null) return null
      const saved = JSON.parse(raw)
      requireValid(saved.issuer === issuer && saved.me === me && text(saved.token) && text(saved.session))
      return { token: saved.token, session: saved.session, member: saved.member }
    } catch {
      throw new WorkEmailError('denied')
    }
  }

  function clear() {
    try {
      vault.clear()
    } catch {
      throw new WorkEmailError('denied')
    }
  }

  async function authorize(client: Session, id: number, expected?: string | WorkMember, signal?: AbortSignal) {
    const minted = Date.now()
    const { jwt } = await clerk(client, 'sessions/' + encodeURIComponent(client.session) + '/tokens', {}, signal)
    requireValid(!signal?.aborted && id === generation && text(jwt))
    const member = memberOf(await call<WorkMember>(me, jwt, { signal, removed: expected === undefined }))
    requireValid(!signal?.aborted && id === generation)
    if (typeof expected === 'string') requireValid(member.email.toLowerCase() === expected.toLowerCase())
    // A saved session that has become someone else's is never saved as theirs: they sign in themselves.
    const known = typeof expected === 'object' ? expected : client.member
    if (known) requireValid(member.orgId === known.orgId && member.memberId === known.memberId)
    try {
      vault.save(JSON.stringify({ token: client.token, session: client.session, member: { ...member, email: undefined }, issuer, me }))
    } catch {
      throw new WorkEmailError('storage')
    }
    // Hand off only the sign-in or resume token. Each sync request still verifies membership on the server.
    if (typeof expected !== 'object') firstSync = { orgId: member.orgId, memberId: member.memberId, jwt, minted }
    return { member, jwt }
  }

  let turn: Promise<unknown> = Promise.resolve()
  /** A new token for the saved session. One at a time, because each can replace the saved client token. */
  function renew(id: number, expected: WorkMember, signal?: AbortSignal) {
    const next = turn.then(() => {
      const client = load()
      requireValid(client)
      return authorize(client, id, expected, signal)
    })
    turn = next.catch(() => {})
    return next
  }

  return {
    async send(email: string) {
      pending = null
      firstSync = undefined
      const id = ++generation
      requireValid(text(email) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
      const client = { token: '' }
      const { response: attempt } = await clerk(client, 'sign_ins', { identifier: email.trim() })
      requireValid(id === generation && client.token && attempt?.status === 'needs_first_factor' && text(attempt.id))
      const factors = attempt.supported_first_factors
      const factor = Array.isArray(factors) && factors.find((f) => f?.strategy === 'email_code')
      requireValid(factor && text(factor.email_address_id))
      const { response } = await clerk(client, 'sign_ins/' + encodeURIComponent(attempt.id) + '/prepare_first_factor', {
        strategy: 'email_code', email_address_id: factor.email_address_id,
      })
      const check = response?.first_factor_verification
      requireValid(id === generation && response?.id === attempt.id && response.status === 'needs_first_factor' && check?.strategy === 'email_code' && check.status === 'unverified')
      pending = { id: attempt.id, token: client.token, email: email.trim() }
    },

    async verify(code: string) {
      const attempt = pending
      if (!attempt) throw new WorkEmailError('expired')
      if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new WorkEmailError('wrong')
      pending = null
      const id = generation
      const path = 'sign_ins/' + encodeURIComponent(attempt.id) + '/attempt_first_factor'
      const { response } = await clerk(attempt, path, { strategy: 'email_code', code }).catch((e) => {
        if (id === generation && (e.code === 'wrong' || e.code === 'network')) pending = attempt
        throw e
      })
      const check = response?.first_factor_verification
      requireValid(id === generation && response?.id === attempt.id && response.status === 'complete' && check?.strategy === 'email_code' && check.status === 'verified' && text(response.created_session_id))
      return (await authorize({ token: attempt.token, session: response.created_session_id }, id, attempt.email)).member
    },

    /** Who the saved session was last verified as, at once and without the network, or null. `resume` still has to check it. */
    saved(): WorkMember | null {
      try {
        const member = load()?.member
        return member ? { ...memberOf({ ...member, email: member.name }), email: '' } : null
      } catch {
        return null
      }
    },

    async resume() {
      firstSync = undefined
      const id = generation
      const next = turn.then(async () => {
        const client = load()
        return client ? (await authorize(client, id)).member : null
      })
      turn = next.catch(() => {})
      try {
        return await next
      } catch (e) {
        if (id === generation && !(e instanceof WorkEmailError && (e.code === 'network' || e.code === 'storage'))) clear()
        throw e
      }
    },

    /** The newest Daylens the dashboard has, or null when it has none. */
    async latest(expected: WorkMember): Promise<WorkUpdate | null> {
      const { jwt } = await renew(generation, expected)
      const answer = await call<{ version?: string; url?: string }>(updateURL, jwt)
      if (answer.version === undefined) return null
      const release = workRelease(answer)
      const url = URL.parse(answer.url ?? '')
      requireValid(release && url?.protocol === api.protocol)
      return { ...release, url: url.href }
    },

    pageURL(role: WorkMember['role'], page: WorkPage) {
      return workPages(role).includes(page) ? origin + '/' + page : null
    },

    sync(expected: WorkMember, refreshed?: (member: WorkMember) => void, owed?: (timesheet: TimesheetDue | null) => void) {
      const id = generation
      const headers = { 'X-Daylens-Org': expected.orgId, 'X-Daylens-Member': expected.memberId }
      let token = firstSync?.orgId === expected.orgId && firstSync.memberId === expected.memberId ? firstSync.jwt : ''
      let minted = firstSync?.minted ?? 0
      firstSync = undefined
      async function send<T>(signal: AbortSignal, payload?: SyncPayload) {
        requireValid(!signal.aborted && id === generation)
        const now = Date.now()
        if (!token || now < minted || now - minted >= 30_000) {
          const { jwt, member } = await renew(id, expected, signal)
          if (!signal.aborted && id === generation) refreshed?.(member)
          token = jwt
          minted = now
        }
        requireValid(!signal.aborted && id === generation)
        return call<T>(syncURL, token, {
          signal, headers: payload ? { ...headers, 'Content-Type': 'application/json' } : headers,
          body: payload && JSON.stringify(payload),
        })
      }
      return {
        async config(signal: AbortSignal): Promise<SyncConfig> {
          const { clients, projects, timeZone, timesheet = null } = await send<SyncConfig & { timesheet?: TimesheetDue | null }>(signal)
          if (!Array.isArray(clients) || !Array.isArray(projects) || !text(timeZone)) throw new WorkEmailError('network')
          if (timesheet !== null && !(text(timesheet.weekStart) && Number.isSafeInteger(timesheet.dueMs))) throw new WorkEmailError('network')
          owed?.(timesheet)
          return { clients, projects, timeZone }
        },
        upload: (payload: SyncPayload, signal: AbortSignal) => send<{ ok: true } | { error: 'invalid_attribution' }>(signal, payload),
      }
    },

    async signOut() {
      generation++
      pending = null
      firstSync = undefined
      let client: Session | null
      try {
        client = load()
      } catch {
        client = null
      } finally {
        clear()
      }
      // Offline sign-out must still remove the local credential.
      if (client) await clerk(client, 'sessions/' + encodeURIComponent(client.session) + '/remove').catch(() => {})
    },
  }
}
