import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createHandOver, type Edition } from '../../app/main/handOver.ts'
import { tempDir } from '../support/tmp.ts'

function computer() {
  const dir = tempDir('daylens-hand-over-')
  const at = { personal: path.join(dir, 'Daylens.app'), enterprise: path.join(dir, 'Daylens Enterprise.app') }
  for (const app of Object.values(at)) writeFileSync(app, '')
  const living = new Set<number>([process.pid])
  const state = () => JSON.parse(readFileSync(path.join(dir, 'open.json'), 'utf8'))
  const start = (me: Edition) => createHandOver({ dir, me, self: at[me], alive: (pid) => living.has(pid), loginMs: 600, quitMs: 600, openMs: 600 })
  // As the app does when nothing is in its way.
  const run = async (me: Edition, atLogin = false) => {
    const app = start(me)
    const stays = await app.arrive(atLogin)
    if (stays) app.recording()
    return { ...app, stays }
  }
  return { dir, at, living, state, start, run }
}

test('each knows of the other only once both have been opened here', async () => {
  const c = computer()
  const personal = await c.run('personal')
  assert.equal(personal.other(), null)
  await c.run('enterprise')
  assert.equal(personal.other(), c.at.enterprise)
  writeFileSync(path.join(c.dir, 'enterprise.json'), JSON.stringify({ path: '/usr/bin/true' }))
  assert.equal(personal.other(), null, 'nothing else is ever opened')
})

test('switching opens the other where this one was, and says whose the time until then is', async () => {
  const c = computer()
  await c.run('enterprise')
  const personal = await c.run('personal')
  assert.equal(personal.came(), true)
  const bounds = { x: 40, y: 60, width: 1000, height: 700 }
  let enterprise
  const opened = await personal.leave(bounds, async (to) => {
    assert.equal(to, c.at.enterprise)
    assert.deepEqual([c.state().open, c.state().recorded], ['enterprise', 'personal'])
    enterprise = c.start('enterprise')
    await enterprise.arrive(false)
    assert.deepEqual([enterprise.switched(), enterprise.came(), enterprise.bounds()], [true, true, bounds])
    enterprise.recording()
    enterprise.shown()
  })
  assert.equal(opened, true)
  assert.equal(c.state().recorded, 'enterprise')
  const again = await c.run('enterprise')
  assert.deepEqual([again.came(), again.switched()], [false, false], 'opened again by itself, it goes on from where it was')
})

test('opened but never recording, it takes nothing from the other', async () => {
  const c = computer()
  await c.run('personal')
  const enterprise = c.start('enterprise')
  await enterprise.arrive(false)
  const later = c.start('enterprise')
  await later.arrive(false)
  assert.equal(later.came(), true, 'personal still was the last to record')
  assert.equal((await c.run('personal')).came(), false)
})

test('one opened by itself waits until the other has stopped', async () => {
  const c = computer()
  const personal = await c.run('personal')
  let asked = 0
  personal.watch(() => asked++)
  const was = c.state()
  writeFileSync(path.join(c.dir, 'open.json'), JSON.stringify({ ...was, pid: 4_000_001 }))
  c.living.add(4_000_001)
  setTimeout(() => c.living.delete(4_000_001), 250)
  const began = Date.now()
  await c.run('enterprise')
  assert.ok(Date.now() - began >= 200)
  for (let i = 0; i < 40 && !asked; i++) await wait(50)
  assert.ok(asked > 0, 'personal was told')
  await personal.leave(undefined, async () => {})
})

test('when both open at login, the one in use last stays', async () => {
  const c = computer()
  await c.run('enterprise')
  await c.run('personal')
  const [enterprise, personal] = await Promise.all([c.run('enterprise', true), c.run('personal', true)])
  assert.deepEqual([personal.stays, enterprise.stays], [true, false])
  c.living.clear()
  assert.equal((await c.run('enterprise', true)).stays, true, 'alone at login, it opens')
})

test('one that can’t be opened says so', async () => {
  const c = computer()
  await c.run('enterprise')
  const personal = await c.run('personal')
  assert.equal(await personal.leave(undefined, async () => { throw new Error('gone') }), false)
  assert.equal(await personal.leave(undefined, async () => {}), false, 'its window never came')
  assert.equal((await c.run('personal')).came(), false)
})
