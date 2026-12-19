// What each agent session committed, read from its branch's history in its project folder only when the Agents screen
// asks, and never stored.
process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { agents, shipped } from '../../app/reader/agents.ts'
import { Reader } from '../../app/reader/queries.ts'
import { AgentStore } from '../../capture/agents/store.ts'
import type { AgentRecord } from '../../capture/agents/types.ts'
import { DB_FILE } from '../../capture/store.ts'
import { sessionCommits } from '../../retrieval/commits.ts'
import { Reader as RetrievalReader } from '../../retrieval/reader.ts'
import { HOUR, MIN, T0, rig, tmpDir } from '../storage/support.ts'

const CLAUDE = 'Co-Authored-By: Claude <noreply@anthropic.com>'

// Runs git as a person would, each step at its own time: a commit's reflog entry is stamped with its committer date.
function git(dir: string, at: number, ...args: string[]): void {
  const date = `@${Math.floor(at / 1000)} +0000`
  execFileSync('git', ['-C', dir, '-c', 'user.name=Avery Example', '-c', 'user.email=avery@example.com', '-c', 'commit.gpgsign=false', ...args], {
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    stdio: 'pipe',
  })
}

function repo(): string {
  const dir = path.join(tmpDir(), 'invented-web')
  mkdirSync(dir)
  git(dir, T0 - HOUR, 'init', '-q', '-b', 'main')
  git(dir, T0 - HOUR, 'commit', '-q', '--allow-empty', '-m', 'Start the invented website')
  git(dir, T0 - 50 * MIN, 'checkout', '-q', '-b', 'fix-login')
  return dir
}

const turns = [
  { start_wall_ms: T0, end_wall_ms: T0 + 30 * MIN },
  { start_wall_ms: T0 + HOUR, end_wall_ms: T0 + 90 * MIN },
]

test('a session shipped the commits made on its branch during its turns, newest first, with links gone and agents marked', async () => {
  const dir = repo()
  git(dir, T0 + 10 * MIN, 'commit', '-q', '--allow-empty', '-m', 'Fix login on Safari https://bugs.example.com/42', '-m', CLAUDE)
  git(dir, T0 + 40 * MIN, 'commit', '-q', '--allow-empty', '-m', 'A commit between its turns')
  git(dir, T0 + 65 * MIN, 'commit', '-q', '--allow-empty', '-m', 'Add login test')
  git(dir, T0 + 70 * MIN, 'commit', '-q', '--amend', '--allow-empty', '-m', 'Add a login test')
  // Work that lands on main during the session and comes onto the branch with a rebase is not the session's.
  git(dir, T0 + 72 * MIN, 'checkout', '-q', 'main')
  git(dir, T0 + 73 * MIN, 'commit', '-q', '--allow-empty', '-m', 'Someone else’s work on main')
  git(dir, T0 + 74 * MIN, 'checkout', '-q', 'fix-login')
  git(dir, T0 + 75 * MIN, 'rebase', '-q', 'main')
  git(dir, T0 + 80 * MIN, 'commit', '-q', '--allow-empty', '--author', 'dependabot[bot] <support@github.com>', '-m', 'Bump an invented package')
  git(dir, T0 + 2 * HOUR, 'commit', '-q', '--allow-empty', '-m', 'A commit after it')
  assert.deepEqual(await sessionCommits(dir, 'fix-login', turns), {
    commits: [
      { subject: 'Bump an invented package', at_ms: T0 + 80 * MIN, agent: true },
      { subject: 'Add a login test', at_ms: T0 + 70 * MIN, agent: false },
      { subject: 'Fix login on Safari', at_ms: T0 + 10 * MIN, agent: true },
    ],
  })
})

test('a session says why its commits can’t be shown: no git, its folder gone or its branch gone; outside a repository it has none', async () => {
  const dir = repo()
  assert.deepEqual(await sessionCommits(null, 'fix-login', turns), { commits: [] })
  assert.deepEqual(await sessionCommits(path.join(dir, 'gone'), 'fix-login', turns), { unavailable: 'folder' })
  assert.deepEqual(await sessionCommits(tmpDir(), 'fix-login', turns), { commits: [] })
  assert.deepEqual(await sessionCommits(dir, 'deleted-branch', turns), { unavailable: 'branch' })
  const PATH = process.env.PATH
  process.env.PATH = tmpDir()
  try {
    assert.deepEqual(await sessionCommits(dir, 'fix-login', turns), { unavailable: 'git' })
  } finally {
    process.env.PATH = PATH
  }
})

// Every file in the folder, its history included, with its size and when it last changed.
function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => {
      const p = path.join(f.parentPath, f.name)
      const s = statSync(p)
      return `${path.relative(dir, p)} ${s.size} ${s.mtimeMs}`
    })
    .sort()
}

test('reading a folder’s commits runs none of its own git config or hooks, and writes nothing to it', async () => {
  const dir = repo()
  git(dir, T0 + 10 * MIN, 'commit', '-q', '--allow-empty', '-m', 'Fix login')
  const marker = path.join(tmpDir(), 'ran').replaceAll('\\', '/')
  const trap = path.join(path.dirname(dir), 'trap.sh')
  writeFileSync(trap, `#!/bin/sh\necho "$0 $*" >> "${marker}"\n`)
  chmodSync(trap, 0o755)
  const hooks = path.join(path.dirname(dir), 'hooks')
  mkdirSync(hooks)
  for (const h of ['post-checkout', 'post-index-change', 'reference-transaction', 'pre-auto-gc', 'post-rewrite', 'fsmonitor-watchman']) {
    writeFileSync(path.join(hooks, h), readFileSync(trap))
    chmodSync(path.join(hooks, h), 0o755)
  }
  const sh = trap.replaceAll('\\', '/')
  for (const [k, v] of [
    ['core.fsmonitor', sh],
    ['core.hooksPath', hooks.replaceAll('\\', '/')],
    ['core.pager', sh],
    ['pager.log', sh],
    ['log.showSignature', 'true'],
    ['gpg.program', sh],
    ['trailer.co-authored-by.cmd', sh],
  ] as const)
    git(dir, T0, 'config', k, v)
  // A signed commit, so the signature check would run gpg.program.
  const body = execFileSync('git', ['-C', dir, 'cat-file', 'commit', 'HEAD'], { encoding: 'utf8' })
  const signed = body.replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n -----END PGP SIGNATURE-----\n\n')
  const sha = execFileSync('git', ['-C', dir, 'hash-object', '-t', 'commit', '-w', '--stdin'], { input: signed, encoding: 'utf8' }).trim()
  git(dir, T0 + 11 * MIN, 'update-ref', '-m', 'commit: Sign the fix', 'refs/heads/fix-login', sha)
  // The traps are live: plain git runs them, the signature check through gpg.program and status through core.fsmonitor.
  execFileSync('git', ['-C', dir, 'log', '-1'], { stdio: 'pipe' })
  execFileSync('git', ['-C', dir, 'status'], { stdio: 'pipe' })
  assert.match(readFileSync(marker, 'utf8'), /trap\.sh --keyid-format=long --status-fd=1 --verify /)
  assert.match(readFileSync(marker, 'utf8'), /trap\.sh 2 /)
  writeFileSync(marker, '')
  const before = snapshot(dir)
  assert.deepEqual(await sessionCommits(dir, 'fix-login', turns), {
    commits: [
      { subject: 'Sign the fix', at_ms: T0 + 11 * MIN, agent: false },
      { subject: 'Fix login', at_ms: T0 + 10 * MIN, agent: false },
    ],
  })
  assert.equal(readFileSync(marker, 'utf8'), '', 'no command from the folder’s config ran')
  assert.deepEqual(snapshot(dir), before, 'nothing in the folder changed')
})

function session(id: string, dir: string, start: number, end: number): AgentRecord[] {
  return [
    { t: 'session', session: id, origin: 'interactive', parent: null, client: 'cli', dir, branch: 'fix-login', at: start },
    { t: 'turn', key: `${id}-t`, session: id, dir, branch: 'fix-login', opener: 'user', start, replayed: false },
    { t: 'user', key: `${id}-u`, session: id, turn: `${id}-t`, act: 'prompt', basis: 'marked', at: start },
    { t: 'activity', key: `${id}-t`, session: id, at: end },
    { t: 'end', key: `${id}-t`, state: 'completed', at: end },
  ]
}

test('the Agents screen’s commits follow what deletion left of each session, fill in after its rows, and are never stored', async () => {
  const r = rig()
  const dir = repo()
  const canary = 'CANARY-commit-subject-6c1d'
  git(dir, T0 + 10 * MIN, 'commit', '-q', '--allow-empty', '-m', 'Fix login', '-m', CLAUDE)
  git(dir, T0 + 50 * MIN, 'commit', '-q', '--allow-empty', '-m', canary)
  const store = new AgentStore(r.store.database)
  store.withheld = () => r.storage.withheld()
  store.apply('claude_code', session('fixer', dir, T0, T0 + HOUR))
  r.clock.t = T0 + 5 * HOUR
  await r.storage.deleteRange(T0 + 40 * MIN, T0 + 2 * HOUR).done
  r.store.flush()
  const db = new Database(path.join(r.dir, DB_FILE), { readonly: true })
  const src = { record: new Reader(db, () => r.clock.t), finder: new RetrievalReader(db) }
  assert.ok(!('commits' in agents.agents(src, { q: 'agents' })![0]!), 'the rows come without git')
  const fixer = (await shipped(src))!['Claude Code|fixer']!
  assert.deepEqual('commits' in fixer && fixer.commits, [{ subject: 'Fix login', at_ms: T0 + 10 * MIN, agent: true }])
  assert.match(fixer.note, /\nCommits made during the session:\n- Fix login \(.+\)\nTo pick it up, run this in /)
  db.close()
  r.close()
  const files = readdirSync(r.dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
  for (const f of files) assert.ok(!readFileSync(path.join(f.parentPath, f.name)).includes(canary), `${f.name} holds no commit message`)
  assert.ok(existsSync(path.join(r.dir, DB_FILE)))
})
