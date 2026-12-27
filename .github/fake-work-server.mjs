// An invented sign-in service and firm dashboard, on this machine only.
import { createServer } from 'node:http'
import { createServer as createTls } from 'node:https'
import { readFileSync } from 'node:fs'
const member = { memberId: 'member_1', orgId: 'org_1', name: 'Example Employee', email: 'staff@example.test', orgName: 'Example Firm', role: 'employee' }
const factor = (status) => ({ strategy: 'email_code', status })
const route = async (req, res) => {
  for await (const _ of req);
  const at = req.method + ' ' + new URL(req.url, 'http://x').pathname
  const answer = {
    'POST /v1/client/sign_ins': { response: { id: 'si_1', status: 'needs_first_factor', supported_first_factors: [{ strategy: 'email_code', email_address_id: 'idn_1' }] } },
    'POST /v1/client/sign_ins/si_1/prepare_first_factor': { response: { id: 'si_1', status: 'needs_first_factor', first_factor_verification: factor('unverified') } },
    'POST /v1/client/sign_ins/si_1/attempt_first_factor': { response: { id: 'si_1', status: 'complete', first_factor_verification: factor('verified'), created_session_id: 'sess_1' } },
    'POST /v1/client/sessions/sess_1/tokens': { jwt: 'invented-session' },
    'GET /api/desktop/me': member,
    'GET /api/desktop/sync': { clients: [], projects: [], timeZone: 'America/Phoenix' },
    'POST /api/desktop/sync': { ok: true },
    'GET /api/desktop/update': {},
  }[at]
  console.log(at, answer ? 200 : 404)
  res.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/json', Authorization: 'Bearer invented-client' }).end(JSON.stringify(answer ?? {}))
}
const dir = process.argv[2]
createTls({ key: readFileSync(dir + '/key.pem'), cert: readFileSync(dir + '/cert.pem') }, route).listen(443, '127.0.0.1')
createServer(route).listen(43210, '127.0.0.1')
