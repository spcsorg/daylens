import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { UpdateView } from '../../app/shared/update.ts'

const app = new EventEmitter()
const installer = Object.assign(new EventEmitter(), { quitAndInstall() {} })
Object.assign(globalThis, { fakeUpdate: { app, installer } })
registerHooks({
  resolve: (s, ctx, next) => s === 'electron' || s === 'electron-updater' ? { url: `fake:${s}`, shortCircuit: true } : next(s, ctx),
  load: (url, ctx, next) => url === 'fake:electron'
    ? { format: 'module', source: 'export const { app, autoUpdater, net, powerMonitor } = globalThis.fakeUpdate', shortCircuit: true }
    : url === 'fake:electron-updater'
    ? { format: 'module', source: 'export default { autoUpdater: globalThis.fakeUpdate.installer }', shortCircuit: true }
    : next(url, ctx),
})
Object.defineProperty(process, 'resourcesPath', { value: '/example/resources' })
const { installUpdate, followUpdates, watchDownloads } = await import('../../app/main/updates.ts')
const { versionName } = await import('../../app/shared/update.ts')
const { noteLines } = await import('../../app/shared/workRelease.ts')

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

const updater = (answer: (u: EventEmitter) => void) => {
  const u = Object.assign(new EventEmitter(), { asked: 0, checkForUpdates: async () => { u.asked++; answer(u) } })
  const views: UpdateView[] = []
  const reported: string[] = []
  return { u, views, reported, last: () => views.at(-1), follow: () => followUpdates(u, { log: () => {}, onView: (v) => views.push(v), onFailed: (at) => reported.push(at) }) }
}
const MINUTE = 60_000

test('an update says what is new and how far along it is, and stays on offer until the restart', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { u, views, last, follow } = updater((e) => {
    e.emit('update-available', { version: '2.1.0', releaseNotes: '- Reports open faster.\n- Your week fits a small laptop.' })
    for (const percent of [0.2, 0.9, 40.1, 40.7]) e.emit('download-progress', { percent })
    e.emit('update-downloaded', { version: '2.1.0' })
  })
  const updates = follow()
  updates.check()
  const notes = ['Reports open faster.', 'Your week fits a small laptop.']
  assert.deepEqual(views, [
    { state: 'checking' },
    { state: 'downloading', percent: 0, version: '2.1.0', notes },
    { state: 'downloading', percent: 40, version: '2.1.0', notes },
    { state: 'ready', version: '2.1.0', notes },
  ])
  t.mock.timers.tick(24 * 60 * MINUTE)
  updates.check()
  assert.equal(u.asked, 1, 'looking again would take it away')
  updates.installFailed()
  assert.deepEqual(last(), { state: 'failed', failed: 'install' })
  t.mock.timers.tick(4 * 60 * MINUTE)
  assert.deepEqual([u.asked, last()!.state], [2, 'ready'])
})

test('a lost connection is tried again by itself, and reported only when it keeps failing', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let online = false
  const { u, reported, last, follow } = updater((e) => {
    e.emit('update-available', { version: '2.1.0' })
    if (online) e.emit('update-downloaded', { version: '2.1.0' })
    // The system and the download each say so.
    else for (const _ of [1, 2]) e.emit('error', new Error('net::ERR_CONNECTION_RESET'))
  })
  const updates = follow()
  updates.check()
  assert.deepEqual(last(), { state: 'failed', failed: 'download', version: '2.1.0', notes: [] })
  t.mock.timers.tick(MINUTE)
  assert.deepEqual([u.asked, reported], [2, []])
  t.mock.timers.tick(5 * MINUTE)
  assert.deepEqual([u.asked, reported], [3, ['download']])
  t.mock.timers.tick(15 * MINUTE)
  assert.deepEqual([u.asked, reported], [4, ['download']], 'once, not at every try')
  online = true
  updates.again()
  assert.equal(u.asked, 5)
  assert.equal(last()!.state, 'ready')
  updates.again()
  assert.equal(u.asked, 5, 'waking asks again only after a failure')
})

test('a version named before its files are there is not out yet, and is no failure', () => {
  const { reported, last, follow } = updater((e) => {
    e.emit('error', Object.assign(new Error('Cannot find latest.yml'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }))
  })
  follow().check()
  assert.deepEqual(last(), { state: 'current' })
  assert.deepEqual(reported, [])
})

test('a full disk is said, and pressing twice asks once', () => {
  const { u, last, follow } = updater((e) => {
    if (u.asked === 1) setImmediate(() => e.emit('error', Object.assign(new Error('no space'), { code: 'ENOSPC' })))
  })
  const updates = follow()
  updates.check()
  updates.check()
  assert.equal(u.asked, 1)
  return new Promise<void>((done) => setImmediate(() => {
    assert.deepEqual(last(), { state: 'failed', failed: 'space' })
    done()
  }))
})

test('what’s new is plain lines, never a page', () => {
  assert.deepEqual(noteLines(' - One.\n\n* Two.\nThree.'), ['One.', 'Two.', 'Three.'])
  assert.deepEqual(noteLines('<h2>Changes</h2>\nOne.'), [])
  assert.deepEqual(noteLines([{ version: '1', note: 'x' }]), [])
  assert.deepEqual(noteLines(null), [])
  assert.equal(noteLines('x'.repeat(500))[0]!.length, 160)
  assert.equal(noteLines('a\nb\nc\nd\ne\nf\ng').length, 6)
  assert.deepEqual(['2.0.0-beta.4', '2.0.0', '2.1.3'].map(versionName), ['2.0 beta 4', '2.0', '2.1.3'])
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
