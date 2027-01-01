import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createWorkEmail, WorkEmailError, type WorkMember } from '../../app/main/workEmail.ts'
import { startWorkSync } from '../../app/main/workSync.ts'
import type { SyncRequest } from '../../app/reader/sync.ts'
import type { SyncBlock, SyncPayload } from '../../app/shared/desktopSync.ts'
import type { WorkSyncStatus } from '../../app/shared/types.ts'

const catalog = { clients: [], projects: [], timeZone: 'UTC' }
const deviceId = '81818181-1111-4111-8111-919191919191'
const block: SyncBlock = {
  id: 'test', revision: 2, deleted: true, startMs: 1, endMs: 2, kind: 'work', app: null,
  label: null, summary: null, clientId: null, projectId: null, confidence: null, attribution: null,
}

test('offline edits stay queued, a stale assignment forces a rescan, and only confirmed revisions are acknowledged', async (t) => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const reads: SyncRequest[] = []
  const states: WorkSyncStatus[] = []
  const uploads: SyncPayload[] = []
  let attempts = 0
  let pending = [block]
  const sync = startWorkSync({
    appVersion: '1.0',
    status: value => states.push(value),
    async config() {
      if (++attempts === 1) throw new WorkEmailError('network')
      return catalog
    },
    async read(msg) {
      reads.push(msg)
      if (msg.type === 'sync-ack') pending = []
      return { type: 'sync-batch', deviceId, blocks: pending }
    },
    async upload(payload) {
      uploads.push(payload)
      if (uploads.length === 1) throw new WorkEmailError('network')
      if (uploads.length === 2) return { error: 'invalid_attribution' }
      return { ok: true }
    },
  })
  await setImmediate()
  assert.deepEqual(reads, [{ type: 'sync', config: null }])
  assert.deepEqual(states.at(-1), { state: 'offline', lastSyncMs: null })
  clock.tick(5_000)
  await setImmediate()
  assert.equal(uploads.length, 1)
  assert.equal(reads.length, 2)
  clock.tick(15_000)
  await setImmediate()
  assert.equal(attempts, 4)
  assert.deepEqual(reads.map(r => r.type), ['sync', 'sync', 'sync', 'sync-reject', 'sync', 'sync-ack'])
  assert.deepEqual(reads.at(-1), { type: 'sync-ack', blocks: [block] })
  assert.deepEqual(uploads.map(p => p.blocks), [[block], [block], [block]])
  assert.deepEqual(states.at(-1), { state: 'synced', lastSyncMs: 20_000 })
  clock.tick(15 * 60_000)
  await setImmediate()
  assert.deepEqual(uploads.map(p => p.blocks), [[block], [block], [block], []])
  sync.stop()
})

test('overlapping refreshes coalesce and stopping cancels the upload without acknowledging it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const gate = Promise.withResolvers<{ ok: true }>()
  const signals: AbortSignal[] = []
  const reads: SyncRequest[] = []
  const sync = startWorkSync({
    appVersion: '1.0', config: async () => catalog, status: () => {},
    async read(msg) {
      reads.push(msg)
      return { type: 'sync-batch', deviceId, blocks: [block] }
    },
    upload(_, signal) {
      signals.push(signal)
      return gate.promise
    },
  })
  await setImmediate()
  sync.refresh()
  sync.refresh()
  await setImmediate()
  assert.equal(signals.length, 1)
  sync.stop()
  assert.ok(signals[0]?.aborted)
  gate.resolve({ ok: true })
  await setImmediate()
  t.mock.timers.tick(3_600_000)
  await setImmediate()
  assert.equal(reads.length, 1)
})

test('sync reuses the resumed bearer, and a different member on refresh stops uploads', async (t) => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const member: WorkMember = { memberId: 'one', orgId: 'org', name: 'Test User', email: 'test@example.com', role: 'employee', orgName: 'Test' }
  const server = 'https://work.example.com'
  let saved = JSON.stringify({ issuer: 'https://clerk.example.com', me: server + '/api/desktop/me', token: 'native', session: 'sess' })
  const requests: Request[] = []
  const replies = [
    Response.json({ jwt: 'short' }, { headers: { Authorization: 'rotated' } }), Response.json(member),
    Response.json({ ...catalog, extra: 'private' }), Response.json({ ok: true }),
    Response.json({ jwt: 'other' }), Response.json({ ...member, memberId: 'two' }),
  ]
  const auth = createWorkEmail({
    publishableKey: 'pk_test_' + Buffer.from('clerk.example.com$').toString('base64url'), server,
    vault: { load: () => saved, save: value => { saved = value }, clear: () => { saved = '' } },
    async fetch(input, init) {
      requests.push(new Request(input, init))
      return replies.shift()!
    },
  })
  assert.deepEqual(await auth.resume(), member)
  const reads: SyncRequest[] = []
  const states: WorkSyncStatus[] = []
  const sync = startWorkSync({
    ...auth.sync(member), appVersion: '1.0', status: value => states.push(value),
    async read(msg) {
      reads.push(msg)
      return { type: 'sync-batch', deviceId, blocks: msg.type === 'sync' ? [block] : [] }
    },
  })
  await setImmediate()
  assert.deepEqual(reads[0], { type: 'sync', config: catalog })
  assert.deepEqual(requests.slice(2).map(r => r.method), ['GET', 'POST'])
  for (const r of requests.slice(2)) {
    assert.equal(r.url, server + '/api/desktop/sync')
    assert.equal(r.headers.get('authorization'), 'Bearer short')
    assert.equal(r.headers.get('x-daylens-org'), member.orgId)
    assert.equal(r.headers.get('x-daylens-member'), member.memberId)
  }
  assert.deepEqual((await requests[3]!.json() as SyncPayload).blocks, [block])
  clock.tick(15 * 60_000)
  await setImmediate()
  assert.equal(requests[4]?.headers.get('authorization'), 'Bearer rotated')
  assert.equal(states.at(-1)?.state, 'denied')
  sync.refresh()
  clock.tick(3_600_000)
  await setImmediate()
  assert.equal(requests.length, 6)
})

test('whoever asks for what changed to be sent hears once that has arrived, or that it hasn’t', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const gates: PromiseWithResolvers<{ ok: true }>[] = []
  const sync = startWorkSync({
    appVersion: '1.0', config: async () => catalog, status: () => {},
    read: async () => ({ type: 'sync-batch', deviceId, blocks: [] }),
    upload: () => (gates.push(Promise.withResolvers()), gates.at(-1)!.promise),
  })
  await setImmediate()
  let heard: boolean | undefined
  const asked = sync.refresh().then((arrived) => { heard = arrived })
  gates[0]!.resolve({ ok: true })
  await setImmediate()
  assert.equal(heard, undefined, 'the run already going may have read it too early')
  t.mock.timers.tick(0)
  await setImmediate()
  gates[1]!.resolve({ ok: true })
  await asked
  assert.equal(heard, true)
  const offline = sync.refresh()
  await setImmediate()
  gates[2]!.reject(new Error('offline'))
  assert.equal(await offline, false)
  const going = sync.refresh()
  await setImmediate()
  const asking = sync.refresh()
  gates[3]!.reject(new Error('offline'))
  assert.deepEqual(await Promise.all([going, asking]), [false, false], 'nobody waits for the next try')
  const stopped = sync.refresh()
  await setImmediate()
  sync.stop()
  gates[4]!.reject(new Error('stopped'))
  assert.equal(await stopped, false)
  assert.equal(await sync.refresh(), false)
})
