// The Agents screen: today's sessions a person drove, with where each stands and its pickup note.
process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import path from 'node:path'
import { agents } from '../../app/reader/agents.ts'
import { Reader } from '../../app/reader/queries.ts'
import { AgentStore } from '../../capture/agents/store.ts'
import type { AgentRecord, SessionOrigin } from '../../capture/agents/types.ts'
import { DB_FILE } from '../../capture/store.ts'
import { Reader as RetrievalReader } from '../../retrieval/reader.ts'
import { HOUR, MIN, T0, rig } from '../storage/support.ts'

function session(id: string, start: number, end: number | null, o: { origin?: SessionOrigin; parent?: string; dir?: string } = {}): AgentRecord[] {
  const dir = o.dir ?? '/home/me/code/invented-project'
  return [
    { t: 'session', session: id, origin: o.origin ?? 'interactive', parent: o.parent ?? null, client: 'cli', dir, branch: 'fix-login', at: start },
    { t: 'turn', key: `${id}-t`, session: id, dir, branch: 'fix-login', opener: 'user', start, replayed: false },
    { t: 'activity', key: `${id}-t`, session: id, at: end ?? start + 5 * MIN },
    ...(end === null ? [] : [{ t: 'end', key: `${id}-t`, state: 'completed', at: end } as AgentRecord]),
  ]
}

test('the Agents screen lists today’s sessions a person drove, newest first, each with where it stands and its note', () => {
  const r = rig()
  const read = () => {
    r.store.flush()
    const db = new Database(path.join(r.dir, DB_FILE), { readonly: true })
    const src = { record: new Reader(db, () => r.clock.t), finder: new RetrievalReader(db) }
    return { rows: agents.agents(src, { q: 'agents' }), close: () => db.close() }
  }
  const before = read()
  assert.equal(before.rows, null, 'agent sessions were never read on this computer')
  before.close()
  const store = new AgentStore(r.store.database)
  store.apply('claude_code', [
    ...session('yesterday', T0 - 4 * HOUR, T0 - 3 * HOUR),
    ...session('done', T0 + HOUR, T0 + 2 * HOUR, { dir: '/home/me/code/invented-project/.claude/worktrees/quiet-harbor-1a2b3c' }),
    ...session('quiet', T0 + 3 * HOUR, null, { dir: 'C:\\Users\\me\\code\\invented-app' }),
    ...session('script', T0 + 3 * HOUR, T0 + 3 * HOUR + MIN, { origin: 'automated' }),
    ...session('helper', T0 + 2 * HOUR, T0 + 2 * HOUR + 30 * MIN, { origin: 'subagent', parent: 'done' }),
  ])
  r.clock.t = T0 + 5 * HOUR
  const { rows, close } = read()
  assert.deepEqual(rows!.map((s) => [s.session_id, s.project, s.status]), [
    ['quiet', 'Invented app', 'stalled'],
    ['done', 'Invented project', 'finished'],
  ])
  assert.equal(rows![1]!.last_ms, T0 + 2 * HOUR + 30 * MIN, 'its subagent ran on after it')
  assert.match(rows![1]!.note, /^Claude Code session done in \/home\/me\/code\/invented-project\/\.claude\/worktrees\/quiet-harbor-1a2b3c, on branch fix-login, started in a terminal\.\n/)
  assert.match(rows![1]!.note, /\nclaude --resume done$/)
  close()
  r.close()
})

test('a session still unfinished from last night stays listed, and one its subagent keeps working across midnight', () => {
  const r = rig()
  const midnight = T0 - HOUR
  new AgentStore(r.store.database).apply('claude_code', [
    ...session('asking', midnight - 30 * MIN, null),
    { t: 'wait', key: 'asking:q', session: 'asking', turn: 'asking-t', reason: 'question', start: midnight - 25 * MIN, end: null },
    ...session('lead', midnight - 40 * MIN, null),
    ...session('helper', midnight - 10 * MIN, null, { origin: 'subagent', parent: 'lead' }),
    { t: 'activity', key: 'helper-t', session: 'helper', at: midnight + 10 * MIN },
    ...session('done', midnight - 50 * MIN, midnight - 20 * MIN),
  ])
  r.clock.t = midnight + 12 * MIN
  r.store.flush()
  const db = new Database(path.join(r.dir, DB_FILE), { readonly: true })
  const rows = agents.agents({ record: new Reader(db, () => r.clock.t), finder: new RetrievalReader(db) }, { q: 'agents' })
  assert.deepEqual(rows!.map((s) => [s.session_id, s.status]), [
    ['lead', 'working'],
    ['asking', 'waiting_on_you'],
  ], 'yesterday’s finished session is not today’s')
  db.close()
  r.close()
})

test('a subagent resumes through the session at the top, though the one between them is outside the read', () => {
  const r = rig()
  new AgentStore(r.store.database).apply('claude_code', [
    ...session('lead', T0, null),
    { t: 'activity', key: 'lead-t', session: 'lead', at: T0 + 3 * HOUR },
    ...session('mid', T0, T0 + 10 * MIN, { origin: 'subagent', parent: 'lead' }),
    ...session('leaf', T0 + 2 * HOUR, null, { origin: 'subagent', parent: 'mid' }),
  ])
  r.store.flush()
  const db = new Database(path.join(r.dir, DB_FILE), { readonly: true })
  const work = new RetrievalReader(db).agentWork(T0 + HOUR, T0 + 4 * HOUR)!
  assert.deepEqual(work.map((s) => [s.session_id, s.root_session_id]), [['lead', 'lead'], ['leaf', 'lead']])
  db.close()
  r.close()
})

test('each row says when it next changes with nothing new recorded, and a read then shows the change', () => {
  const r = rig()
  const midnight = T0 + 23 * HOUR
  new AgentStore(r.store.database).apply('claude_code', [
    ...session('working', T0 + 4 * HOUR, null),
    { t: 'activity', key: 'working-t', session: 'working', at: T0 + 5 * HOUR - 5 * MIN },
    ...session('limited', T0 + 3 * HOUR, null),
    { t: 'wait', key: 'limited:limit', session: 'limited', turn: 'limited-t', reason: 'usage_limit', start: T0 + 3 * HOUR + 5 * MIN, end: null, until: T0 + 6 * HOUR },
    ...session('done', T0 + HOUR, T0 + 2 * HOUR),
    ...session('stuck', T0 - 10 * HOUR, null),
    // An earlier turn leaves the last day on its own, taking its commits with it.
    ...session('long', T0 - 20 * HOUR, T0 - 19 * HOUR),
    { t: 'turn', key: 'long-t2', session: 'long', dir: '/home/me/code/invented-project', branch: 'fix-login', opener: 'user', start: T0 + HOUR, replayed: false },
    { t: 'activity', key: 'long-t2', session: 'long', at: T0 + HOUR + 5 * MIN },
  ])
  r.store.flush()
  const db = new Database(path.join(r.dir, DB_FILE), { readonly: true })
  const read = (t: number) => {
    r.clock.t = t
    return Object.fromEntries(agents.agents({ record: new Reader(db, () => r.clock.t), finder: new RetrievalReader(db) }, { q: 'agents' })!.map((s) => [s.session_id, s]))
  }
  const now = read(T0 + 5 * HOUR)
  for (const s of Object.values(now)) assert.ok(s.changes_ms > T0 + 5 * HOUR, `${s.session_id} changes after now, so the screen never reads again at once`)
  const longNow = now.long!
  delete now.long
  assert.deepEqual(
    Object.fromEntries(Object.entries(now).map(([id, s]) => [id, [s.status, s.changes_ms]])),
    {
      working: ['working', T0 + 5 * HOUR + 15 * MIN],
      limited: ['usage_limit', T0 + 6 * HOUR],
      done: ['finished', midnight],
      stuck: ['stalled', T0 - 10 * HOUR + 5 * MIN + 24 * HOUR + 1],
    },
    'working turns stalled, the limit resets, a finished session leaves at midnight, and one past the last day leaves it',
  )
  assert.equal(read(now.working!.changes_ms - 1).working!.status, 'working')
  assert.equal(read(now.working!.changes_ms).working!.status, 'stalled')
  assert.match(read(now.limited!.changes_ms).limited!.note, /The limit reset at /)
  assert.equal(read(midnight).done, undefined)
  assert.equal(longNow.changes_ms, T0 - 19 * HOUR + 24 * HOUR + 1, 'its first turn leaves the last day')
  assert.equal(longNow.last_ms, T0 + HOUR + 5 * MIN)
  assert.ok(read(now.stuck!.changes_ms - 1).stuck)
  assert.equal(read(now.stuck!.changes_ms).stuck, undefined)
  db.close()
  r.close()
})
