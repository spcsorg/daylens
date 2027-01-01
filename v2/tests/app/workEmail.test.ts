import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { createWorkEmail, WorkEmailError } from '../../app/main/workEmail.ts'
import { keyStore, type KeyStore } from '../../retrieval/apiKey.ts'
import type { WorkMember } from '../../app/shared/onboarding.ts'
import { tempDir } from '../support/tmp.ts'

const publishableKey = 'pk_test_' + Buffer.from('clerk.example.com$').toString('base64url')
const server = 'https://work.example.com'
const member = { memberId: 'member_1', orgId: 'org_1', name: 'Example Employee', email: 'staff@example.com', role: 'employee', orgName: 'Example' }
const factor = { strategy: 'email_code', email_address_id: 'idn_1' }
const start = { id: 'sia_1', status: 'needs_first_factor', supported_first_factors: [factor] }
const ready = { ...start, first_factor_verification: { strategy: 'email_code', status: 'unverified' } }
const complete = { ...start, status: 'complete', created_session_id: 'sess_1', first_factor_verification: { strategy: 'email_code', status: 'verified' } }

function signIn(response: unknown, token: string) {
  return Response.json({ response }, { headers: { Authorization: token } })
}

function fixture(custom?: KeyStore) {
  let saved: string | null = null
  const vault = custom ?? { load: () => saved, save: (value: string) => { saved = value }, clear: () => { saved = null } }
  const calls: Request[] = []
  const replies = [signIn(start, 'Bearer first'), signIn(ready, 'second')]
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(new Request(input, init))
    const reply = replies.shift()
    if (!reply) throw new Error('sensitive network details')
    return reply
  }
  const client = () => createWorkEmail({ publishableKey, server, vault, fetch: fetcher })
  return { client, vault, calls, replies }
}

const fails = (code: string) => (err: unknown) => err instanceof WorkEmailError && err.code === code && err.message === code

test('an address that isn’t a safe server is refused', () => {
  const { vault } = fixture()
  for (const invalid of ['http://work.example.com', 'https://user@work.example.com', 'file:///reports']) {
    assert.throws(() => createWorkEmail({ publishableKey, server: invalid, vault }), WorkEmailError)
  }
})

test('the firm’s pages share one token, name the member, and say what the server says', async () => {
  const { client, vault, calls, replies } = fixture()
  const auth = client()
  await auth.send(member.email)
  replies.push(signIn(complete, 'third'), Response.json({ jwt: 'session' }), Response.json(member))
  const who = await auth.verify('424242')
  calls.length = 0
  const { page: firm, chat } = auth.firm(who)
  replies.push(Response.json({ jwt: 'firm' }), Response.json(member), Response.json({ pages: ['my-week'] }), Response.json({ data: 1 }))
  assert.deepEqual(await Promise.all([firm(''), firm('/people?date=2031-03-03')]), [{ pages: ['my-week'] }, { data: 1 }])
  assert.deepEqual(calls.slice(-2).map((c) => [c.method, c.url]), [['GET', server + '/api/desktop/firm'], ['GET', server + '/api/desktop/firm/people?date=2031-03-03']])
  assert.equal(calls.length, 4)
  for (const c of calls.slice(-2)) assert.deepEqual(['Authorization', 'X-Daylens-Org', 'X-Daylens-Member'].map((h) => c.headers.get(h)), ['Bearer firm', 'org_1', 'member_1'])

  replies.push(Response.json({ data: {} }))
  await firm('/approve', { sheets: [] })
  assert.equal(calls.at(-1)!.method, 'POST')
  assert.equal(await calls.at(-1)!.text(), '{"sheets":[]}')

  const says = async (reply: Response, code: string, message = code) => {
    replies.push(reply)
    await assert.rejects(firm('/people'), (err) => err instanceof WorkEmailError && err.code === code && err.message === message)
  }
  await says(Response.json({ error: 'refused', message: 'This week changed.' }, { status: 400 }), 'refused', 'This week changed.')
  await says(Response.json({ error: 'refused', message: 'No access.' }, { status: 403 }), 'closed', 'No access.')
  await says(new Response('{"data":'), 'network')
  await says(new Response('<!doctype html>', { status: 404 }), 'missing')
  await says(Response.json({}, { status: 503 }), 'network')
  await says(Response.json({ error: 'denied' }, { status: 403 }), 'denied')
  replies.push(Response.json({ jwt: 'firm' }), Response.json(member))
  assert.ok(vault.load(), 'a page’s refusal never ends the sign-in')

  const signal = new AbortController().signal
  replies.push(new Response('streamed', { headers: { 'Content-Type': 'text/event-stream' } }))
  assert.equal(await (await chat('{"messages":[]}', signal)).text(), 'streamed')
  const asked = calls.at(-1)!
  assert.deepEqual([asked.method, asked.url, await asked.text()], ['POST', server + '/api/desktop/chat/v1/messages', '{"messages":[]}'])
  assert.deepEqual(['Origin', 'Authorization', 'X-Daylens-Org', 'X-Daylens-Member'].map((h) => asked.headers.get(h)), ['daylens://app', 'Bearer firm', 'org_1', 'member_1'])
  for (const status of [402, 403, 503]) {
    replies.push(Response.json({ error: 'off' }, { status }))
    assert.equal((await chat('{}', signal)).status, status)
  }
  replies.push(Response.json({ error: 'denied' }, { status: 403 }))
  await assert.rejects(chat('{}', signal), fails('denied'))

  replies.push(Response.json({}))
  await auth.signOut()
  await assert.rejects(firm('/people'), fails('denied'))
})

test('a rejected send never lends its expired sign-in to the next firm read', async () => {
  const { client, calls, replies } = fixture()
  const auth = client()
  await auth.send(member.email)
  replies.push(signIn(complete, 'third'), Response.json({ jwt: 'session' }), Response.json(member))
  const { page } = auth.firm(await auth.verify('424242'))
  replies.push(Response.json({ jwt: 'old' }), Response.json(member), new Response(null, { status: 401 }))
  await assert.rejects(page('/my-week', { submit: true }), fails('denied'))
  replies.push(Response.json({ jwt: 'new' }), Response.json(member), Response.json({ pages: ['my-week'] }))
  assert.deepEqual(await page(''), { pages: ['my-week'] })
  assert.equal(calls.at(-1)!.headers.get('Authorization'), 'Bearer new')
  assert.equal(calls.filter((c) => c.url.endsWith('/my-week')).length, 1)
})

test('email code uses the native client, rotates credentials and persists only after Daylens verifies membership', async () => {
  const { client, vault, calls, replies } = fixture()
  const auth = client()
  assert.equal(await auth.resume(), null)
  await auth.send(member.email)
  assert.equal(vault.load(), null)
  assert.equal(await calls[0]!.text(), 'identifier=staff%40example.com')
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await calls[1]!.text())), factor)
  replies.push(signIn(complete, 'Bearer third'), Response.json({ jwt: 'short-lived' }, { headers: { Authorization: 'fourth' } }), Response.json({ ...member, secret: 'private' }))
  assert.deepEqual(await auth.verify('123456'), member)
  assert.deepEqual(calls.map((r) => new URL(r.url).pathname), [
    '/v1/client/sign_ins', '/v1/client/sign_ins/sia_1/prepare_first_factor', '/v1/client/sign_ins/sia_1/attempt_first_factor',
    '/v1/client/sessions/sess_1/tokens', '/api/desktop/me',
  ])
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await calls[2]!.text())), { strategy: 'email_code', code: '123456' })
  assert.deepEqual(calls.map((r) => r.headers.get('authorization')), [null, 'Bearer first', 'Bearer second', 'Bearer third', 'Bearer short-lived'])
  for (const r of calls) {
    assert.equal(r.redirect, 'error')
    assert.equal(r.credentials, 'omit')
    assert.equal(r.headers.get('origin'), 'daylens://app')
    if (r.method === 'POST') {
      assert.equal(new URL(r.url).origin, 'https://clerk.example.com')
      assert.equal(new URL(r.url).searchParams.get('_is_native'), '1')
    } else assert.equal(r.url, server + '/api/desktop/me')
  }
  assert.match(vault.load()!, /fourth/)
  assert.doesNotMatch(vault.load()!, /123456|short-lived|staff@/)
  replies.push(Response.json({ jwt: 'fresh' }, { headers: { Authorization: 'fifth' } }), Response.json(member), Response.json({}))
  const reopened = client()
  assert.deepEqual(await reopened.resume(), member)
  await reopened.signOut()
  assert.deepEqual(calls.slice(5).map((r) => r.headers.get('authorization')), ['Bearer fourth', 'Bearer fresh', 'Bearer fifth'])
  assert.equal(new URL(calls.at(-1)!.url).pathname, '/v1/client/sessions/sess_1/remove')
  assert.equal(vault.load(), null)
})

test('the first sync takes the verified token once and keeps its original expiry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] })
  const { client, calls, replies } = fixture()
  const auth = client()
  const signal = new AbortController().signal
  const catalog = { clients: [], projects: [], timeZone: 'UTC', cleanHours: true }
  await auth.send(member.email)
  replies.push(signIn(complete, 'third'), Response.json({ jwt: 'initial' }), Response.json(member))
  const verified = await auth.verify('123456')
  t.mock.timers.tick(29_999)
  const sync = auth.sync(verified)
  replies.push(Response.json(catalog))
  assert.deepEqual(await sync.config(signal), catalog)
  assert.equal(calls.length, 6)
  assert.equal(calls.at(-1)!.headers.get('X-Daylens-Clean-Hours'), '1')
  assert.equal(calls.at(-1)!.headers.get('authorization'), 'Bearer initial')
  replies.push(Response.json({ jwt: 'restart' }), Response.json(member), Response.json(catalog))
  await auth.sync(verified).config(signal)
  assert.equal(calls.at(-1)!.headers.get('authorization'), 'Bearer restart')
  t.mock.timers.tick(1)
  replies.push(Response.json({ jwt: 'renewed' }), Response.json(member), Response.json(catalog))
  await sync.config(signal)
  assert.equal(calls.at(-1)!.headers.get('authorization'), 'Bearer renewed')
})

test('the sync read hands over the timesheet the person owes, apart from the catalog', async () => {
  const { client, replies } = fixture()
  const auth = client()
  const signal = new AbortController().signal
  const catalog = { clients: [], projects: [], timeZone: 'UTC' }
  await auth.send(member.email)
  replies.push(signIn(complete, 'third'), Response.json({ jwt: 'initial' }), Response.json(member))
  const owed: unknown[] = []
  const sync = auth.sync(await auth.verify('123456'), undefined, (timesheet) => owed.push(timesheet))
  const timesheet = { weekStart: '2031-03-17' }
  replies.push(Response.json({ ...catalog, timesheet }), Response.json(catalog), Response.json({ ...catalog, timesheet: { weekStart: 'last week' } }))
  assert.deepEqual(await sync.config(signal), catalog)
  assert.deepEqual(await sync.config(signal), catalog)
  await assert.rejects(sync.config(signal))
  assert.deepEqual(owed, [timesheet, null])
})

test('a resumed token cannot cross a membership, abort or sign-out', async () => {
  const { client, calls, replies } = fixture()
  const auth = client()
  const signal = new AbortController().signal
  await auth.send(member.email)
  replies.push(signIn(complete, 'third'), Response.json({ jwt: 'initial' }), Response.json(member))
  const verified = await auth.verify('123456')
  for (const mismatch of [{ orgId: 'other' }, { memberId: 'other' }]) {
    replies.push(Response.json({ jwt: 'resumed' }), Response.json(member))
    await auth.resume()
    replies.push(Response.json({ jwt: 'new' }), Response.json(member))
    await assert.rejects(auth.sync({ ...verified, ...mismatch }).config(signal), fails('denied'))
  }
  replies.push(Response.json({ jwt: 'resumed' }), Response.json(member), Response.json({}))
  await auth.resume()
  const sync = auth.sync(verified)
  await assert.rejects(sync.config(AbortSignal.abort()), fails('denied'))
  await auth.signOut()
  await assert.rejects(sync.config(signal), fails('denied'))
  assert.ok(!calls.some(r => r.url.endsWith('/sync')))
})

test('only six digits reach Clerk, wrong codes can be retried and expired codes require another email', async () => {
  const { client, replies, calls, vault } = fixture()
  const auth = client()
  await auth.send(member.email)
  await assert.rejects(auth.verify('12345x'), fails('wrong'))
  assert.equal(calls.length, 2)
  replies.push(Response.json({ errors: [{ code: 'form_code_incorrect' }] }, { status: 422, headers: { Authorization: 'rotated' } }))
  await assert.rejects(auth.verify('111111'), fails('wrong'))
  replies.push(Response.json({ errors: [{ code: 'verification_expired' }] }, { status: 422 }))
  await assert.rejects(auth.verify('222222'), fails('expired'))
  assert.equal(calls.at(-1)!.headers.get('authorization'), 'Bearer rotated')
  await assert.rejects(auth.verify('333333'), fails('expired'))
  assert.equal(calls.length, 4)
  assert.equal(vault.load(), null)
})

test('SSO, a second factor, incomplete verification and rejected membership never open a session', async () => {
  const { client, replies, calls } = fixture()
  replies[0] = signIn({ ...start, supported_first_factors: [{ strategy: 'enterprise_sso' }] }, 'first')
  await assert.rejects(client().send(member.email), fails('denied'))
  assert.equal(calls.length, 1)
  for (const response of [{ ...complete, status: 'needs_second_factor' }, { ...complete, first_factor_verification: null }, complete]) {
    const f = fixture()
    const auth = f.client()
    await auth.send(member.email)
    f.replies.push(signIn(response, 'third'), Response.json({ jwt: 'short-lived' }), Response.json({ error: 'private' }, { status: 403 }))
    await assert.rejects(auth.verify('123456'), fails('denied'))
    await assert.rejects(auth.verify('123456'), fails('expired'))
    assert.equal(f.vault.load(), null)
    assert.equal(f.calls.length, response === complete ? 5 : 3)
  }
})

test('offline errors do not expose network details and signing out invalidates a pending verification', async () => {
  const { client, replies, vault } = fixture()
  const auth = client()
  await auth.send(member.email)
  await assert.rejects(auth.verify('123456'), fails('network'))
  await auth.signOut()
  replies.push(signIn(start, 'first'), signIn(ready, 'second'), signIn(complete, 'third'), Response.json({ jwt: 'short-lived' }), Response.json(member))
  await auth.send(member.email)
  const pending = auth.verify('123456')
  await auth.signOut()
  await assert.rejects(pending, fails('denied'))
  assert.equal(vault.load(), null)
})

test('revoked membership clears saved credentials and network failure cannot prevent local sign-out', async () => {
  const { client, replies, vault } = fixture()
  const auth = client()
  await auth.send(member.email)
  replies.push(signIn(complete, 'third'), Response.json({ jwt: 'short-lived' }), Response.json(member))
  await auth.verify('123456')
  const saved = vault.load()!
  replies.push(Response.json({ jwt: 'fresh' }), Response.json({}, { status: 403 }))
  await assert.rejects(client().resume(), fails('removed'))
  assert.equal(vault.load(), null)
  vault.save(saved)
  await client().signOut()
  assert.equal(vault.load(), null)
})

test('a saved sign-in says who it was for without the network, with no email, until it is cleared', async () => {
  const { client, replies, calls, vault } = fixture()
  const auth = client()
  assert.equal(auth.saved(), null)
  await auth.send(member.email)
  replies.push(signIn(complete, 'third'), Response.json({ jwt: 'short-lived' }), Response.json(member))
  await auth.verify('123456')
  const asked = calls.length
  assert.deepEqual(client().saved(), { ...member, email: '' })
  assert.equal(calls.length, asked)
  const { member: _, ...older } = JSON.parse(vault.load()!)
  vault.save(JSON.stringify(older))
  assert.equal(client().saved(), null, 'an older sign-in is checked first')
  vault.save(JSON.stringify({ ...older, member: { ...member, role: 'king' } }))
  assert.equal(client().saved(), null)
  vault.save(JSON.stringify({ ...older, member, me: 'https://other.example/api/desktop/me' }))
  assert.equal(client().saved(), null, 'another server')
  vault.clear()
  assert.equal(client().saved(), null)
})

test('a saved session that has become another member is erased and never saved as theirs', async () => {
  for (const other of [{ memberId: 'member_2' }, { orgId: 'org_2' }]) {
    const { client, replies, vault } = fixture()
    const auth = client()
    await auth.send(member.email)
    replies.push(signIn(complete, 'third'), Response.json({ jwt: 'short-lived' }), Response.json(member))
    await auth.verify('123456')
    replies.push(Response.json({ jwt: 'fresh' }), Response.json({ ...member, ...other }))
    await assert.rejects(client().resume(), fails('denied'))
    assert.equal(vault.load(), null)
    assert.equal(client().saved(), null)
  }
})

test('a session that cannot be saved securely says so instead of refusing the work email', async () => {
  const cipher = (backend: string) => ({
    isEncryptionAvailable: () => backend !== 'basic_text',
    getSelectedStorageBackend: () => backend,
    encryptString: (plain: string) => Buffer.from(plain),
    decryptString: (encrypted: Buffer) => encrypted.toString(),
    decryptStringAsync: async (encrypted: Buffer) => ({ result: encrypted.toString() }),
  })
  const file = path.join(tempDir('daylens-work-'), 'work-session')
  const failing: KeyStore = { load: () => null, save: () => { throw new Error('Keychain locked') }, clear() {} }
  for (const vault of [keyStore(file, cipher('basic_text'), 'linux'), failing]) {
    const { client, replies } = fixture(vault)
    const auth = client()
    await auth.send(member.email)
    replies.push(signIn(complete, 'third'), Response.json({ jwt: 'short-lived' }), Response.json(member))
    await assert.rejects(auth.verify('123456'), fails('storage'))
    assert.equal(vault.load(), null)
  }
})

test('a saved session that secure storage cannot read right now is kept, and says so instead of ending the session', async () => {
  let backend = 'gnome_libsecret'
  const cipher = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => backend,
    encryptString: (plain: string) => Buffer.from(plain),
    decryptString: (encrypted: Buffer) => encrypted.toString(),
    decryptStringAsync: async (encrypted: Buffer) => ({ result: encrypted.toString() }),
  }
  const file = path.join(tempDir('daylens-work-'), 'work-session')
  const vault = keyStore(file, cipher, 'linux')
  const { client, replies } = fixture(vault)
  const auth = client()
  await auth.send(member.email)
  replies.push(signIn(complete, 'third'), Response.json({ jwt: 'short-lived' }), Response.json(member))
  const verified = await auth.verify('123456')

  backend = 'basic_text'
  await assert.rejects(client().resume(), fails('storage'))
  assert.ok(existsSync(file))
  await assert.rejects(client().sync(verified).config(new AbortController().signal), fails('storage'))
  assert.ok(existsSync(file))

  backend = 'gnome_libsecret'
  replies.push(Response.json({ jwt: 'fresh' }), Response.json(member))
  assert.deepEqual(await client().resume(), member)
})

test('a session the server no longer matches to a member reads as removed only when resuming, never for a new sign-in or a running sync', async () => {
  const { client, replies, vault } = fixture()
  const auth = client()
  await auth.send(member.email)
  replies.push(signIn(complete, 'third'), Response.json({ jwt: 'short-lived' }), Response.json(member))
  const verified = await auth.verify('123456')
  const saved = vault.load()!

  replies.push(Response.json({ jwt: 'fresh' }), Response.json({}, { status: 401 }))
  await assert.rejects(client().resume(), fails('denied'))

  vault.save(saved)
  replies.push(Response.json({ jwt: 'fresh' }), Response.json({}, { status: 403 }))
  await assert.rejects(client().sync(verified).config(new AbortController().signal), fails('denied'))

  const fresh = fixture()
  const next = fresh.client()
  await next.send(member.email)
  fresh.replies.push(signIn(complete, 'third'), Response.json({ jwt: 'short-lived' }), Response.json({}, { status: 403 }))
  await assert.rejects(next.verify('123456'), fails('denied'))
})

test('the browser receives only the challenge and the native session stays bound to the person who confirmed', async () => {
  for (const mismatch of [false, true]) {
    const { client, vault, calls, replies } = fixture()
    replies.splice(0, replies.length,
      Response.json({ ticket: 'fixture-ticket', memberId: member.memberId, orgId: member.orgId }),
      signIn({ status: 'complete', created_session_id: 'sess_1' }, 'Bearer first'),
      Response.json({ jwt: 'short-lived' }), Response.json(mismatch ? { ...member, memberId: 'different' } : member),
    )
    const opened = Promise.withResolvers<URL>()
    const login = client().browser(async (url) => opened.resolve(new URL(url)), AbortSignal.timeout(10_000))
    const { origin, pathname, searchParams } = await opened.promise
    assert.equal(origin + pathname, server + '/sign-in/desktop')
    assert.deepEqual([...searchParams.keys()].sort(), ['challenge', 'port', 'state'])
    const code = 'z'.repeat(43)
    const back = new URL('http://127.0.0.1:' + searchParams.get('port') + '/sign-in')
    back.searchParams.set('code', code)
    back.searchParams.set('state', searchParams.get('state')!)
    const done = mismatch ? assert.rejects(login, fails('denied')) : login.then((who) => assert.deepEqual(who, member))
    assert.equal((await fetch(back)).status, 200)
    await done
    const fields = new URLSearchParams(await calls[0]!.text())
    assert.equal(fields.get('code'), code)
    assert.equal(createHash('sha256').update(fields.get('verifier')!).digest('base64url'), searchParams.get('challenge'))
    assert.equal(calls[0]!.url, server + '/api/desktop/sign-in')
    assert.equal(calls[1]!.headers.get('authorization'), null)
    assert.equal(await calls[1]!.text(), 'strategy=ticket&ticket=fixture-ticket')
    assert.equal(calls.at(-1)!.url, server + '/api/desktop/me')
    if (mismatch) assert.equal(vault.load(), null)
    else assert.doesNotMatch(vault.load()!, /fixture-ticket|short-lived/)
  }
})

test('if the browser cannot open the person can still request an email code', async () => {
  const { client, calls } = fixture()
  const auth = client()
  await assert.rejects(auth.browser(async () => { throw new Error('no browser') }, new AbortController().signal), fails('browser'))
  assert.equal(calls.length, 0)
  await auth.send(member.email)
  assert.equal(calls.length, 2)
})
