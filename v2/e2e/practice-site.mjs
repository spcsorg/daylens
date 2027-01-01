// A whole practice firm on a hosted runner: Postgres, a new Clerk test instance, Daylens Dashboard and a private bucket.
// Nothing here is a stand-in for sign-in: Clerk sends no mail to +clerk_test addresses and takes 424242 as their code.
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const env = process.env
if (env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'win32') throw Error('Hosted runner only')
const temp = env.RUNNER_TEMP
const web = resolve('site/v2/web')
const at = name => name + '+clerk_test@hillgate.example.com'
const firm = {
  name: 'Hillgate Partners', domains: ['hillgate.example.com'], timeZone: 'Africa/Kigali',
  owner: { name: 'Paula Nash', email: at('paula') },
  departments: ['Accounting', 'Tax'],
  clients: [
    { name: 'Hillgate', billable: false, projects: ['Internal'] },
    { name: 'Lakeside Breweries', departments: ['Accounting'], projects: ['Monthly bookkeeping', 'Year-end audit'] },
    { name: 'Orchard Hotels', departments: ['Accounting'], projects: ['Payroll'] },
    // No work names this client. It makes the list long enough to have a search.
    { name: 'Meadow Ceramics', departments: ['Accounting'], projects: ['Annual accounts', 'VAT returns', 'Stock count', 'Management accounts', 'Company secretarial', 'Grant reporting', 'Budget review'] },
  ],
  people: [
    { name: 'Eric Gray', email: at('eric'), role: 'approver', department: 'Accounting', reportsTo: at('paula') },
    { name: 'Aline Hill', email: at('aline'), department: 'Accounting', reportsTo: at('eric') },
  ],
  projectAssignments: [
    { client: 'Lakeside Breweries', project: 'Monthly bookkeeping', assignedPeople: [at('aline'), at('eric')] },
    { client: 'Orchard Hotels', project: 'Payroll', assignedPeople: [at('aline'), at('eric')] },
  ],
}
const say = line => console.log(new Date().toISOString().slice(11, 19) + ' ' + line)
const mask = value => console.log('::add-mask::' + value)
const wait = async (what, ready, seconds = 90) => {
  for (let i = 0; i < seconds; i++) {
    if (await ready().catch(() => false)) return
    await new Promise(done => setTimeout(done, 1000))
  }
  throw Error(what + ' did not start')
}
const detached = (name, file, args, more = {}) => {
  const log = openSync(join(temp, name + '.log'), 'a')
  spawn(file, args, { detached: true, windowsHide: true, stdio: ['ignore', log, log], ...more }).unref()
}

const pg = name => join(resolve('pgsql/bin'), name + '.exe')
const data = join(temp, 'practice-data')
execFileSync(pg('initdb'), ['-D', data, '-U', 'fixture', '--encoding=UTF8', '--locale=C', '--auth=trust'], { stdio: 'ignore' })
execFileSync(pg('pg_ctl'), ['-D', data, '-l', join(temp, 'postgres.log'), '-o', '-h 127.0.0.1 -p 55437', '-w', 'start'], { stdio: 'ignore' })
execFileSync(pg('createdb'), ['-h', '127.0.0.1', '-p', '55437', '-U', 'fixture', 'practice'], { stdio: 'inherit' })
say('Postgres is up')

const { createClerkClient } = createRequire(join(web, 'package.json'))('@clerk/backend')
const instance = await createClerkClient({ telemetry: { disabled: true } }).__experimental_accountlessApplications.createAccountlessApplication()
const { publishableKey, secretKey } = instance
for (const value of [secretKey, publishableKey, instance.claimUrl, instance.apiKeysUrl, Buffer.from(publishableKey.split('_')[2], 'base64').toString().replace('$', '')]) if (value) mask(value)
const patched = await fetch('https://api.clerk.com/v1/instance', {
  method: 'PATCH', headers: { Authorization: 'Bearer ' + secretKey, 'Content-Type': 'application/json' },
  body: JSON.stringify({ allowed_origins: ['daylens://app'], test_mode: true }),
})
if (!patched.ok) throw Error('Clerk refused the test settings: ' + patched.status)
say('A new Clerk test instance is ready')

const site = {
  DATABASE_URL: 'postgres://fixture@127.0.0.1:55437/practice',
  DAYLENS_WEB_URL: 'http://localhost:3000',
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: publishableKey,
  CLERK_SECRET_KEY: secretKey,
}
const file = join(temp, 'practice-firm.json')
writeFileSync(file, JSON.stringify(firm))
const script = (name, args, more = []) => execFileSync(process.execPath, [...more, '--import', 'tsx', 'scripts/' + name, ...args], { cwd: web, env: { ...env, ...site }, stdio: 'inherit' })
script('migrate.ts', [])
script('set-up-firm.ts', ['--file', file, '--apply'], ['--conditions=react-server'])
script('finish-setup.ts', ['--name', firm.name, '--apply'])

const bucket = { INSTALLER_BUCKET_ENDPOINT: 'http://localhost:3271', INSTALLER_BUCKET: 'updates', INSTALLER_BUCKET_REGION: 'auto', INSTALLER_BUCKET_KEY_ID: 'practice', INSTALLER_BUCKET_SECRET: 'practice' }
appendFileSync(join(env.SystemRoot, 'System32/drivers/etc/hosts'), '\r\n127.0.0.1 updates.localhost\r\n')
appendFileSync(env.GITHUB_ENV, Object.entries(bucket).map(([k, v]) => k + '=' + v + '\n').join(''))
detached('bucket', process.execPath, [resolve('v2/e2e/practice-bucket.mjs')])
await wait('The bucket', async () => (await fetch('http://updates.localhost:3271/')).status === 404)

const settings = join(env.LOCALAPPDATA, 'Daylens Dashboard')
mkdirSync(settings, { recursive: true })
writeFileSync(join(settings, '.env'), Object.entries(site).map(([k, v]) => k + '=' + v + '\n').join(''))
detached('dashboard', resolve('dashboard/node.exe'), [resolve('dashboard/start.cjs'), '--no-open'], { env: { ...env, ...bucket } })
await wait('Daylens Dashboard', async () => (await fetch('http://localhost:3000/sign-in')).ok, 120)
say('Daylens Dashboard answers on localhost:3000')
