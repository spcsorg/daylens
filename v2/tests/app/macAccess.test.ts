// Allow, on the bar that says window titles are off: a Mac can keep an entry from a build signed differently, on in the
// list while the recorder is refused.
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { beforeEach, test } from 'node:test'

const did: string[] = []
;(globalThis as { did?: string[] }).did = did
const app = { isPackaged: true, getAppPath: () => process.cwd(), getPath: () => '' }
;(globalThis as { electronApp?: typeof app }).electronApp = app
const electron = `export const app = globalThis.electronApp
export const dialog = {}
export const clipboard = { writeText: (text) => { globalThis.did.push('copy ' + text) } }
export const shell = { openExternal: async (url) => { globalThis.did.push('open ' + url) } }`
registerHooks({ resolve: (name, context, next) => (name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(electron)}`, shortCircuit: true } : next(name, context)) })
Object.defineProperty(process, 'platform', { value: 'darwin' })
Object.defineProperty(process, 'resourcesPath', { value: '/nowhere/Daylens.app/Contents/Resources' })

const LIST = 'open x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
const RESET = 'tccutil reset Accessibility com.daylens.desktop.capture'
const COPY = `copy ${path.normalize('/nowhere/Daylens.app/Contents/Helpers/Daylens.app')}`
const GUIDE = 'daylens-capture-macos --access-guide'
const CHECK = 'daylens-capture-macos --check-access'
let access: string | null = 'denied'
let resets = true
let macos = '26.6.2'
process.getSystemVersion = () => macos
beforeEach(() => {
  did.splice(0)
  app.isPackaged = true
  macos = '26.6.2'
  access = 'denied'
  resets = true
})

// Nothing here may reach this computer's own list, or its Daylens: every way to start a program is replaced for the
// whole file, promisified ones too, and what the stand-in doesn't know fails.
const standIn = (file: string, args: string[], _options: unknown, done: (err: Error | null, out: string) => void) => {
  const command = [path.basename(file), ...args].join(' ')
  did.push(command)
  if (command === CHECK && access) done(null, `${access}\n`)
  else if (command === RESET && resets) done(null, '')
  else done(new Error(`not run: ${command}`), '')
}
const refuse = () => {
  throw new Error('This test starts no program')
}
for (const name of ['exec', 'execSync', 'execFileSync', 'spawn', 'spawnSync', 'fork'] as const) Object.assign(childProcess, { [name]: refuse })
childProcess.spawn = ((file: string, args: string[]) => {
  did.push([path.basename(file), ...args].join(' '))
  const child = new EventEmitter()
  return Object.assign(child, { stdout: new PassThrough(), kill: () => child.emit('close') })
}) as never
childProcess.execFile = standIn as never
syncBuiltinESMExports()
const { closeGuide } = await import('../../app/main/macAccess.ts')
beforeEach(closeGuide)
const { core } = await import('../../app/main/ipc/core.ts')
const recorder = (accessibility: string | null) => {
  const capture = Object.assign(new EventEmitter(), {
    helper: { accessibility },
    restart() {
      did.push('restart')
      setImmediate(() => capture.emit('helper'))
    },
  })
  return capture
}
const press = (capture: EventEmitter) => core.open_settings_privacy({ capture } as never, { a: 'open_settings_privacy' })
const allow = (accessibility: string | null) => press(recorder(accessibility))

test('a refused recorder’s old entry is removed and the recorder starts again, before the list opens', async () => {
  assert.deepEqual(await allow('denied'), { ok: true, result: 'switch' })
  assert.deepEqual(did, [CHECK, RESET, 'restart', LIST, GUIDE])
})

test('from macOS 27, where the list has no switches, the recorder is copied ready to add with +', async () => {
  macos = '27.3'
  assert.deepEqual(await allow('denied'), { ok: true, result: 'add' })
  assert.deepEqual(did, [COPY, LIST, 'daylens-capture-macos --access-guide'])
})

test('access that has just been given is never taken away: recording starts again with it', async () => {
  access = 'granted'
  assert.deepEqual(await allow('denied'), { ok: true, result: null })
  assert.deepEqual(did, [CHECK, 'restart'])
})

test('an entry macOS won’t remove is left for the person to replace', async () => {
  resets = false
  assert.deepEqual(await allow('denied'), { ok: true, result: 'replace' })
  assert.deepEqual(did, [CHECK, RESET, 'restart', COPY, LIST, GUIDE])
})

test('nothing is removed unless access is refused', async () => {
  for (const accessibility of ['granted', 'not_applicable', null]) await allow(accessibility)
  assert.deepEqual(did, [LIST, LIST, LIST, GUIDE])
})

test('a run from source never removes the installed Daylens’s entry', async () => {
  app.isPackaged = false
  assert.deepEqual(await allow('denied'), { ok: true, result: 'switch' })
  assert.deepEqual(did, [LIST])
})

test('nothing is removed when the check itself fails', async () => {
  access = null
  assert.deepEqual(await allow('denied'), { ok: true, result: 'switch' })
  assert.deepEqual(did, [CHECK, 'restart', LIST, GUIDE])
})

test('two quick presses remove the entry and start the recorder again once', async () => {
  const capture = recorder('denied')
  assert.deepEqual(await Promise.all([press(capture), press(capture)]), [{ ok: true, result: 'switch' }, { ok: true, result: 'switch' }])
  assert.deepEqual(did, [CHECK, RESET, 'restart', LIST, LIST, GUIDE])
})

test('Manage opens the list without replacing the clipboard or access already granted', async () => {
  macos = '27.3'
  assert.deepEqual(await allow('granted'), { ok: true, result: null })
  assert.deepEqual(did, [LIST])
})

test('opening the guide never restarts the recorder or resets access during a confirmed history import', async () => {
  const active = Object.assign(recorder('denied'), { importingHistory: true })
  assert.deepEqual(await press(active), { ok: true, result: 'switch' })
  assert.deepEqual(did, [LIST, GUIDE])
})

test('the guide still appears when the restarted recorder has yet to answer', async () => {
  const pending = recorder('denied')
  pending.restart = () => {
    pending.helper.accessibility = null
    setImmediate(() => pending.emit('helper'))
  }
  await press(pending)
  assert.equal(did.at(-1), GUIDE)
  pending.helper.accessibility = 'granted'
  pending.emit('helper')
  assert.equal(pending.listenerCount('helper'), 0)
  assert.equal(pending.listenerCount('importing'), 0)
})

for (const during of ['check', 'reset']) test(`a history import beginning during the permission ${during} keeps its writer`, async () => {
  const active = Object.assign(recorder('denied'), { importingHistory: false })
  const opening = press(active)
  if (during === 'reset') await Promise.resolve()
  active.importingHistory = true
  assert.deepEqual(await opening, { ok: true, result: 'switch' })
  assert.deepEqual(did, during === 'check' ? [CHECK, LIST, GUIDE] : [CHECK, RESET, LIST, GUIDE])
})
