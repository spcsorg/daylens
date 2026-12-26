import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const app = new EventEmitter()
const installer = Object.assign(new EventEmitter(), { quitAndInstall() {} })
const window = {}
const shown: { buttons: string[]; message: string; cancelId: number }[] = []
let active = false
let choice = 1
const dialog = {
  showMessageBox: async (parent: object, options: typeof shown[number]) => {
    assert.equal(parent, window)
    shown.push(options)
    return { response: choice }
  },
}
const BrowserWindow = { getFocusedWindow: () => active ? window : null }
Object.assign(globalThis, { fakeUpdate: { app, dialog, BrowserWindow, installer } })
registerHooks({
  resolve: (s, ctx, next) => s === 'electron' || s === 'electron-updater' ? { url: `fake:${s}`, shortCircuit: true } : next(s, ctx),
  load: (url, ctx, next) => url === 'fake:electron'
    ? { format: 'module', source: 'export const { app, dialog, BrowserWindow, autoUpdater } = globalThis.fakeUpdate', shortCircuit: true }
    : url === 'fake:electron-updater'
    ? { format: 'module', source: 'export default { autoUpdater: globalThis.fakeUpdate.installer }', shortCircuit: true }
    : next(url, ctx),
})
Object.defineProperty(process, 'resourcesPath', { value: '/example/resources' })
const { installUpdate, updatePrompt, watchDownloads } = await import('../../app/main/updates.ts')

test('a Mac update is offered only after native verification, never after a failed check', () => {
  const downloaded = new EventEmitter()
  const native = new EventEmitter()
  const ready: string[] = []
  watchDownloads(downloaded, native, version => ready.push(version))
  downloaded.emit('update-downloaded', { version: '2.0.0-beta.3' })
  native.emit('error', new Error('verification failed'))
  native.emit('update-downloaded')
  assert.deepEqual(ready, [])
  downloaded.emit('update-downloaded', { version: '2.0.0-beta.4' })
  assert.deepEqual(ready, [])
  native.emit('update-downloaded')
  assert.deepEqual(ready, ['2.0.0-beta.4'])
})

test('a Windows download is ready immediately after the updater verifies it', () => {
  const downloaded = new EventEmitter()
  const ready: string[] = []
  watchDownloads(downloaded, null, version => ready.push(version))
  downloaded.emit('update-downloaded', { version: '2.0.0-beta.3' })
  assert.deepEqual(ready, ['2.0.0-beta.3'])
})

test('a background download waits for Daylens, prompts once and restarts only on request', async () => {
  const installs = new EventEmitter()
  let restarts = 0
  const notify = updatePrompt(() => {
    restarts++
    installs.emit('restart')
  })
  notify('2.0.0-beta.3')
  notify('2.0.0-beta.3')
  assert.equal(shown.length, 0)
  active = true
  app.emit('browser-window-focus', {}, window)
  await new Promise(r => setImmediate(r))
  notify('2.0.0-beta.3')
  assert.equal(shown.length, 1)
  assert.deepEqual(shown[0]!.buttons, ['Restart to Update', 'Later'])
  assert.equal(shown[0]!.cancelId, 1)
  assert.equal(restarts, 0)
  choice = 0
  const done = once(installs, 'restart')
  notify('2.0.0-beta.4')
  await done
  assert.equal(restarts, 1)
  assert.equal(shown.length, 2)
})

test('a second verified update never stacks a second native dialog', async () => {
  active = true
  choice = 1
  const count = shown.length
  const prompt = updatePrompt(() => assert.fail('unexpected restart'))
  prompt('2.1')
  prompt('2.2')
  assert.equal(shown.length, count + 1)
  await new Promise(r => setImmediate(r))
  prompt('2.2')
  assert.equal(shown.length, count + 1)
  prompt('2.3')
  assert.equal(shown.length, count + 2)
})

test('a stalled installer triggers recording recovery exactly once and drops its error hook', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let starts = 0
  await installUpdate(() => { starts++ })
  assert.equal(starts, 0)
  t.mock.timers.tick(30_000)
  assert.equal(starts, 1)
  assert.equal(installer.listenerCount('error'), 0)
  t.mock.timers.tick(30_000)
  assert.equal(starts, 1)
})

test('an installer error triggers immediate recovery, never a later second restart', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let starts = 0
  await installUpdate(() => { starts++ })
  installer.emit('error', new Error('installation failed'))
  assert.equal(starts, 1)
  t.mock.timers.tick(30_000)
  assert.equal(starts, 1)
})
