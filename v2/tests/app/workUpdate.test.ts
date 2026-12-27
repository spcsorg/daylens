import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { createWorkEmail, WorkEmailError } from '../../app/main/workEmail.ts'

registerHooks({
  resolve: (s, ctx, next) => s === 'electron' ? { url: 'fake:electron', shortCircuit: true } : next(s, ctx),
  load: (url, ctx, next) => url === 'fake:electron'
    ? { format: 'module', source: `export const app = { getVersion: () => '2.0.0-beta.3' }, dialog = {}, BrowserWindow = {}, autoUpdater = {}`, shortCircuit: true }
    : next(url, ctx),
})
Object.defineProperty(process, 'resourcesPath', { value: '/example/resources' })
const { workFeed } = await import('../../app/main/updates.ts')

const release = { version: '2.0.0-beta.4', sha512: 'A'.repeat(86) + '==', size: 118 }
const url = 'https://installers.storage.example.com/daylens-enterprise/Daylens-Enterprise-2.0.0-beta.4.exe?X-Amz-Signature=1'
const member = { memberId: 'member_1', orgId: 'org_1', name: 'Example Employee', email: 'staff@example.com', role: 'employee' as const, orgName: 'Example' }

function auth(answer: () => Response, server = 'https://work.example.com') {
  const issuer = 'https://clerk.example.com'
  let saved = JSON.stringify({ token: 'client-1', session: 'sess_1', issuer, me: server + '/api/desktop/me' })
  const asked: string[] = []
  let minted = 0
  const client = createWorkEmail({
    publishableKey: 'pk_test_' + Buffer.from('clerk.example.com$').toString('base64url'), server,
    vault: { load: () => saved, save: (value: string) => { saved = value }, clear: () => {} },
    fetch: async (input, init) => {
      const request = new Request(input, init)
      const { pathname } = new URL(request.url)
      asked.push(pathname)
      if (pathname.endsWith('/tokens')) {
        assert.equal(request.headers.get('authorization'), `Bearer client-${++minted}`, 'each token request uses the newest client token')
        return Response.json({ jwt: 'short-lived' }, { headers: { Authorization: `client-${minted + 1}` } })
      }
      if (pathname === '/api/desktop/me') return Response.json(member)
      if (pathname === '/api/desktop/sync') return Response.json({ clients: [], projects: [], timeZone: 'Africa/Kigali' })
      assert.equal(request.headers.get('authorization'), 'Bearer short-lived')
      return answer()
    },
  })
  return { client, asked }
}

test('the dashboard names the newest version, and only a whole answer is believed', async () => {
  const latest = (answer: object, status = 200) => auth(() => Response.json(answer, { status })).client.latest(member)
  assert.deepEqual(await latest({ ...release, url }), { ...release, url })
  assert.equal(await latest({}), null)
  for (const wrong of [{ sha512: '' }, { size: 0 }, { version: 'newest' }, { url: 'http://installers.example.com/app.exe' }, { url: 'app.exe' }]) {
    await assert.rejects(latest({ ...release, url, ...wrong }), WorkEmailError, JSON.stringify(wrong))
  }
  await assert.rejects(latest({ error: 'denied' }, 403), (err) => err instanceof WorkEmailError && err.code === 'denied')
})

test('asking for an update while work is sent uses one saved sign-in at a time', async () => {
  const { client } = auth(() => Response.json({}))
  await Promise.all([client.latest(member), client.sync(member).config(new AbortController().signal), client.latest(member)])
})

test('the updater is handed the dashboard’s file, and its own version when there is none', async () => {
  class Provider { runtime: unknown; constructor(runtime: unknown) { this.runtime = runtime } }
  const feed = (latest: Parameters<typeof workFeed>[1]) => new (workFeed(Provider as never, latest) as unknown as new (...args: unknown[]) => { runtime: unknown; getLatestVersion(): Promise<never>; resolveFiles(info: unknown): { url: URL; info: { sha512: string } }[] })({}, {}, 'runtime')
  const found = feed(async () => ({ ...release, url }))
  assert.equal(found.runtime, 'runtime')
  const info = await found.getLatestVersion() as { version: string }
  assert.equal(info.version, '2.0.0-beta.4')
  const [file] = found.resolveFiles(info)
  assert.equal(file!.url.href, url)
  assert.equal(file!.info.sha512, release.sha512)
  assert.equal((await feed(async () => null).getLatestVersion() as { version: string }).version, '2.0.0-beta.3')
})
