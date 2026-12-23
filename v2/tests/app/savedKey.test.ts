import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import type { AiProviders } from '../../app/shared/ai.ts'
import { standIns } from '../support/standIns.ts'
import { tempDir } from '../support/tmp.ts'

standIns()
const folder = tempDir('daylens-saved-key-')
const keychain = { reads: 0, answer: Promise.withResolvers<{ result: string }>() }
Object.assign(globalThis, { keychain })
const electron = `export const app = { isPackaged: false, getPath: () => ${JSON.stringify(folder)} }
export const safeStorage = {
  isEncryptionAvailable: () => { throw new Error('held up the app') },
  decryptString: () => { throw new Error('held up the app') },
  decryptStringAsync: () => (keychain.reads++, keychain.answer.promise),
}
export class MessageChannelMain {}`
registerHooks({ resolve: (name, context, next) => (name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(electron)}`, shortCircuit: true } : next(name, context)) })
Object.assign(process, { resourcesPath: folder })
process.env.DAYLENS_V2_DATA_DIR = folder
const file = path.join(folder, 'anthropic-key')
writeFileSync(file, 'sealed')

let ai: typeof import('../../app/main/ipc/ai.ts')
let runs = 0
beforeEach(async () => {
  Object.assign(keychain, { reads: 0, answer: Promise.withResolvers() })
  ai = await import(`../../app/main/ipc/ai.ts?run=${++runs}`)
})

async function start(): Promise<void> {
  const ready = Promise.withResolvers<void>()
  ai.startAi(undefined, ready.resolve)
  await ready.promise
}
const settings = async () => {
  const r = await ai.ai.ai_providers({} as never, { a: 'ai_providers' })
  assert.ok(r.ok)
  return r.result as AiProviders
}
const turn = () => new Promise((r) => setImmediate(r))

test('starting Daylens finds the saved key without reading it, and the first use reads it once', async () => {
  await start()
  assert.equal(keychain.reads, 0)
  assert.partialDeepStrictEqual(ai.aiConnection().message, { key: null, unread: true })
  assert.partialDeepStrictEqual(await settings(), { selected: 'api', active: 'api', saved: true, keyError: null })
  assert.equal(keychain.reads, 0, 'Settings doesn’t read it either')

  ai.keyNeeded()
  ai.keyNeeded()
  await turn()
  assert.equal(keychain.reads, 1)
  assert.partialDeepStrictEqual(ai.aiConnection().message, { key: null, unread: true }, 'nothing changes while macOS waits for an answer')

  keychain.answer.resolve({ result: 'sk-ant-example' })
  await turn()
  assert.partialDeepStrictEqual(ai.aiConnection().message, { key: 'sk-ant-example', unread: false })
})

test('a key macOS won’t hand over stays saved, is not asked for again, and Settings says so', async () => {
  await start()
  ai.keyNeeded()
  keychain.answer.reject(new Error('denied'))
  await turn()
  ai.keyNeeded()
  assert.equal(keychain.reads, 1)
  assert.partialDeepStrictEqual(ai.aiConnection().message, { key: null, unread: false })
  assert.match((await settings()).keyError!, /can’t be read/)
  assert.ok(existsSync(file))
  assert.equal(readFileSync(file, 'utf8'), 'sealed')
})
