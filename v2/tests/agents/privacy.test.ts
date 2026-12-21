import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs, { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { backfill, type BackfillResult } from '../../capture/agents/backfill.ts'
import { ClaudeParser } from '../../capture/agents/claude.ts'
import { CodexParser } from '../../capture/agents/codex.ts'
import { AgentReader, homeRoots } from '../../capture/agents/reader.ts'
import { AgentStore, STAGING_FILE } from '../../capture/agents/store.ts'
import { DB_FILE, Store } from '../../capture/store.ts'
import { Reader } from '../../retrieval/reader.ts'
import { search } from '../../retrieval/search.ts'
import { rig, T0 } from '../storage/support.ts'
import { app, focus } from '../support/lines.ts'
import { claude, claudeCtx, codex, codexCtx, sec, tmp } from './fixtures.ts'

const CANARIES = {
  prompt: 'CANARY-prompt-7f3a',
  queued: 'CANARY-queued-91bc',
  output: 'CANARY-tool-output-2d4e',
  reply: 'CANARY-reply-5a1f',
  title: 'CANARY-title-c0de',
  limit: 'CANARY-limit-notice-b3e9',
  codexPrompt: 'CANARY-codex-prompt-44aa',
  codexOutput: 'CANARY-codex-output-77ee',
}

test('the live agent reader keeps session text out of the database, search, logs and diagnostics', (t) => checkSessionPrivacy(t, false))
test('the startup agent backfill keeps session text out of staging, the live database, search, logs and diagnostics', (t) => checkSessionPrivacy(t, true))

function checkBytes(file: string, bytes: Buffer): void {
  for (const [what, canary] of Object.entries(CANARIES)) {
    assert.ok(!bytes.includes(canary) && !bytes.includes(canary, 0, 'utf16le'), `${what} leaked into ${file}`)
  }
}

async function checkSessionPrivacy(t: TestContext, useStartupWorker: boolean): Promise<void> {
  const home = tmp()
  const r = rig()
  const { dir: data, store } = r
  t.after(() => { if (store.database.open) r.close() })
  r.feed(focus(app('example.editor'), 'Apricot order notes', T0, 'app_changed'))
  store.flush()
  const c = claudeCtx()
  const cdir = path.join(home, '.claude', 'projects', '-p')
  mkdirSync(cdir, { recursive: true })
  writeFileSync(
    path.join(cdir, `${c.session}.jsonl`),
    [
      claude.queue(c, sec(0), 'enqueue', CANARIES.prompt),
      claude.prompt(c, sec(0), CANARIES.prompt),
      claude.assistant(c, sec(1), 'tool_use', { text: CANARIES.reply, tools: [{ id: 't', name: 'Bash' }] }),
      claude.queue(c, sec(2), 'enqueue', CANARIES.queued),
      claude.toolResult(c, sec(3), 't', CANARIES.output),
      claude.queuedCommand(c, sec(2), CANARIES.queued),
      claude.assistant(c, sec(4), 'end_turn', { text: CANARIES.reply }),
      claude.prompt(c, sec(5), CANARIES.prompt),
      claude.assistant(c, sec(6), 'stop_sequence', { text: CANARIES.limit, limit: { resetsAt: Math.floor(sec(3600) / 1000) } }),
      claude.meta(c, 'last-prompt', { lastPrompt: CANARIES.prompt }),
      claude.meta(c, 'custom-title', { customTitle: CANARIES.title }),
      claude.meta(c, 'ai-title', { aiTitle: CANARIES.title }),
    ].join('\n') + '\n',
  )
  const x = codexCtx()
  const xdir = path.join(home, '.codex', 'sessions', '2031', '03', '04')
  mkdirSync(xdir, { recursive: true })
  writeFileSync(
    path.join(xdir, `rollout-2031-03-04T20-00-00-${x.id}.jsonl`),
    [
      codex.meta(x, sec(0)),
      codex.started(sec(1), 't', 'composer'),
      codex.userItem(sec(1), CANARIES.codexPrompt, ['user.text']),
      codex.userCompleted(sec(1), 't', CANARIES.codexPrompt, 'client'),
      codex.toolCall(sec(2), CANARIES.codexOutput),
      codex.assistant(sec(3), CANARIES.reply),
      codex.complete(sec(4), 't', sec(1), sec(4)),
      `{${CANARIES.codexOutput}`,
    ].join('\n') + '\n',
  )
  const startup: { result?: BackfillResult; staging?: Map<string, Buffer>; discarded: Map<string, Buffer> } = { discarded: new Map() }
  let restoreRemoval: (() => void) | undefined
  if (useStartupWorker) {
    const prepare = store.database.prepare.bind(store.database)
    t.mock.method(store.database, 'prepare', (sql: string) => {
      // The worker has committed its last slice but still holds the WAL open when the merge attaches staging.
      if (sql === 'ATTACH DATABASE ? AS staging') {
        startup.staging = new Map(readdirSync(data).filter((f) => f.startsWith(STAGING_FILE)).map((f) => [f, readFileSync(path.join(data, f))]))
      }
      return prepare(sql)
    })
    const rm = fs.rmSync
    const removal = t.mock.method(fs, 'rmSync', (...[file, options]: Parameters<typeof rm>) => {
      if (typeof file === 'string' && path.dirname(file) === data && path.basename(file).startsWith(STAGING_FILE) && existsSync(file)) {
        startup.discarded.set(path.basename(file), readFileSync(file))
      }
      return rm(file, options)
    })
    syncBuiltinESMExports()
    restoreRemoval = () => {
      removal.mock.restore()
      syncBuiltinESMExports()
    }
  }
  const logs: string[] = []
  const log = (message: string) => logs.push(`${message}\n`)
  const policy = r.storage.agentPolicy()
  const agentStore = Object.assign(new AgentStore(store.database), policy)
  const reader = new AgentReader(agentStore, homeRoots(home, {}), {
    reconcileMs: 3_600_000,
    followUpMs: 3_600_000,
    log,
    ...(useStartupWorker ? { backfill: async (roots) => (startup.result = await backfill(store.database, data, roots, log, undefined, undefined, policy)).merged } : {}),
  })
  const streams = [process.stdout, process.stderr].map((stream) => {
    const write = stream.write
    return t.mock.method(stream, 'write', (chunk: string | Uint8Array, ...args: unknown[]) => {
      logs.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString())
      return Reflect.apply(write, stream, [chunk, ...args])
    })
  })
  try {
    await reader.start()
  } finally {
    try { await reader.stop() } finally {
      for (const stream of streams) stream.mock.restore()
      restoreRemoval?.()
    }
  }
  if (useStartupWorker) {
    const { result, staging } = startup
    assert.equal(result?.merged, true, 'startup must merge staging')
    assert.equal(result.children, 1, 'startup must use the backfill worker')
    assert.ok(result.child?.entrypoint?.endsWith(path.join('capture', 'agents', 'backfillMain.js')), 'the production worker must reply')
    assert.equal(result.child?.files_read, 2, 'the worker must read both logs')
    assert.equal(reader.stats.lines, 0, 'the live reader must not replay either log')
    assert.ok(staging?.get(STAGING_FILE)?.length, 'the staging database must exist at merge')
    assert.ok(staging.get(`${STAGING_FILE}-wal`)?.length, 'the staging WAL must exist at merge')
    for (const session of [c.session, x.id]) {
      assert.ok([...staging.values()].some((bytes) => bytes.includes(session)), 'each fixture session must reach staging')
    }
    for (const [file, bytes] of staging) checkBytes(file, bytes)
    assert.ok(startup.discarded.get(STAGING_FILE)?.length, 'the staging database must be inspected before it is removed')
    for (const [file, bytes] of startup.discarded) checkBytes(`discarded ${file}`, bytes)
    assert.ok(!readdirSync(data).some((f) => f.startsWith(STAGING_FILE)), 'the staging files must be removed after merge')
  }
  const sessions = [{ agent: 'claude_code', session_id: c.session }, { agent: 'codex', session_id: x.id }]
  assert.deepEqual(store.query('SELECT agent, session_id, project_dir, branch FROM agent_sessions ORDER BY agent'), [
    { ...sessions[0], project_dir: c.cwd, branch: 'main' },
    { ...sessions[1], project_dir: x.cwd, branch: 'main' },
  ])
  assert.deepEqual(store.query("SELECT DISTINCT agent, session_id FROM agent_turns WHERE end_state = 'completed' ORDER BY agent"), sessions)
  assert.deepEqual(store.query("SELECT DISTINCT agent, session_id FROM agent_events WHERE kind = 'user' ORDER BY agent"), sessions)
  const diagnostics = agentStore.health()
  const degraded = diagnostics.find((entry) => entry.agent === 'codex' && entry.state === 'degraded' && entry.reason === 'unreadable_lines')
  assert.ok(degraded?.detail, 'the malformed Codex record must produce diagnostics')
  assert.equal(JSON.parse(degraded.detail).bad, 1)
  const finder = Reader.open(path.join(data, DB_FILE))
  try {
    assert.equal(search(finder, 'Apricot', { perGroup: 5 }).windows[0]?.title, 'Apricot order notes')
    for (const canary of Object.values(CANARIES)) {
      const { pages, files, windows, hours } = search(finder, canary, { perGroup: 5 })
      assert.deepEqual([pages, files, windows, hours].flat(), [], `${canary} is searchable`)
      assert.equal(logs.join('').includes(canary), false, `${canary} leaked into logs`)
      assert.equal(JSON.stringify(diagnostics).includes(canary), false, `${canary} leaked into diagnostics`)
    }
  } finally {
    finder.close()
  }
  const check = () => {
    assert.ok(readdirSync(data).includes(DB_FILE), 'the live database must exist')
    for (const f of readdirSync(data)) checkBytes(f, readFileSync(path.join(data, f)))
  }
  assert.ok(statSync(path.join(data, `${DB_FILE}-wal`)).size, 'the live WAL must exist before closing')
  check()
  r.close()
  check()
}

test('tool output is never parsed: tool result lines are recognized from their first bytes', () => {
  const c = claudeCtx()
  const p = new ClaudeParser(c.session, null, null)
  const line = claude.toolResult(c, sec(1), 'toolu_1', CANARIES.output)
  const parse = JSON.parse
  const seen: string[] = []
  JSON.parse = ((text: string, reviver?: Parameters<typeof parse>[1]) => {
    seen.push(text)
    return parse(text, reviver)
  }) as typeof JSON.parse
  try {
    p.line(line, line.slice(0, 8192), line.slice(-8192))
  } finally {
    JSON.parse = parse
  }
  assert.equal(seen.some((s) => s.includes(CANARIES.output)), false)

  const x = new CodexParser('s', null)
  const out = codex.toolCall(sec(1), CANARIES.codexOutput)
  JSON.parse = ((text: string, reviver?: Parameters<typeof parse>[1]) => {
    seen.push(text)
    return parse(text, reviver)
  }) as typeof JSON.parse
  try {
    x.line(out, out.slice(0, 8192), out.slice(-8192))
  } finally {
    JSON.parse = parse
  }
  assert.equal(seen.some((s) => s.includes(CANARIES.codexOutput)), false)

  // A reply is classified from its first bytes too: its text is never decoded or parsed.
  const reply = codex.assistant(sec(2), CANARIES.reply)
  let decoded = false
  x.line(() => ((decoded = true), reply), reply.slice(0, 8192), reply.slice(-8192))
  assert.equal(decoded, false)
})

// The fingerprint this reader persisted before fingerprints were keyed.
function unkeyed(s: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ c, 0x5bd1e995)
  }
  return (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16)
}

test('persisted message fingerprints are keyed per install, owner-only, and cleared with the session', async () => {
  const home = tmp()
  const c = claudeCtx()
  const cdir = path.join(home, '.claude', 'projects', '-p')
  mkdirSync(cdir, { recursive: true })
  writeFileSync(path.join(cdir, `${c.session}.jsonl`), [claude.prompt(c, sec(0), 'go'), claude.assistant(c, sec(1), 'tool_use', { tools: [{ id: 't', name: 'Bash' }] }), claude.queue(c, sec(2), 'enqueue', 'yes')].join('\n') + '\n')
  const x = codexCtx()
  const xdir = path.join(home, '.codex', 'sessions', '2031', '03', '04')
  mkdirSync(xdir, { recursive: true })
  const xfile = path.join(xdir, `rollout-2031-03-04T20-00-00-${x.id}.jsonl`)
  writeFileSync(xfile, [codex.meta(x, sec(0)), codex.started(sec(1), 't', 'composer'), codex.userItem(sec(1), 'yes', ['user.text'])].join('\n') + '\n')
  const read = async (data: string) => {
    const store = new Store(data)
    const agents = new AgentStore(store.database)
    const reader = new AgentReader(agents, homeRoots(home, {}), { reconcileMs: 3_600_000, followUpMs: 3_600_000 })
    await reader.start()
    await reader.stop()
    const state = (agent: string) => JSON.parse(store.query<{ state: string }>('SELECT state FROM agent_sources WHERE agent = ?', agent)[0]!.state)
    return { store, agents, codex: state('codex').recentUsers as string[], claude: Object.keys(state('claude_code').queued) }
  }
  const data = tmp()
  const a = await read(data)
  const b = await read(tmp())
  assert.equal(a.codex.length, 1)
  assert.equal(a.claude.length, 1)
  assert.notEqual(a.codex[0], unkeyed('yes'))
  assert.notEqual(a.claude[0], unkeyed('yes'))
  assert.notEqual(a.codex[0], b.codex[0], 'another install fingerprints the same words differently')
  if (process.platform !== 'win32') assert.equal(statSync(path.join(data, 'agent-fingerprint.key')).mode & 0o777, 0o600)
  a.store.close()
  b.store.close()
  appendFileSync(xfile, [codex.tokens(sec(2)), codex.tokens(sec(3)), codex.userCompleted(sec(4), 't', 'yes', 'client')].join('\n') + '\n')
  const again = await read(data)
  assert.equal(again.store.query<{ n: number }>(`SELECT count(*) AS n FROM agent_events WHERE kind = 'user' AND agent = 'codex'`)[0]!.n, 1, 'the key survives a restart, so the copy still matches')
  again.agents.deleteSession('codex', x.id)
  again.agents.deleteSession('claude_code', c.session)
  const states = again.store.query<{ agent: string; state: string }>('SELECT agent, state FROM agent_sources').map((r) => [r.agent, JSON.parse(r.state)])
  for (const [agent, s] of states) assert.deepEqual(agent === 'codex' ? s.recentUsers : s.queued, agent === 'codex' ? [] : {})
  again.store.close()
})
