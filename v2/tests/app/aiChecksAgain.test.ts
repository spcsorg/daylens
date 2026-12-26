// The AI chosen in Settings is looked at again when the look before found it signed out: a busy computer can be too slow
// to say, and someone can sign in from their own terminal.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { beforeEach, test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import type { AiProviders } from '../../app/shared/ai.ts'
import { standIns } from '../support/standIns.ts'
import { tempDir } from '../support/tmp.ts'

const { stopServer } = await import('../../app/main/subscriptions.ts')

standIns()
const folder = tempDir('daylens-checks-again-')
const electron = `export const app = { isPackaged: false, getPath: () => ${JSON.stringify(folder)} }
export const safeStorage = { decryptStringAsync: async () => ({ result: 'sk-ant-example' }) }
export class MessageChannelMain {}`
registerHooks({ resolve: (name, context, next) => (name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(electron)}`, shortCircuit: true } : next(name, context)) })
Object.assign(process, { resourcesPath: folder })
process.env.DAYLENS_V2_DATA_DIR = folder
// A saved key must never be used in place of the subscription someone chose.
writeFileSync(path.join(folder, 'anthropic-key'), 'sealed')

// A command of its own for each test, since what one last said is remembered.
let claude = ''
const looks = path.join(folder, 'looks')
const signedIn = (authMethod: string) => `echo '${JSON.stringify({ loggedIn: true, authMethod })}'`
const says = (what: string, command = 'claude') => writeFileSync(path.join(path.dirname(claude), command), `#!/bin/sh\necho look >> "${looks}"\n${what}\n`, { mode: 0o755 })
const looked = () => (existsSync(looks) ? readFileSync(looks, 'utf8').trim().split('\n').filter(Boolean).length : 0)
const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await wait(10)
  assert.ok(done())
}

let ai: typeof import('../../app/main/ipc/ai.ts')
let told = 0
let runs = 0
beforeEach(async () => {
  const home = tempDir('daylens-checks-again-home-')
  Object.assign(process.env, { HOME: home, PATH: home })
  claude = path.join(home, 'claude')
  writeFileSync(looks, '')
  told = 0
  ai = await import(`../../app/main/ipc/ai.ts?run=${++runs}`)
})
const route = () => ai.aiConnection().message as { key: string | null; claude?: string }
const settings = async () => {
  const r = await ai.ai.ai_providers({} as never, { a: 'ai_providers' })
  assert.ok(r.ok)
  return r.result as AiProviders
}
const skip = { skip: process.platform === 'win32' }

async function tooSlow(t: TestContext) {
  says('exec /bin/sleep 30')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  ai.startAi('claude', () => void told++)
  await until(() => looked() === 1)
  t.mock.timers.tick(60_000)
  await until(() => told === 1)
  assert.deepEqual([route().claude, route().key], [undefined, null])
}

test('an AI too slow to say it is signed in is used once Daylens comes to the front', skip, async (t) => {
  await tooSlow(t)
  says(signedIn('claude.ai'))
  ai.checkAgain()
  ai.checkAgain()
  await until(() => told === 2)
  assert.deepEqual([route().claude, route().key, looked()], [claude, null, 2])
})

test('an AI too slow to say it is signed in is looked at again with Daylens in the background', skip, async (t) => {
  await tooSlow(t)
  says(signedIn('claude.ai'))
  t.mock.timers.tick(5 * 60_000)
  await until(() => told === 2)
  assert.equal(route().claude, claude)
})

test('signing in from a terminal is seen, but never a sign-in billed by use, and one that works is left alone', skip, async () => {
  says('exit 1')
  ai.startAi('claude', () => void told++)
  await until(() => told === 1)
  says(signedIn('console'))
  ai.checkAgain()
  await until(() => told === 2)
  assert.deepEqual([route().claude, route().key], [undefined, null])
  says(signedIn('claude.ai'))
  ai.checkAgain()
  await until(() => told === 3)
  assert.deepEqual([route().claude, route().key], [claude, null])
  const before = looked()
  ai.checkAgain()
  await wait(100)
  assert.deepEqual([looked(), told], [before, 3])
})

test('Settings never says signed out over an AI it has just found signed in', skip, async () => {
  says('exit 1')
  ai.startAi('claude', () => void told++)
  await until(() => told === 1)
  assert.partialDeepStrictEqual(await settings(), { active: 'none', problem: 'signed_out' })
  says(signedIn('claude.ai'))
  assert.partialDeepStrictEqual(await settings(), { selected: 'claude', active: 'claude', problem: null })
})

test('coming to the front again and again while an AI is too slow leaves one look for later', skip, async (t) => {
  await tooSlow(t)
  ai.checkAgain()
  await until(() => looked() === 2)
  t.mock.timers.tick(60_000)
  await until(() => told === 2)
  t.mock.timers.tick(4 * 60_000)
  await wait(100)
  assert.equal(looked(), 2, 'the first look’s own five minutes are over, and the second’s are not')
  t.mock.timers.tick(60_000)
  await until(() => looked() === 3)
})

test('a signed-out Codex is started at most once in five minutes, however often Daylens comes to the front', skip, async (t) => {
  const reply = (account: string) => `exec "${process.execPath}" -e '
    require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => { const { id } = JSON.parse(l); if (id) console.log(JSON.stringify({ id, result: { account: ${account} } })) })'`
  says(reply('null'), 'codex')
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  ai.startAi('codex', () => void told++)
  await until(() => told === 1)
  for (let i = 0; i < 3; i++) ai.checkAgain()
  await wait(100)
  assert.equal(looked(), 1)
  says(reply('{ type: "chatgpt" }'), 'codex')
  t.mock.timers.tick(5 * 60_000)
  await until(() => told === 2)
  assert.equal(looked(), 2)
  assert.partialDeepStrictEqual(await settings(), { active: 'codex', problem: null })
  stopServer()
})
