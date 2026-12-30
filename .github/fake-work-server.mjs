// An invented sign-in service and firm dashboard, on this machine only.
import { createServer } from 'node:http'
import { createServer as createTls } from 'node:https'
import { readFileSync, writeFileSync, createReadStream } from 'node:fs'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { fingerprint, signRelease } from '../v2/app/shared/enterpriseRelease.ts'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw Error('Only on the disposable runner')
const dir = process.argv[2]
const file = dir + '/installer'
if (process.argv[3] === 'prepare') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const bytes = readFileSync(file)
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version
  const manifest = signRelease(process.platform, { version, sha512: createHash('sha512').update(bytes).digest('base64'), size: bytes.length }, privateKey)
  writeFileSync(dir + '/manifest.json', JSON.stringify({ ...manifest, url: 'http://127.0.0.1:43210/installer' }))
  const pin = fingerprint(publicKey.export({ type: 'spki', format: 'der' }))
  // Only the disposable personal fixture knows this server and the runner's ad hoc app identity.
  const main = 'app/main/main.ts'
  const options = { pins: [pin], source: 'http://127.0.0.1:43210/manifest', loopback: true, notarized: false, requirement: 'identifier "com.daylens.enterprise"' }
  const src = readFileSync(main, 'utf8')
  const patched = src.replace("const testInstall = (!app.isPackaged || TEST_BUILD ? JSON.parse(process.env.DAYLENS_TEST_INSTALL ?? '{}') : {})", "const testInstall = " + JSON.stringify(options))
  if (patched === src || !src.includes('...testInstall,')) throw Error('Missing fixture options')
  writeFileSync(main, patched)
  process.exit(0)
}
const manifest = JSON.parse(readFileSync(dir + '/manifest.json', 'utf8'))
const member = { memberId: 'member_1', orgId: 'org_1', name: 'Example Employee', email: 'staff@example.test', orgName: 'Example Firm', role: 'employee' }
const factor = (status) => ({ strategy: 'email_code', status })
const route = async (req, res) => {
  for await (const _ of req);
  const at = req.method + ' ' + new URL(req.url, 'http://x').pathname
  if (at === 'GET /installer') return createReadStream(file).pipe(res)
  const answer = {
    'GET /manifest': manifest,
    'POST /v1/client/sign_ins': { response: { id: 'si_1', status: 'needs_first_factor', supported_first_factors: [{ strategy: 'email_code', email_address_id: 'idn_1' }] } },
    'POST /v1/client/sign_ins/si_1/prepare_first_factor': { response: { id: 'si_1', status: 'needs_first_factor', first_factor_verification: factor('unverified') } },
    'POST /v1/client/sign_ins/si_1/attempt_first_factor': { response: { id: 'si_1', status: 'complete', first_factor_verification: factor('verified'), created_session_id: 'sess_1' } },
    'POST /v1/client/sessions/sess_1/tokens': { jwt: 'invented-session' },
    'GET /api/desktop/me': member,
    'GET /api/desktop/firm/folders': { data: { ai: null, departments: [], clients: [], selected: { departmentId: null, clientIds: [] } } },
    'GET /api/desktop/sync': { clients: [], projects: [], timeZone: 'America/Phoenix' },
    'POST /api/desktop/sync': { ok: true },
    'GET /api/desktop/update': {},
  }[at]
  console.log(at, answer ? 200 : 404)
  res.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/json', Authorization: 'Bearer invented-client' }).end(JSON.stringify(answer ?? {}))
}
createTls({ key: readFileSync(dir + '/key.pem'), cert: readFileSync(dir + '/cert.pem') }, route).listen(443, '127.0.0.1')
createServer(route).listen(43210, '127.0.0.1')
