// Starts Daylens with stand-ins for the OS keyring, the sign-in service and the firm's server, each answer as slow as a
// real one. DAYLENS_TEST_SERVER says what the server answers: a member, that the firm removed them, that it removes them
// once Daylens is open, that the sign-in is now someone else's, or nothing at all.
import { safeStorage } from 'electron'
import { member } from './member.ts'

safeStorage.isEncryptionAvailable = () => true
if (process.platform === 'linux') safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
safeStorage.encryptString = (value) => Buffer.from(value).reverse()
safeStorage.decryptString = (value) => Buffer.from(value).reverse().toString()

let asked = 0
function me() {
  const server = process.env.DAYLENS_TEST_SERVER
  if (server === 'removed' || (server === 'leaves' && asked++ > 0)) return Response.json({}, { status: 403 })
  return Response.json(server === 'other' ? { ...member, memberId: 'someone-else' } : member)
}

globalThis.fetch = async (input, init) => {
  const { pathname } = new URL(new Request(input, init).url)
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.DAYLENS_TEST_SERVER_MS)))
  if (process.env.DAYLENS_TEST_SERVER === 'offline') throw new Error('offline')
  if (pathname.endsWith('/tokens')) return Response.json({ jwt: 'fixture-session-token' })
  if (pathname === '/api/desktop/me') return me()
  if (pathname === '/api/desktop/sync' && process.env.DAYLENS_TEST_SERVER === 'leaves') return Response.json({ error: 'denied' }, { status: 403 })
  if (pathname === '/api/desktop/sync') return Response.json({ ok: true, clients: [], projects: [], timeZone: 'America/Phoenix' })
  return Response.json({}, { status: 404 })
}
await import('../app/main/main.ts')
