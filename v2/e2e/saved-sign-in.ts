// Starts Daylens with stand-ins for the OS keyring, the sign-in service and the firm's server, each answer as slow as a
// real one. DAYLENS_TEST_SERVER says what the server answers: a member, that the firm removed them, or nothing at all.
import { safeStorage } from 'electron'
import { member } from './member.ts'

safeStorage.isEncryptionAvailable = () => true
if (process.platform === 'linux') safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
safeStorage.encryptString = (value) => Buffer.from(value).reverse()
safeStorage.decryptString = (value) => Buffer.from(value).reverse().toString()

globalThis.fetch = async (input, init) => {
  const { pathname } = new URL(new Request(input, init).url)
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.DAYLENS_TEST_SERVER_MS)))
  if (process.env.DAYLENS_TEST_SERVER === 'offline') throw new Error('offline')
  if (pathname.endsWith('/tokens')) return Response.json({ jwt: 'fixture-session-token' })
  if (pathname === '/api/desktop/me') return process.env.DAYLENS_TEST_SERVER === 'removed' ? Response.json({}, { status: 403 }) : Response.json(member)
  if (pathname === '/api/desktop/sync') return Response.json({ ok: true, clients: [], projects: [], timeZone: 'America/Phoenix' })
  return Response.json({}, { status: 404 })
}
await import('../app/main/main.ts')
