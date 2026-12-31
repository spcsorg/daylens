import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const env = process.env
assert(process.platform === 'win32' && env.CI === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted')
assert(env.GITHUB_REF === 'refs/heads/test/windows-week-walk' && env.GITHUB_RUN_ATTEMPT === '1')
assert(env.DAYLENS_LOCAL_DASHBOARD === '1' && env.VITE_DAYLENS_ENTERPRISE === '1')
assert(!env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && !env.DAYLENS_WEB_URL && !env.NEXT_PUBLIC_POSTHOG_KEY && !env.NEXT_PUBLIC_SENTRY_DSN)
assert(!existsSync(join(env.LOCALAPPDATA, 'Daylens Dashboard', 'desktop.json')))
const filename = 'Daylens-Enterprise-local-2.0.0-beta.4-win-x64.exe'
const file = resolve('later/v2/build/enterprise', filename)
const url = `http://127.0.0.1:3271/${filename}`
const member = createHash('sha256').update(JSON.stringify(['practice', 'employee'])).digest('hex')
const dir = join(env.APPDATA, 'Daylens V2 Shell Enterprise', 'members', member)
const prefs = join(dir, 'shell.json')
const dbFile = join(dir, 'daylens-v2.sqlite')
const manifest = join(env.RUNNER_TEMP, 'practice-hashes.json')
const hash = async path => {
  const digest = createHash('sha512')
  for await (const bytes of createReadStream(path)) digest.update(bytes)
  return digest.digest('base64')
}
function checkPackage(tree, version) {
  const require = createRequire(resolve(tree, 'v2/package.json'))
  const { extractFile } = require('@electron/asar')
  const archive = resolve(tree, 'v2/build/enterprise/win-unpacked/resources/app.asar')
  const pkg = JSON.parse(extractFile(archive, 'package.json').toString())
  assert(pkg.name === 'daylens-enterprise' && pkg.version === version && !pkg.daylensTestBuild)
  const config = JSON.parse(extractFile(archive, join('build', 'app', 'app', 'renderer', 'dist', 'enterprise.json')).toString())
  assert.deepEqual(config, { localDashboard: true })
}
function verifyRecord() {
  const db = new DatabaseSync(dbFile, { readOnly: true })
  try {
    assert.equal(db.prepare('pragma quick_check').get().quick_check, 'ok')
    assert.equal(db.prepare('select run from capture_runs').get().run, 'example-2026-12-18')
    assert(db.prepare("select count(*) as n from observations where title = 'Piano booking'").get().n > 0)
  } finally { db.close() }
  assert.deepEqual(JSON.parse(readFileSync(prefs, 'utf8')), { appearance: 'dark', onboarded: true, sawFirm: true })
}
const phase = process.argv[2]
if (phase === 'prepare') {
  checkPackage('later', '2.0.0-beta.4')
  const update = { version: '2.0.0-beta.4', sha512: await hash(file), size: statSync(file).size, url }
  const main = 'earlier/v2/app/main/main.ts'
  assert(!readFileSync(main, 'utf8').includes('DAYLENS_PRACTICE_UPDATE'))
  appendFileSync(main, `
if (process.env.DAYLENS_PRACTICE_UPDATE === '1' && process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.env.DAYLENS_LOCAL_DASHBOARD === '1' && app.isPackaged && mode === 'work' && app.getVersion() === '2.0.0-beta.3') {
  const practiceFile = (name: string) => path.join(process.env.RUNNER_TEMP!, 'practice-' + name)
  let offered = false
  let requested = false
  void app.whenReady().then(async () => {
    const fs = await import('node:fs')
    const restart = (route: 'button' | 'fixture') => {
      if (!offered || requested || quitting || work?.member || auth) return
      requested = true
      fs.writeFileSync(practiceFile('restart'), route, { flag: 'wx' })
      void restartToUpdate()
    }
    startUpdates({
      log: () => {},
      latest: async () => !work?.member && !auth ? ${JSON.stringify(update)} : null,
      onReady: version => {
        if (offered || version !== '${update.version}' || work?.member || auth || !existsSync(practiceFile('served'))) return
        offered = true
        fs.writeFileSync(practiceFile('offered'), version, { flag: 'wx' })
        updatePrompt(() => restart('button'))(version)
        setTimeout(() => {
          if (requested || quitting || work?.member || auth) return
          if (win && !win.isDestroyed()) {
            void win.webContents.capturePage().then(image => fs.writeFileSync(path.join(process.env.GITHUB_WORKSPACE!, 'update-window.png'), image.toPNG())).catch(() => {})
          }
        }, 15_000)
        setTimeout(() => restart('fixture'), 19_000)
      },
      onFailed: stage => fs.writeFileSync(practiceFile('stage'), stage),
    })
  })
}
`)
} else if (phase === 'seed') {
  checkPackage('earlier', '2.0.0-beta.3')
  assert(!existsSync(join(env.APPDATA, 'Daylens V2 Shell Enterprise')))
  mkdirSync(dir, { recursive: true })
  const { record } = await import('../../earlier/v2/e2e/week-record.mjs')
  assert.equal(await record(dir, ['2026-12-18']), '2.0.0-beta.3')
  writeFileSync(prefs, JSON.stringify({ appearance: 'dark', onboarded: true, sawFirm: true }))
  verifyRecord()
  writeFileSync(manifest, JSON.stringify([await hash(dbFile), await hash(prefs)]), { flag: 'wx' })
  console.log('Beta 3 practice database and synthetic preferences checked')
} else if (phase === 'serve') {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/' + filename || req.headers.host !== '127.0.0.1:3271') return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': statSync(file).size })
    res.once('finish', () => writeFileSync(join(env.RUNNER_TEMP, 'practice-served'), 'complete'))
    createReadStream(file).pipe(res)
  })
  server.listen(3271, '127.0.0.1')
  await once(server, 'listening')
  writeFileSync(join(env.RUNNER_TEMP, 'practice-ready'), 'ready', { flag: 'wx' })
} else if (phase === 'verify') {
  verifyRecord()
  assert.deepEqual([await hash(dbFile), await hash(prefs)], JSON.parse(readFileSync(manifest, 'utf8')))
  console.log('After restart: SQLite integrity, capture run, practice title and preferences verified; both file digests unchanged')
} else throw Error('Invalid fixture phase')
