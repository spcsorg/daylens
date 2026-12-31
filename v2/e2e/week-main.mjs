import { safeStorage } from 'electron'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.env.DAYLENS_TEST_WORK_ACCOUNT !== '1') throw Error('Fixture only')
const request = globalThis.fetch
globalThis.offline = process.env.PRACTICE_OFFLINE === 'yes'
globalThis.practice = async (input, init) => {
  if (globalThis.offline) throw Error('Offline')
  const url = new URL(input)
  if (url.origin === 'https://clerk.example.com' && url.pathname.endsWith('/tokens')) return Response.json({ jwt: 'fixture-session-token' })
  if (url.origin !== 'https://work.example.com') throw Error('Not the practice firm')
  if (url.pathname === '/api/desktop/me') return Response.json(JSON.parse(process.env.PRACTICE_MEMBER))
  const target = 'http://127.0.0.1:3258' + url.pathname + url.search
  return request(target, { method: init.method, body: init.body, redirect: 'error', signal: init.signal })
}
safeStorage.isEncryptionAvailable = () => true
safeStorage.encryptString = value => Buffer.from(value).reverse()
safeStorage.decryptString = value => Buffer.from(value).reverse().toString()
globalThis.fetch = globalThis.practice
const base = process.env.PRACTICE_BETA === '3' ? 'earlier/v2' : 'v2'
await import(pathToFileURL(join(process.env.GITHUB_WORKSPACE, base, 'app/main/main.ts')).href)
