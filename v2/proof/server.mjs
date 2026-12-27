// Stands in, on this computer only, for the sign-in service and the bucket, and puts the real dashboard behind HTTPS.
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { signedUrl } from '../app/shared/bucket.ts'

const DIR = process.env.PROOF_DIR, STORE = path.join(DIR, 'bucket')
const people = JSON.parse(readFileSync(path.join(DIR, 'people.json'), 'utf8')) // { key: { sub, email } }
const bucket = { endpoint: 'https://storage.daylens.test', name: 'installers', region: 'auto', keyId: 'proof-key', secret: 'proof-secret' }
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...createPublicKey(privateKey).export({ format: 'jwk' }), kid: 'ins_proof', use: 'sig', alg: 'RS256' }
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')
function mint(key, azp) {
  const now = Math.floor(Date.now() / 1000)
  const body = b64({ alg: 'RS256', typ: 'JWT', kid: 'ins_proof', cat: 'cl_B7d4PD111AAA' }) + '.' + b64({ azp, exp: now + 3600, iat: now, nbf: now - 10, iss: 'https://clerk.daylens.test', sid: 'sess_' + key, sub: people[key].sub })
  return body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')
}
const control = { mode: 'good', skewMs: 0 }
const log = (line) => appendFileSync(path.join(DIR, 'server.log'), `${new Date().toISOString()} ${line}\n`)
const read = async (req) => { const parts = []; for await (const p of req) parts.push(p); return Buffer.concat(parts) }
const json = (res, status, value, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value))

async function clerk(req, res, url) {
  const fields = new URLSearchParams((await read(req)).toString()), auth = { Authorization: 'Bearer client-token' }
  const factor = { strategy: 'email_code', email_address_id: 'idn_1' }
  if (url.pathname === '/v1/client/sign_ins') {
    const key = Object.keys(people).find((k) => people[k].email.toLowerCase() === fields.get('identifier')?.toLowerCase())
    if (!key) return json(res, 422, { errors: [{ code: 'form_identifier_not_found' }] })
    return json(res, 200, { response: { id: 'sia_' + key, status: 'needs_first_factor', supported_first_factors: [factor] } }, auth)
  }
  const [, id, step] = /^\/v1\/client\/sign_ins\/(sia_\w+)\/(\w+)$/.exec(url.pathname) ?? []
  const start = { id, status: 'needs_first_factor', supported_first_factors: [factor] }
  if (step === 'prepare_first_factor') return json(res, 200, { response: { ...start, first_factor_verification: { strategy: 'email_code', status: 'unverified' } } }, auth)
  if (step === 'attempt_first_factor') {
    if (fields.get('code') !== '424242') return json(res, 422, { errors: [{ code: 'form_code_incorrect' }] }, auth)
    return json(res, 200, { response: { ...start, status: 'complete', created_session_id: id.replace('sia_', 'sess_'), first_factor_verification: { strategy: 'email_code', status: 'verified' } } }, auth)
  }
  const [, key, what] = /^\/v1\/client\/sessions\/sess_(\w+)\/(\w+)$/.exec(url.pathname) ?? []
  if (what === 'tokens') return json(res, 200, { jwt: mint(key, 'daylens://app') }, auth)
  if (what === 'remove') return json(res, 200, {})
  json(res, 404, { errors: [] })
}

function clerkApi(req, res, url) {
  if (url.pathname === '/v1/jwks') return json(res, 200, { keys: [jwk] })
  const [, kind, id] = /^\/v1\/(sessions|users)\/(\w+)$/.exec(url.pathname) ?? []
  if (kind === 'sessions') {
    const key = id.replace('sess_', '')
    if (people[key]) return json(res, 200, { object: 'session', id, user_id: people[key].sub, client_id: 'client_1', status: 'active', last_active_at: Date.now(), expire_at: Date.now() + 1e8, abandon_at: Date.now() + 1e8, created_at: 1, updated_at: 1, actor: null })
  }
  const person = kind === 'users' && Object.values(people).find((p) => p.sub === id)
  if (person) return json(res, 200, { object: 'user', id, banned: false, locked: false, primary_email_address_id: 'idn_1', email_addresses: [{ id: 'idn_1', object: 'email_address', email_address: person.email, verification: { status: 'verified', strategy: 'email_code' }, linked_to: [] }], phone_numbers: [], web3_wallets: [], external_accounts: [], enterprise_accounts: [], public_metadata: {}, private_metadata: {}, unsafe_metadata: {}, created_at: 1, updated_at: 1 })
  json(res, 404, { errors: [{ code: 'resource_not_found', message: 'not found' }] })
}

async function storage(req, res, url) {
  const q = url.searchParams, time = q.get('X-Amz-Date') ?? '', key = decodeURIComponent(url.pathname.slice(1))
  const at = new Date(time.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z')), seconds = Number(q.get('X-Amz-Expires'))
  const filename = /filename="([^"]+)"/.exec(q.get('response-content-disposition') ?? '')?.[1]
  const good = !Number.isNaN(at.getTime()) && signedUrl(bucket, req.method, key, { seconds, at, filename }) === url.href
  if (!good || Date.now() + control.skewMs > at.getTime() + seconds * 1000) { log(`bucket 403 ${req.method} ${key} ${good ? 'expired' : 'unsigned'}`); return res.writeHead(403).end() }
  const file = path.join(STORE, key)
  if (req.method === 'PUT') { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, await read(req)); log(`bucket PUT ${key}`); return res.writeHead(200).end() }
  if (!existsSync(file)) return res.writeHead(404).end()
  const bytes = Buffer.from(readFileSync(file)), app = key.endsWith('.exe')
  if (app && control.mode === 'changed') bytes[bytes.length >> 1] ^= 1
  res.writeHead(200, { 'content-length': bytes.length, 'content-type': 'application/octet-stream', ...(filename && { 'content-disposition': q.get('response-content-disposition') }) })
  if (app && control.mode === 'cut') { log(`bucket cut ${key}`); return res.write(bytes.subarray(0, 4_000_000), () => setTimeout(() => res.destroy(), 500)) }
  res.end(bytes, () => log(`bucket GET ${key} ${app ? control.mode : ''}`))
}

function dashboard(req, res) {
  const up = http.request({ host: '127.0.0.1', port: 3000, method: req.method, path: req.url, headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-host': req.headers.host } }, (r) => { log(`dashboard ${r.statusCode} ${req.method} ${req.url}`); res.writeHead(r.statusCode, r.headers); r.pipe(res) })
  up.on('error', () => res.writeHead(502).end()); req.pipe(up)
}

https.createServer({ key: readFileSync(path.join(DIR, 'leaf.key')), cert: readFileSync(path.join(DIR, 'leaf.pem')) }, (req, res) => {
  const host = req.headers.host, url = new URL(req.url, 'https://' + host)
  const go = { 'work.daylens.test': dashboard, 'clerk.daylens.test': clerk, 'api.clerk.com': clerkApi, 'installers.storage.daylens.test': storage }[host]
  if (host !== 'work.daylens.test' && host !== 'installers.storage.daylens.test') log(`${host} ${req.method} ${url.pathname}`)
  if (!go) return res.writeHead(404).end()
  Promise.resolve(go(req, res, url)).catch((e) => { log('error ' + e.stack); if (!res.headersSent) res.writeHead(500).end() })
}).listen(443, '127.0.0.1', () => console.log('stand-ins ready'))

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname === '/mode') { Object.assign(control, JSON.parse((await read(req)).toString())); return json(res, 200, control) }
  if (url.pathname === '/cookie') return json(res, 200, { jwt: mint(url.searchParams.get('who'), 'https://work.daylens.test') })
  res.writeHead(404).end()
}).listen(9100, '127.0.0.1')
