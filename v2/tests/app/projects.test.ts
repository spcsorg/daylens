import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { Projects, projectTitle } from '../../app/reader/work.ts'

function repositories(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'daylens-projects-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = (folder: string, url: string) => {
    const dir = path.join(root, folder, 'pilot')
    mkdirSync(path.join(dir, '.git'), { recursive: true })
    writeFileSync(path.join(dir, '.git', 'config'), `[remote "origin"]\n  url = ${url}\n`)
    return dir
  }
  const red = repo('one', 'git@github.com:red/pilot.git')
  const copy = repo('copy', 'https://github.com/Red/Pilot')
  const blue = repo('two', 'https://github.com/blue/pilot.git?view=default')
  const orchard = path.join(root, 'orchard')
  mkdirSync(path.join(orchard, '.git'), { recursive: true })
  const splits = new Set<string>()
  const merges = new Map<string, string[]>()
  const read = (dirs = [red, copy, blue]) => new Projects({
    agentProjects: () => [...dirs, orchard].map((dir) => ({ dir, n: 2 })),
    agentPrompts: () => dirs.map((dir, i) => ({ dir, t: i + 1 })),
    projectSplits: () => splits,
    projectMerges: () => merges,
  })
  const titles = () => {
    const projects = read()
    return [red, copy, blue].map((dir) => projects.title(dir))
  }
  return { red, blue, orchard, repo, splits, merges, read, titles }
}

test('same-named repositories stay together through old merges and can be separated with Undo', (t) => {
  const { orchard, splits, merges, read, titles } = repositories(t)
  assert.deepEqual(titles(), ['Pilot', 'Pilot', 'Pilot'])
  merges.set('pilot', ['orchard'])
  assert.deepEqual(titles(), ['Orchard', 'Orchard', 'Orchard'])
  assert.deepEqual(read().merged('orchard'), ['pilot'])
  merges.clear()

  const choices = read().joined('pilot')
  assert.deepEqual(choices.map(projectTitle).sort(), ['blue/pilot', 'red/pilot'])
  const choice = choices.find((x) => projectTitle(x) === 'red/pilot')!
  splits.add(choice)
  assert.deepEqual(titles(), ['red/pilot', 'red/pilot', 'blue/pilot'])
  merges.set('orchard', ['pilot'])
  assert.equal(read().title(orchard), 'blue/pilot')
  const split = read()
  assert.deepEqual(split.merged(split.prompted(3, 3, 0)!), ['orchard'])
  splits.delete(choice)
  assert.deepEqual(titles(), ['Pilot', 'Pilot', 'Pilot'])
  assert.equal(read().title(orchard), 'Pilot')
})

test('separated repositories merge independently, including when a folder leaves or arrives', (t) => {
  const { red, blue, orchard, repo, splits, merges, read, titles } = repositories(t)
  const choice = read().joined('pilot').find((x) => projectTitle(x) === 'red/pilot')!
  splits.add(choice)
  const apart = read()
  const first = apart.prompted(1, 1, 0)!
  const other = apart.prompted(3, 3, 0)!
  assert.deepEqual(apart.folders(first), [choice])
  assert.deepEqual(apart.folders(other).map(projectTitle), ['blue/pilot'])
  assert.equal(apart.named('https://github.com/red/pilot/issues'), first)
  assert.equal(apart.named('pilot'), null)
  assert.equal(apart.of({ app_id: 'editor', app_name: 'Cursor', title: 'route.ts — pilot', site: null, url: null, s: 1, e: 2 }), null)
  assert.notEqual(first, other)
  assert.deepEqual(apart.joined(first), [])
  for (const key of apart.folders(first)) merges.set(key, ['orchard'])
  assert.deepEqual(titles(), ['Orchard', 'Orchard', 'blue/pilot'])
  assert.deepEqual(read().merged('orchard'), [first])
  assert.equal(read([blue]).title(blue), 'blue/pilot')
  merges.clear()
  merges.set('orchard', apart.folders(other))
  assert.deepEqual(read().merged(other), ['orchard'])
  assert.equal(read([blue]).title(orchard), 'blue/pilot')
  merges.clear()
  const green = repo('three', 'https://github.com/green/pilot')
  const three = read([green, red, blue])
  assert.deepEqual([green, red, blue].map((dir) => three.title(dir)), ['Pilot', 'red/pilot', 'Pilot'])
  assert.deepEqual(three.joined('pilot').map(projectTitle), ['blue/pilot', 'green/pilot'])
  merges.set(other, ['orchard'])
  assert.equal(read([green, red, blue]).title(blue), 'Orchard')
})
