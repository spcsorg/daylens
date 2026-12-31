// Restarting the recorder leaves exactly one, however often and however quickly it is asked for.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { PassThrough } from 'node:stream'
import { beforeEach, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'

const STOP_MS = 50
const world = { alive: 0, started: 0, refuse: false, fork, child: undefined as undefined | { stdout: PassThrough } }
;(globalThis as { recorders?: typeof world }).recorders = world
function fork() {
  if (world.refuse) throw new Error('no process')
  world.alive++
  world.started++
  let ending = false
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    postMessage(message: string) {
      if (JSON.parse(message).op !== 'stop' || ending) return
      ending = true
      child.stdout.write('{"op":"helper_status","running":false}\n')
      setTimeout(() => {
        world.alive--
        child.emit('exit', 0)
      }, STOP_MS)
    },
  })
  world.child = child
  return child
}
const electron = 'export const utilityProcess = { fork: () => globalThis.recorders.fork() }'
registerHooks({ resolve: (name, context, next) => (name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(electron)}`, shortCircuit: true } : next(name, context)) })
const { Capture } = await import('../../app/main/capture.ts')

beforeEach(() => void Object.assign(world, { alive: 0, started: 0, refuse: false }))
const recording = () => {
  const capture = new Capture({ service: 'service', helper: 'helper', dataDir: 'data', browserHistory: false, log: () => {} })
  capture.start()
  return capture
}

for (const apart of [0, STOP_MS / 2])
  test(`two restarts ${apart} ms apart leave one recorder`, async () => {
    const capture = recording()
    capture.restart()
    await wait(apart)
    capture.restart()
    await wait(STOP_MS * 4)
    assert.deepEqual([world.alive, world.started], [1, 2])
    capture.restart()
    await wait(STOP_MS * 4)
    assert.deepEqual([world.alive, world.started], [1, 3])
    await capture.stop()
  })

test('quitting in the middle of a restart leaves none', async () => {
  const capture = recording()
  capture.restart()
  await capture.stop()
  await wait(STOP_MS * 2)
  assert.deepEqual([world.alive, world.started], [0, 1])
})

test('a recorder that can’t start again says so, and the next restart starts it', async () => {
  const capture = recording()
  world.refuse = true
  capture.restart()
  await wait(STOP_MS * 2)
  assert.deepEqual([world.alive, capture.state], [0, 'failed'])
  world.refuse = false
  capture.restart()
  assert.equal(world.alive, 1)
  await capture.stop()
})

test('a record that can’t be written is known, until it can be again', async () => {
  const capture = recording()
  let told = 0
  capture.on('state', () => told++)
  const health = (failingSinceWallMs: number | null) => world.child!.stdout.write(JSON.stringify({ op: 'capture_health', store: { failingSinceWallMs } }) + '\n')
  for (const [since, says, times] of [[null, false, 0], [5, true, 1], [5, true, 1], [null, false, 2]] as const) {
    health(since)
    await wait(5)
    assert.deepEqual([capture.notSaving, told], [says, times])
  }
  await capture.stop()
})

test('a recorder stopped to start again hasn’t failed, and one that stops by itself has', async () => {
  const capture = recording()
  let failed = 0
  capture.on('helper_stopped', () => failed++)
  world.child!.stdout.write('{"op":"helper_status","running":true}\n')
  await wait(5)
  capture.restart()
  await wait(STOP_MS * 4)
  assert.equal(failed, 0)
  world.child!.stdout.write('{"op":"helper_status","running":true}\n{"op":"helper_status","running":false}\n')
  await wait(5)
  assert.equal(failed, 1)
  await capture.stop()
})
