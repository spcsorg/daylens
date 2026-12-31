import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, unwatchFile, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createHandOver } from '../../app/main/handOver.ts'
import type { Edition } from '../../app/shared/edition.ts'
import { tempDir } from '../support/tmp.ts'

function computer() {
  const dir = tempDir('daylens-hand-over-')
  const at = { personal: path.join(dir, 'Daylens.app'), enterprise: path.join(dir, 'Daylens Enterprise.app') }
  for (const app of Object.values(at)) writeFileSync(app, '')
  const living = new Set<number>([process.pid])
  const state = () => JSON.parse(readFileSync(path.join(dir, 'open.json'), 'utf8'))
  const start = (me: Edition) => createHandOver({ dir, me, self: at[me], alive: (pid) => living.has(pid), loginMs: 600, quitMs: 600, openMs: 600 })
  const run = async (me: Edition, atLogin = false) => {
    const app = start(me)
    return { ...app, stays: await app.arrive(atLogin) }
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

test('switching opens the other where this one was', async () => {
  const c = computer()
  await c.run('enterprise')
  const personal = await c.run('personal')
  const bounds = { x: 40, y: 60, width: 1000, height: 700 }
  let enterprise
  const opened = await personal.leave(bounds, async (to) => {
    assert.equal(to, c.at.enterprise)
    assert.equal(c.state().open, 'enterprise')
    enterprise = c.start('enterprise')
    await enterprise.arrive(false)
    assert.deepEqual([enterprise.switched(), enterprise.bounds()], [true, bounds])
    enterprise.shown()
  })
  assert.equal(opened, true)
  assert.equal((await c.run('enterprise')).switched(), false, 'opened again by itself, it goes on from where it was')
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

test('a switch before the first file sample is noticed even without a file polling event', async () => {
  const c = computer()
  const personal = await c.run('personal')
  let asked = 0
  personal.watch(() => asked++)
  // If the first sample already sees Enterprise there is no later change to notify this listener.
  unwatchFile(path.join(c.dir, 'open.json'))
  c.living.clear()
  await c.run('enterprise')
  for (let i = 0; i < 40 && !asked; i++) await wait(50)
  assert.equal(asked, 1)
})

test('declining to quit prompts once per arrival and still notices a later launch', async () => {
  const c = computer()
  const work = await c.run('enterprise')
  let asked = 0
  work.watch(() => asked++)
  c.living.clear()
  unwatchFile(path.join(c.dir, 'open.json'))
  await wait(650)
  const personal = await c.run('personal')
  for (let i = 0; i < 40 && !asked; i++) await wait(50)
  assert.equal(asked, 1)
  personal.shown()
  await wait(600)
  assert.equal(asked, 1)
  await c.run('personal')
  for (let i = 0; i < 40 && asked === 1; i++) await wait(50)
  assert.equal(asked, 2)
})

test('a deliberate switch stops watching before the other app opens', async () => {
  const c = computer()
  const personal = await c.run('personal')
  personal.found(c.at.enterprise)
  let asked = 0
  personal.watch(() => asked++)
  assert.equal(await personal.leave(undefined, async () => {
    const work = await c.run('enterprise')
    work.shown()
  }), true)
  await wait(600)
  assert.equal(asked, 0)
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
  assert.equal(await personal.leave(undefined, async () => {}), false, 'it never came')
  assert.equal(await personal.leave(undefined, async () => void await c.run('enterprise')), false, 'it came, but its window never did')
  assert.equal(await personal.leave(undefined, async () => {
    const enterprise = await c.run('enterprise')
    enterprise.shown()
    c.living.delete(process.pid)
  }), false, 'its window came, and it closed at once')
})

test('without a word to the other, nothing is opened', async () => {
  const c = computer()
  await c.run('enterprise')
  const personal = await c.run('personal')
  // As when the folder can't be written: nothing can be put in the file's place.
  rmSync(path.join(c.dir, 'open.json'))
  mkdirSync(path.join(c.dir, 'open.json', 'full'), { recursive: true })
  let opened = false
  assert.equal(await personal.leave(undefined, async () => void (opened = true)), false)
  assert.equal(opened, false)
})

test('one that opened a moment later wins even if it did so before this one was watching', async () => {
  const c = computer()
  const personal = await c.run('personal')
  await c.run('enterprise')
  let asked = 0
  personal.watch(() => asked++)
  assert.equal(asked, 1)
  await personal.leave(undefined, async () => { throw new Error('gone') })
})

test('personal keeps recording through sign-in, until Enterprise requests its turn', async () => {
  const c = computer()
  await c.run('enterprise')
  const personal = await c.run('personal')
  const work = c.start('enterprise')
  let hidden = false
  const moved = personal.leave({ x: 10, y: 10, width: 960, height: 680 }, async () => {
    await work.arrive(false)
    work.shown()
  }, 400, () => { hidden = true })
  await wait(550)
  assert.equal(hidden, true)
  assert.equal(c.state().waiting, true)
  const ready = work.ready()
  assert.equal(await moved, true)
  c.living.delete(process.pid)
  await ready
})

test('personal stays when a returning account has no window yet', async () => {
  const c = computer()
  await c.run('enterprise')
  const personal = await c.run('personal')
  const work = c.start('enterprise')
  const moved = personal.leave(undefined, async () => {
    await work.arrive(false)
    void work.ready()
  }, 220, () => {})
  assert.equal(await moved, false)
})

test('a history review follows the requested switch only, never a login, a restart or a file path', async () => {
  const c = computer()
  const bounds = { x: 1, y: 2, width: 900, height: 640 }
  const hand = (review: string, at = Date.now()) => writeFileSync(path.join(c.dir, 'open.json'), JSON.stringify({ open: 'personal', at, pid: 0, bounds, review }))
  const folder = 'a'.repeat(64)
  hand(folder)
  assert.equal((await c.run('personal')).review(), folder)
  assert.equal((await c.run('personal')).review(), undefined)
  hand('../../someone-else')
  assert.equal((await c.run('personal')).review(), undefined)
  hand(folder)
  assert.equal((await c.run('personal', true)).review(), undefined)
  hand(folder, Date.now() - 3_600_000)
  assert.equal((await c.run('personal')).review(), undefined)
})
