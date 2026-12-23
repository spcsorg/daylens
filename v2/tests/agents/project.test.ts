import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { projectName, projectOf } from '../../capture/agents/project.ts'

test('a session in a repository, one of its folders or one of its worktrees is named after the repository', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'daylens-project-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = (...parts: string[]) => {
    const d = path.join(root, ...parts)
    mkdirSync(d, { recursive: true })
    return d
  }
  const repo = dir('bakery-orders')
  dir('bakery-orders', '.git', 'worktrees', 'quiet-harbor')
  assert.equal(projectName(repo), 'bakery-orders')
  assert.equal(projectName(dir('bakery-orders', 'ios', 'app')), 'bakery-orders')
  const checkout = dir('orders-copy')
  writeFileSync(path.join(checkout, '.git'), 'gitdir: ../bakery-orders/.git\n')
  writeFileSync(path.join(repo, '.git', 'config'), '[remote "origin"]\n  url = https://git.example/team/orders.git\n')
  assert.deepEqual(projectOf(checkout), { name: 'orders-copy', found: true, remote: 'git.example/team/orders' })
  const worktree = dir('elsewhere', 'quiet-harbor')
  writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'quiet-harbor')}\n`)
  assert.equal(projectName(worktree), 'bakery-orders')
  assert.equal(projectName(dir('elsewhere', 'quiet-harbor', 'web')), 'bakery-orders')
  writeFileSync(path.join(worktree, '.git'), 'gitdir: ../../bakery-orders/.git/worktrees/quiet-harbor\n')
  assert.equal(projectName(worktree), 'bakery-orders')
  writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(root, 'flour.git', 'worktrees', 'quiet-harbor')}\n`)
  assert.equal(projectName(worktree), 'flour')
  // An agent app keeps its scratch folder's history in git too; a worktree there is still its repository's.
  assert.equal(projectName(path.dirname(dir('scratch-workspaces', 'a', 'scratch-1a2b3c', '.git'))), null)
  const lent = dir('scratch-workspaces', 'a', 'quiet-harbor')
  writeFileSync(path.join(lent, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'quiet-harbor')}\n`)
  assert.equal(projectName(lent), 'bakery-orders')
})

test('a folder that is gone is named from its path, and a scratch folder is no project', () => {
  const names = [
    ['/home/me/code/bakery', 'bakery'],
    ['C:\\Users\\me\\code\\bakery', 'bakery'],
    ['/home/me/code/bakery/.claude/worktrees/quiet-harbor-1a2b3c/web', 'bakery'],
    ['C:\\Users\\me\\code\\bakery\\.claude\\worktrees\\quiet-harbor-1a2b3c', 'bakery'],
    ['/home/me/.codex/worktrees/1a2b/bakery/web', 'bakery'],
    ['/home/me/code/bakery-worktrees/quiet-harbor', 'bakery'],
    ['/home/me/code/bakery-worktrees', 'bakery'],
    ['/home/me/.claude/projects/-home-me-code-bakery/memory', null],
    ['C:\\Users\\me\\AppData\\Roaming\\Claude\\notes', null],
    ['/home/me/Library/Application Support/Claude/scratch-workspaces/a/b/scratch-2031-03-04-1a2b3c', null],
    ['/private/tmp/invented/notes', null],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\notes', null],
    ['/home/me/Documents/Codex/2031-03-04/plan-the-week', null],
  ] as const
  assert.deepEqual(names.map(([dir]) => projectName(dir)), names.map(([, name]) => name))
})
