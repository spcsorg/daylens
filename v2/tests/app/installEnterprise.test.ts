import assert from 'node:assert/strict'
import { generateKeyPairSync, createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { createEnterpriseInstall, type InstallOptions } from '../../app/main/installEnterprise.ts'
import { atLeast, signRelease, signedRelease } from '../../app/shared/enterpriseRelease.ts'
import type { InstallStep } from '../../app/shared/types.ts'

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { privateKey, pin: createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex'), publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }
}
const ours = pair()
const theirs = pair()
const BYTES = Buffer.from('the Enterprise download '.repeat(4000))
const release = (over: Partial<{ version: string; size: number; sha512: string }> = {}) => ({ version: '2.0.0-beta.4', size: BYTES.length, sha512: createHash('sha512').update(BYTES).digest('base64'), ...over })

let server: Server
let origin = ''
let manifest: (response: ServerResponse) => void
let file: (response: ServerResponse) => void
const asked: string[] = []

const publish = (platform: 'darwin' | 'win32', over = {}, key = ours.privateKey) => {
  manifest = (response) => response.end(JSON.stringify({ ...signRelease(platform, release(over), key), url: origin + '/file' }))
}

before(async () => {
  server = createServer((request, response) => {
    asked.push(request.url!)
    if (request.url!.startsWith('/release')) manifest(response)
    else file(response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => {
  server.closeAllConnections()
  server.close()
})

const app = (at: string, version: string) => {
  mkdirSync(path.join(at, 'Contents', 'Resources', 'app.asar'), { recursive: true })
  writeFileSync(path.join(at, 'Contents', 'Resources', 'app.asar', 'package.json'), JSON.stringify({ version }))
}

/** A Mac whose unzip, signature check and copy are stand-ins. */
function mac(over: Partial<InstallOptions> = {}, { unsigned = false, inside = '2.0.0-beta.4' } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'install-test-'))
  const temp = path.join(root, 'tmp')
  const folder = path.join(root, 'Applications')
  mkdirSync(temp)
  const ran: string[] = []
  const install = createEnterpriseInstall({
    platform: 'darwin', source: origin + '/release', pins: [ours.pin], floor: '2.0.0-beta.4', folders: [folder],
    requirement: 'ours', notarized: true, loopback: true, temp, stallMs: 2000,
    run: async (command, args) => {
      ran.push(path.basename(command) + ' ' + args[0])
      if (command.endsWith('codesign') && unsigned) throw new Error('not signed by us')
      if (command.endsWith('ditto') && args[0] === '-x') app(path.join(args[3]!, 'Daylens Enterprise.app'), inside)
      else if (command.endsWith('ditto')) cpSync(args[0]!, args[1]!, { recursive: true })
    },
    ...over,
  })
  return { install, ran, temp, folder, final: path.join(folder, 'Daylens Enterprise.app'), done: () => rmSync(root, { recursive: true, force: true }) }
}

const good = () => {
  publish('darwin')
  file = (response) => response.end(BYTES)
}

test('a signed release is downloaded, checked and put in Applications, and nothing is left behind', async () => {
  good()
  const m = mac()
  const steps: InstallStep['step'][] = []
  try {
    assert.deepEqual(await m.install.install((s) => steps.at(-1) === s.step || steps.push(s.step)), { app: m.final })
    assert.deepEqual(steps, ['download', 'check', 'install'])
    assert.deepEqual(readdirSync(m.folder), ['Daylens Enterprise.app'])
    assert.deepEqual(readdirSync(m.temp), [])
    assert.ok(m.ran.includes('spctl --assess'))
    assert.ok(asked.includes('/release?platform=darwin'))
  } finally {
    m.done()
  }
})

for (const [name, set, why] of [
  ['another key signed it', () => publish('darwin', {}, theirs.privateKey), 'refused'],
  ['it was signed for Windows', () => publish('win32'), 'refused'],
  ['it is older than the first Enterprise that can share a computer', () => publish('darwin', { version: '2.0.0-beta.3' }), 'refused'],
  ['the file is longer than signed', () => (publish('darwin'), void (file = (r) => r.end(Buffer.concat([BYTES, BYTES])))), 'refused'],
  ['the file is not the signed one', () => (publish('darwin'), void (file = (r) => r.end(Buffer.alloc(BYTES.length, 1)))), 'refused'],
  ['the download is cut off', () => (publish('darwin'), void (file = (r) => r.end(BYTES.subarray(0, 100)))), 'incomplete'],
  ['the download stalls', () => (publish('darwin'), void (file = (r) => void r.write(BYTES.subarray(0, 100)))), 'incomplete'],
  ['the route is switched off', () => void (manifest = (r) => void r.writeHead(404).end('{}')), 'unavailable'],
] as const) {
  test(`nothing is opened when ${name}`, async () => {
    good()
    set()
    const m = mac({ stallMs: 300 })
    try {
      assert.deepEqual(await m.install.install(), { failed: why })
      assert.deepEqual(m.ran, [])
      assert.equal(existsSync(m.final), false)
      assert.deepEqual(readdirSync(m.temp), [])
    } finally {
      m.done()
    }
  })
}

test('offline, full disk and no key each say so', async () => {
  good()
  for (const [over, why] of [[{ source: 'http://127.0.0.1:1/release' }, 'offline'], [{ free: async () => 10 }, 'space'], [{ pins: [] }, 'unavailable']] as const) {
    const m = mac(over)
    try {
      assert.deepEqual(await m.install.install(), { failed: why })
    } finally {
      m.done()
    }
  }
})

test('a file changed after it was checked is not opened', async () => {
  good()
  const m = mac()
  try {
    const result = await m.install.install((s) => {
      if (s.step === 'install') writeFileSync(path.join(m.temp, readdirSync(m.temp)[0]!, 'enterprise.zip'), 'something else')
    })
    assert.deepEqual(result, { failed: 'refused' })
    assert.deepEqual(m.ran, [])
  } finally {
    m.done()
  }
})

test('an app our team didn’t sign, or of another version, never reaches Applications', async () => {
  good()
  for (const how of [{ unsigned: true }, { inside: '2.0.0-beta.9' }]) {
    const m = mac({}, how)
    try {
      assert.deepEqual(await m.install.install(), { failed: 'refused' })
      assert.equal(existsSync(m.final), false)
    } finally {
      m.done()
    }
  }
})

test('an Enterprise already there is used, and an older one is left alone', async () => {
  good()
  const m = mac()
  try {
    app(m.final, '2.0.0-beta.5')
    const before = asked.length
    assert.deepEqual(await m.install.install(), { app: m.final })
    assert.equal(asked.length, before)
    app(m.final, '2.0.0-beta.3')
    assert.deepEqual(await m.install.install(), { failed: 'outdated' })
    assert.equal(existsSync(m.final), true)
  } finally {
    m.done()
  }
})

test('two starts are one install, a cancel stops it, and the folder a killed run left is cleared', async () => {
  publish('darwin')
  let sent = () => {}
  const started = new Promise<void>((resolve) => (sent = resolve))
  file = (response) => {
    response.write(BYTES.subarray(0, 100))
    sent()
  }
  const m = mac()
  try {
    mkdirSync(path.join(m.temp, 'daylens-enterprise-left'))
    const before = asked.length
    const first = m.install.install()
    const second = m.install.install()
    assert.equal(first, second)
    await started
    m.install.cancel()
    assert.deepEqual(await first, { failed: 'cancelled' })
    assert.equal(asked.length, before + 2)
    assert.deepEqual(readdirSync(m.temp), [])
  } finally {
    m.done()
  }
})

test('on Windows the installer runs quietly and the installed app is found', async () => {
  publish('win32')
  file = (response) => response.end(BYTES)
  const root = mkdtempSync(path.join(os.tmpdir(), 'install-test-'))
  const folder = path.join(root, 'daylens-enterprise')
  const exe = path.join(folder, 'Daylens Enterprise.exe')
  const ran: string[][] = []
  const options: InstallOptions = {
    platform: 'win32', source: origin + '/release', pins: [ours.pin], floor: '2.0.0-beta.4', folders: [folder],
    requirement: '', notarized: false, loopback: true, temp: root,
    run: async (command, args) => {
      ran.push([path.basename(command), ...args])
      mkdirSync(path.join(folder, 'resources', 'app.asar'), { recursive: true })
      writeFileSync(path.join(folder, 'resources', 'app.asar', 'package.json'), JSON.stringify({ version: '2.0.0-beta.4' }))
      writeFileSync(exe, '')
    },
  }
  try {
    assert.deepEqual(await createEnterpriseInstall(options).install(), { app: exe })
    assert.deepEqual(ran, [['enterprise-setup.exe', '/S']])
    rmSync(folder, { recursive: true })
    const failing = createEnterpriseInstall({ ...options, run: async () => Promise.reject(new Error('setup exited 2')) })
    assert.deepEqual(await failing.install(), { failed: 'failed' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('only a pinned Enterprise signer can vouch for the public half in a manifest', () => {
  const pin = createHash('sha256').update(Buffer.from(ours.publicKey, 'base64')).digest('hex')
  const signed = signRelease('darwin', release(), ours.privateKey)
  assert.deepEqual(signedRelease('darwin', signed, [pin]), signed)
  assert.equal(signedRelease('darwin', { ...signed, publicKey: theirs.publicKey }, [pin]), null)
  const swapped = { ...signRelease('darwin', release(), theirs.privateKey), publicKey: ours.publicKey }
  assert.equal(signedRelease('darwin', swapped, [pin]), null)
  assert.equal(signedRelease('darwin', { ...signed, publicKey: undefined }, [pin]), null)
  assert.equal(signedRelease('darwin', { ...signed, publicKey: ours.publicKey + '!' }, [pin]), null)
})

test('a signature holds for one system, one version and one file', () => {
  const signed = signRelease('darwin', release(), ours.privateKey)
  assert.deepEqual(signedRelease('darwin', signed, [ours.pin]), signed)
  assert.equal(signedRelease('win32', signed, [ours.pin]), null)
  assert.equal(signedRelease('darwin', { ...signed, version: '9.0.0' }, [ours.pin]), null)
  assert.equal(signedRelease('darwin', { ...signed, size: 1 }, [ours.pin]), null)
  assert.equal(signedRelease('darwin', release(), [ours.pin]), null)
  assert.equal(signedRelease('darwin', signed, []), null)
  // A second key lets a new one take over from a lost one.
  assert.ok(signedRelease('darwin', signed, [theirs.pin, ours.pin]))
})

test('versions are compared as releases are numbered', () => {
  for (const [a, b] of [['2.0.0-beta.4', '2.0.0-beta.4'], ['2.0.0-beta.10', '2.0.0-beta.4'], ['2.0.0', '2.0.0-beta.4'], ['2.1.0-beta.1', '2.0.0']]) assert.equal(atLeast(a!, b!), true, a + ' ' + b)
  for (const [a, b] of [['2.0.0-beta.3', '2.0.0-beta.4'], ['2.0.0-beta.4', '2.0.0'], ['1.9.9', '2.0.0-beta.1']]) assert.equal(atLeast(a!, b!), false, a + ' ' + b)
})

test('cancelling the check of an installed app never opens it', async () => {
  const m = mac({ run: async () => {} })
  try {
    app(m.final, '2.0.0-beta.5')
    const checking = m.install.install()
    m.install.cancel()
    assert.deepEqual(await checking, { failed: 'cancelled' })
  } finally {
    m.done()
  }
})
