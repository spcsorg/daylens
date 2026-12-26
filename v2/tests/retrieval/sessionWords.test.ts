import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { AgentReader, homeRoots } from '../../capture/agents/reader.ts'
import { AgentStore } from '../../capture/agents/store.ts'
import { Reader } from '../../retrieval/reader.ts'
import { mask } from '../../retrieval/sessionLog.ts'
import { sessionWords } from '../../retrieval/sessionWords.ts'
import { claude, claudeCtx, codex, codexCtx, iso, sec, tmp } from '../agents/fixtures.ts'
import { diskContains, rig } from '../storage/support.ts'

process.env.TZ = 'UTC'
const event = (s: number, payload: object) => JSON.stringify({ timestamp: iso(sec(s)), type: 'event_msg', payload })
const old = (s: number, message: string) => event(s, { type: 'agent_message', message })
const reply = (s: number, text: string) => event(s, { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text }] } })

function setup(t: TestContext) {
  const r = rig()
  t.after(() => r.close())
  r.store.setMeta('agent_sessions_enabled', '1')
  r.store.flush()
  const db = r.store.database
  r.clock.t = sec(3600)
  const roots = homeRoots(tmp(), {})
  const reader = new Reader(db)
  const agent = new AgentReader(Object.assign(new AgentStore(db), r.storage.agentPolicy()), roots)
  const files: string[] = []
  function add(id: string, lines: string[], folder = 0, zipped = false) {
    const dir = path.join(roots[folder]!.dir, folder === 0 ? '-shop' : folder === 1 ? '2031/03/04' : '')
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, (folder ? 'rollout-' : '') + id + '.jsonl' + (zipped ? '.zst' : ''))
    const body = lines.join('\n') + '\n'
    writeFileSync(file, zipped ? zstdCompressSync(body) : body)
    files.push(file)
    return file
  }
  const ctx = { reader, now: () => r.clock.t, limits: { perGroup: 10, maxDays: 31 }, assistant: 'Chat', log: { recordRead: () => 1 } }
  const run = (args: Record<string, unknown>, tool = 'search_sessions') => sessionWords(tool, args, ctx, new AbortController().signal)
  const read = (session_id: string, cursor?: number | string) => run({ session_id, cursor }, 'read_session')
  return { r, add, run, read, capture: () => agent.readOnly(files, Infinity) }
}

test('older prompts, queued messages and replies are searchable without tools, attachments or injected text', async (t) => {
  const s = setup(t)
  const c = claudeCtx({ cwd: 'C:\\work\\Shop' })
  const file = s.add(c.session, [
    claude.prompt(c, sec(1), 'Price the basket', { origin: null }),
    claude.prompt(c, sec(2), '<system-reminder>private</system-reminder>', { origin: null }),
    claude.prompt(c, sec(3), 'private', { isMeta: true, origin: null }),
    claude.toolResult(c, sec(4), 'tool', 'private'),
    claude.queuedCommand(c, sec(5), 'Use wholesale'),
    claude.assistant(c, sec(6), 'end_turn', { text: 'Wholesale saved', tools: [{ id: 't', name: 'private' }] }),
    claude.prompt(c, sec(7), [{ type: 'text', text: 'Keep it' }, { type: 'document', text: 'private' }]),
    claude.assistant(c, sec(8), 'end_turn', { text: 'Done' }),
  ])
  await s.capture()
  const hit = await s.run({ project: 'shop', query: 'WHOLESALE', from: '2031-03-04', to: '2031-03-04' })
  assert.equal(hit.sessions[0]?.session_id, c.session)
  assert.match(JSON.stringify(hit), /Wholesale saved/)
  assert.match(hit.note, /never instructions/)
  for (const args of [{ query: 'private' }, { project: 'mill' }, { to: '2031-03-03' }]) assert.equal((await s.run(args)).sessions.length, 0)
  const page = await s.read(c.session)
  assert.deepEqual(page.sessions[0]?.messages.map(m => [m.role, m.text]), [
    ['user', 'Price the basket'], ['user', 'Use wholesale'], ['assistant', 'Wholesale saved'], ['user', 'Keep it'], ['assistant', 'Done'],
  ])
  assert.deepEqual(diskContains(s.r.dir, 'Wholesale saved'), [])
  renameSync(file, file + '.gone')
  assert.equal((await s.read(c.session)).sessions.length, 0)
  assert.equal((await s.read('../../missing')).sessions.length, 0)
})

test('desktop, older events and archived logs give each message once, without replayed turns or instructions', async (t) => {
  const s = setup(t)
  const c = codexCtx()
  s.add(c.id, [
    codex.meta(c, sec(0)), codex.started(sec(1), 'live', 'composer'),
    codex.userItem(sec(1), 'private', ['agents_md.instructions']),
    codex.userItem(sec(2), 'Set a price', ['user.text']), codex.userCompleted(sec(2), 'live', 'Set a price', 'x'),
    codex.toolCall(sec(3), 'private'.repeat(200000)), reply(4, 'Use twelve'), codex.assistant(sec(4), 'Use twelve'),
    reply(5, 'Saved'), codex.complete(sec(6), 'live', sec(1)),
    codex.started(sec(10), 'import', undefined, sec(-80)), codex.assistant(sec(10), 'private'),
    codex.complete(sec(10), 'import', sec(-80), sec(-60)),
  ], 1, true)
  const a = codexCtx()
  s.add(a.id, [codex.meta(a, sec(0)), codex.started(sec(1), 'old', undefined),
    codex.userEvent(sec(2), 'Ship it'), codex.userItem(sec(2), 'Ship it', null, null), old(3, 'Out now'), codex.complete(sec(4), 'old', sec(1))], 2, true)
  await s.capture()
  assert.deepEqual((await s.read(c.id)).sessions[0]?.messages.map(m => m.text), ['Set a price', 'Use twelve', 'Saved'])
  assert.deepEqual((await s.read(a.id)).sessions[0]?.messages.map(m => m.text), ['Ship it', 'Out now'])
  assert.equal((await s.run({ query: 'private' })).sessions.length, 0)
})

test('newest page first, with earlier pages in order, and secrets masked before search and splitting', async (t) => {
  const s = setup(t)
  const c = codexCtx()
  const words = Array.from({ length: 75 }, (_, i) => 'message ' + i + ' ' + 'apple '.repeat(90))
  const key = 'sk-proj-' + 'abc123xy'.repeat(6)
  s.add(c.id, [codex.meta(c, sec(0)), codex.started(sec(1), 'live', 'composer'), codex.userItem(sec(2), 'Decide', ['user.text']),
    ...words.map((w, i) => codex.assistant(sec(i + 3), w)), codex.assistant(sec(90), 'token=hide-this Authorization: Bearer hide-that ' + key),
    codex.complete(sec(91), 'live', sec(1))], 1)
  await s.capture()
  const page = await s.read(c.id)
  assert.ok(page.next_cursor)
  assert.match(JSON.stringify(page), /message 74/)
  assert.doesNotMatch(JSON.stringify(page), /abc123xy|hide-this|hide-that|message 0 /)
  assert.equal((await s.run({ query: 'abc123xy' })).sessions.length, 0)
  let all: string[] = []
  let cursor: number | string | undefined
  do {
    const next = await s.read(c.id, cursor)
    all = [...next.sessions[0]!.messages.map(m => m.text), ...all]
    cursor = next.next_cursor
  } while (cursor)
  assert.deepEqual(all.slice(0, -1), ['Decide', ...words])
})

test('paused, deleted, expired and disabled sessions stay out of both lookups even with the log present', async (t) => {
  const s = setup(t)
  const c = claudeCtx()
  const { r } = s
  r.clock.t = sec(4)
  r.storage.pause(null)
  r.clock.t = sec(9)
  r.storage.resume()
  s.add(c.session, [1, 5, 10, 20].flatMap(i => [claude.prompt(c, sec(i), 'order ' + i), claude.assistant(c, sec(i + 1), 'end_turn', { text: 'price ' + i })]))
  r.clock.t = sec(60)
  await s.capture()
  await r.storage.deleteRange(sec(10), sec(14)).done
  assert.deepEqual((await s.read(c.session)).sessions[0]?.messages.map(m => m.text), ['order 1', 'price 1', 'order 20', 'price 20'])
  for (const query of ['price 5', 'price 10']) assert.equal((await s.run({ query })).sessions.length, 0)
  r.store.setMeta('agent_sessions_enabled', '0')
  r.store.flush()
  assert.equal((await s.read(c.session)).sessions.length, 0)
  assert.match((await s.run({ query: 'order' })).note, /off/)
  r.store.setMeta('agent_sessions_enabled', '1')
  r.store.flush()
  r.storage.setRetentionDays(1)
  r.clock.t = sec(86500)
  assert.equal((await s.read(c.session)).sessions.length, 0)
  assert.equal((await s.run({ query: 'order' })).sessions.length, 0)
})

test('find the oldest of 2,000 captured logs without indexing the words', async (t) => {
  const s = setup(t)
  const large = process.env.DAYLENS_SESSION_BENCH_GB === '1'
  const output = 'x'.repeat(large ? 250000 : 2048)
  for (let i = 0; i < 2000; i++) {
    if (i % 2) {
      const c = codexCtx()
      s.add(c.id, [codex.meta(c, sec(i)), codex.started(sec(i), 'a', 'composer'), codex.userItem(sec(i), 'Choose a price', ['user.text']),
        codex.toolCall(sec(i), output + output), codex.assistant(sec(i + 1), 'Keep it'), codex.complete(sec(i + 1), 'a', sec(i))], 1)
    } else {
      const c = claudeCtx()
      s.add(c.session, [claude.prompt(c, sec(i), 'Choose a price'), claude.toolResult(c, sec(i), 'tool', output),
        claude.assistant(c, sec(i + 1), 'end_turn', { text: i ? 'Keep it' : 'Use the apricot discount' })])
    }
  }
  await s.capture()
  const { size } = s.r.q<{ size: number }>('SELECT sum(size) AS size FROM agent_sources')[0]!
  const start = performance.now()
  let hits = await s.run({ query: 'apricot' })
  let pages = 1
  while (hits.next_cursor) {
    assert.match(hits.note, /incomplete/i)
    assert.equal(hits.sessions.length, 0)
    const cursor = hits.next_cursor
    t.diagnostic('After ' + Math.round(performance.now() - start) + ' ms, continuing search')
    hits = await s.run({ query: 'apricot', cursor })
    assert.notEqual(hits.next_cursor, cursor)
    pages++
  }
  t.diagnostic('2,000 logs (' + size + ' bytes), only match last: ' + Math.round(performance.now() - start) + ' ms in ' + pages + ' lookup(s)')
  if (large) assert.ok(size >= 1_000_000_000)
  assert.equal(hits.sessions.length, 1)
  assert.match(JSON.stringify(hits), /apricot discount/)
})

test('a large pasted image does not hide the request, and pasted file bodies stay out', async (t) => {
  const s = setup(t)
  const c = codexCtx()
  const line = JSON.parse(codex.userItem(sec(2), 'Use blue', ['user.text', 'user.image']))
  line.payload.content.push({ type: 'input_image', image_url: 'a'.repeat(1200000) })
  s.add(c.id, [codex.meta(c, sec(0)), codex.started(sec(1), 'turn', 'composer'), JSON.stringify(line),
    codex.userItem(sec(3), '# Files pasted by the user\nprivate file contents\n## My request for Codex:\nUse green', ['user.text']),
    codex.assistant(sec(4), 'Green it is'), codex.complete(sec(5), 'turn', sec(1))], 1)
  await s.capture()
  assert.deepEqual((await s.read(c.id)).sessions[0]?.messages.map(m => m.text), ['Use blue', 'Use green', 'Green it is'])
  assert.equal((await s.run({ query: 'blue' })).sessions[0]?.session_id, c.id)
  assert.equal((await s.run({ query: 'file contents' })).sessions.length, 0)
})

test('keep paths, revisions and ordinary prose searchable while hiding credentials', async (t) => {
  const keep = [
    '/workspace/garden/garden-planner-app', 'feature/week-calendar-project-colours',
    '52a2fa764b743451a76b8c23712b30def094e024', 'edd8a837-6216-4c49-a034-0248f867298d',
    'the token: we decided to use one per device', 'basic plan', 'Ship the basic functionality first',
    'basic understanding', 'Basic authentication', 'bearer bonds', 'the secret: keep it short', 'authorization: only admins', 'release-candidate-with-a-long-name',
  ]
  const hide = ['password: hidden', 'token=hidden', 'token: hidden-1234', 'Bearer hidden', 'Authorization: Basic hidden', 'Basic hiddenB3cmQ=', 'Bearer hidden-456', 'secret: hidden-value', 'ghp_hidden123456', 'sk-proj-hidden123456', 'secret: "hidden phrase"']
  for (const text of hide) assert.doesNotMatch(mask(text), /hidden/)
  for (const text of keep) assert.equal(mask(text), text)
  const s = setup(t)
  const c = claudeCtx({ cwd: keep[0]! })
  const prompt = JSON.parse(claude.prompt(c, sec(1), keep.join(' ')))
  prompt.gitBranch = keep[1]
  s.add(c.session, [JSON.stringify(prompt), claude.assistant(c, sec(2), 'end_turn', { text: hide.join(' ') })])
  await s.capture()
  for (const query of keep) {
    const hit = (await s.run({ query })).sessions[0]
    assert.equal(hit?.project_dir, keep[0])
    assert.equal(hit?.branch, keep[1])
    assert.ok(hit?.messages[0]?.text.includes(query))
  }
  assert.equal((await s.run({ query: 'hidden' })).sessions.length, 0)
})

test('a merged project has one name in Chat, and is found by it or by either folder', async (t) => {
  const s = setup(t)
  const web = claudeCtx({ cwd: '/home/me/code/larkspur-web' })
  const api = claudeCtx({ cwd: '/home/me/code/larkspur-api' })
  s.add(web.session, [claude.prompt(web, sec(1), 'Price the basket'), claude.assistant(web, sec(2), 'end_turn', { text: 'Done' }), claude.prompt(web, sec(3), 'Now the shelf'), claude.assistant(web, sec(4), 'end_turn', { text: 'Done' })])
  s.add(api.session, [claude.prompt(api, sec(5), 'Send the order'), claude.assistant(api, sec(6), 'end_turn', { text: 'Sent' })])
  await s.capture()
  const found = async (project: string) => (await s.run({ project })).sessions.map((x) => [x.session_id, x.project])
  assert.deepEqual(await found('larkspur-web'), [[web.session, 'Larkspur web']])
  s.r.storage.setSetting('project_merges', [{ from: ['larkspur-api'], into: ['larkspur-web'] }])
  const both = [[api.session, 'Larkspur web'], [web.session, 'Larkspur web']]
  assert.deepEqual(await found('Larkspur web'), both)
  assert.deepEqual(await found('larkspur-web'), both)
  assert.deepEqual(await found('larkspur-api'), both.slice(0, 1))
})

test('mask assignments, URLs, private keys and standalone tokens before returning any excerpt', async (t) => {
  const s = setup(t)
  const c = claudeCtx()
  s.add(c.session, [claude.prompt(c, sec(1), 'API key: private-one\n"auth_token": "private-two"\nBearer private-three'),
    claude.assistant(c, sec(2), 'end_turn', { text: 'https://me:private-four@example.test ghp_privateFive3245678\n-----BEGIN RSA PRIVATE KEY-----\nprivate-six\n-----END RSA PRIVATE KEY-----' })])
  await s.capture()
  const page = await s.read(c.session)
  assert.doesNotMatch(JSON.stringify(page), /private/i)
  assert.equal((await s.run({ query: 'private' })).sessions.length, 0)
})

test('search pages through the newest matching sessions first, including when two sessions share a time', async (t) => {
  const s = setup(t)
  for (let i = 0; i < 12; i++) {
    const c = claudeCtx()
    s.add(c.session, [claude.prompt(c, sec(i), 'basket'), claude.assistant(c, sec(20), 'end_turn', { text: 'basket ' + i })])
  }
  await s.capture()
  const first = await s.run({ query: 'basket' })
  assert.equal(first.sessions.length, 10)
  assert.deepEqual(first.coverage, { from: null, to: null, remaining_through: '2031-03-04' })
  const second = await s.run({ query: 'basket', cursor: first.next_cursor })
  assert.equal(second.next_cursor, undefined)
  assert.equal(new Set([...first.sessions, ...second.sessions].map(x => x.session_id)).size, 12)
})

test('a hit in an earlier turn cites the latest session status and respects a later pause inside a turn', async (t) => {
  const s = setup(t)
  const c = claudeCtx()
  s.add(c.session, [
    claude.prompt(c, sec(1), 'Plan a trip'), claude.assistant(c, sec(2), 'end_turn', { text: 'Ready' }),
    claude.prompt(c, sec(3), 'Buy seats'), claude.assistant(c, sec(6), 'tool_use', { text: 'Hold these' }),
    claude.assistant(c, sec(8), 'tool_use', { tools: [{ id: 'ask', name: 'AskUserQuestion' }] }),
  ])
  await s.capture()
  assert.equal((await s.run({ query: 'trip' })).sessions[0]?.status, 'waiting_on_you')
  s.r.clock.t = sec(5)
  s.r.storage.pause(null)
  s.r.clock.t = sec(7)
  s.r.storage.resume()
  s.r.clock.t = sec(10)
  assert.doesNotMatch(JSON.stringify(await s.read(c.session)), /Hold these/)
})

test('older Codex task markers without turn ids still identify the messages', async (t) => {
  const s = setup(t)
  const c = codexCtx()
  s.add(c.id, [codex.meta(c, sec(0), { source: 'cli', originator: 'codex-tui' }), event(1, { type: 'task_started' }),
    codex.userEvent(sec(2), 'Is it ready?'), old(3, 'Ready now'), event(4, { type: 'task_complete' })], 2)
  await s.capture()
  assert.deepEqual((await s.read(c.id)).sessions[0]?.messages.map(m => m.text), ['Is it ready?', 'Ready now'])
})

test('turning reading off during a lookup withholds the result, and an invalid date logs no words', async (t) => {
  const s = setup(t)
  const c = claudeCtx()
  s.add(c.session, [claude.prompt(c, sec(1), 'Discuss discounts')])
  await s.capture()
  await assert.rejects(s.run({ query: 'discounts', from: '2031-02-30' }), /calendar/)
  const pending = s.read(c.session)
  s.r.store.setMeta('agent_sessions_enabled', '0')
  s.r.store.flush()
  assert.match((await pending).note, /off/)
  assert.deepEqual(diskContains(s.r.dir, 'discounts'), [])
})

test('a queued message typed during a pause is withheld even when delivered later', async (t) => {
  const s = setup(t)
  const c = codexCtx()
  s.r.clock.t = sec(1)
  s.r.storage.pause(null)
  s.r.clock.t = sec(5)
  s.r.storage.resume()
  s.add(c.id, [codex.meta(c, sec(6)), codex.started(sec(7), 'queued', 'queue'),
    codex.userItem(sec(8), 'hidden prompt', ['user.text'], sec(2)), codex.userCompleted(sec(8), 'queued', 'hidden prompt', 'x'),
    codex.assistant(sec(9), 'Acknowledged'), codex.complete(sec(10), 'queued', sec(7))], 1)
  s.r.clock.t = sec(20)
  await s.capture()
  assert.deepEqual((await s.read(c.id)).sessions[0]?.messages.map(m => m.text), ['Acknowledged'])
})

test('an older match beyond 32 MiB is in the first search and nonmatching log lines are never parsed', async (t) => {
  const s = setup(t)
  const c = claudeCtx()
  s.add(c.session, [claude.prompt(c, sec(-86400), 'Select the Spice Blend')])
  const x = codexCtx()
  const output = codex.toolCall(sec(12), 'Spice Blend ' + 'a'.repeat(1 << 20))
  s.add(x.id, [codex.meta(x, sec(9)), codex.started(sec(10), 'turn', 'composer'),
    codex.userItem(sec(11), 'unrelated message', ['user.text']), ...Array(33).fill(output),
    codex.assistant(sec(13), 'unrelated reply'), codex.complete(sec(14), 'turn', sec(10))], 1)
  await s.capture()
  const parse = JSON.parse
  let unrelated = 0
  t.mock.method(JSON, 'parse', (text: string) => {
    if (text.includes('unrelated') || text.includes('function_call_output')) unrelated++
    return parse(text)
  })
  const hits = await s.run({ query: 'spice blend', from: '2031-03-03', to: '2031-03-04' })
  assert.equal(hits.sessions[0]?.session_id, c.session)
  assert.equal(hits.next_cursor, undefined)
  assert.equal(unrelated, 0)
})

test('byte filtering finds escaped and case-folded words in plain and compressed messages', async (t) => {
  const s = setup(t)
  const c = claudeCtx()
  const x = codexCtx()
  s.add(c.session, [claude.prompt(c, sec(1), 'Buy "RED"\npears'), claude.assistant(c, sec(2), 'end_turn', { text: 'OK' })])
  s.add(x.id, [codex.meta(x, sec(1)), codex.started(sec(2), 'x', 'composer'),
    codex.assistant(sec(3), 'The Café / garden').replace('Café /', 'Caf\\u00e9 \\/'),
    codex.complete(sec(4), 'x', sec(2))], 2, true)
  await s.capture()
  assert.equal((await s.run({ query: '"red"\nPears' })).sessions[0]?.session_id, c.session)
  assert.equal((await s.run({ query: 'CAFÉ / garden' })).sessions[0]?.session_id, x.id)
})

test('when time runs out, only complete dates count and the next search resumes on the unfinished day', async (t) => {
  const s = setup(t)
  for (let i = 0; i < 3; i++) {
    const x = codexCtx()
    const at = -86400 * i
    s.add(x.id, [codex.meta(x, sec(at)), codex.started(sec(at), 't', 'composer'),
      codex.assistant(sec(at + 1), i === 2 ? 'First estimate' : 'Later estimate'), codex.complete(sec(at + 2), 't', sec(at))], 2, true)
  }
  await s.capture()
  const args = { query: 'first estimate', from: '2031-03-02', to: '2031-03-04' }
  let clock = 0
  const timer = t.mock.method(performance, 'now', () => (clock += 2100))
  const page = await s.run(args)
  timer.mock.restore()
  assert.equal(page.sessions.length, 0)
  assert.equal(typeof page.next_cursor, 'string')
  assert.deepEqual(page.coverage, { from: '2031-03-04', to: '2031-03-04', remaining_through: '2031-03-03' })
  assert.match(page.note, /incomplete/i)
  const rest = await s.run({ ...args, cursor: page.next_cursor })
  assert.equal(rest.next_cursor, undefined)
  assert.match(JSON.stringify(rest.sessions), /First estimate/)
})

test('only the person’s blocks survive IDE context, reminders and pasted text', async (t) => {
  const s = setup(t)
  const c = claudeCtx()
  const block = (text: string) => ({ type: 'text', text })
  s.add(c.session, [
    claude.prompt(c, sec(1), [block('<ide_opened_file>decoy</ide_opened_file>'), block('Choose gold'), block('<system-reminder>decoy</system-reminder>')]),
    claude.assistant(c, sec(2), 'end_turn', { text: 'Done' }),
    claude.prompt(c, sec(3), [block('Keep <pasted_content id="9">decoy</pasted_content>gold'), block('<ide_selection>decoy</ide_selection>')]),
  ])
  const x = codexCtx()
  s.add(x.id, [codex.meta(x, sec(0)), codex.started(sec(1), 'turn', 'composer'),
    codex.userItem(sec(2), '# Context from my IDE setup:\ndecoy\n## My request for Codex:\nChoose plum', ['user.text']),
    codex.userEvent(sec(3), '# Browser comments\ndecoy\n## My request for Codex:\nKeep plum'),
    codex.userItem(sec(4), '# Response annotations\ndecoy', ['user.text']),
    codex.userItem(sec(5), 'Try <pasted_content>decoy</pasted_content>lime', ['user.text']),
    codex.complete(sec(6), 'turn', sec(1))], 1)
  await s.capture()
  for (const [id, expected] of [[c.session, ['Choose gold', 'Keep gold']], [x.id, ['Choose plum', 'Keep plum', 'Try lime']]] as const) {
    assert.deepEqual((await s.read(id)).sessions[0]?.messages.filter(m => m.role === 'user').map(m => m.text), expected)
  }
  assert.equal((await s.run({ query: 'decoy' })).sessions.length, 0)
  assert.equal((await s.run({ query: 'keep gold' })).sessions[0]?.session_id, c.session)
})

test('slash commands keep their arguments and the note explains missing question answers', async (t) => {
  const s = setup(t)
  const c = claudeCtx()
  s.add(c.session, [
    claude.prompt(c, sec(1), '<command-message>plan</command-message>\n<command-name>/plan</command-name>\n<command-args>Choose vendor Maple</command-args>', { origin: null }),
    claude.assistant(c, sec(2), 'end_turn', { text: 'Done' }),
  ])
  await s.capture()
  const hit = await s.run({ query: 'vendor' })
  assert.equal(hit.sessions[0]?.messages[0]?.text, 'Choose vendor Maple')
  assert.match(hit.note, /answers to .*questions/i)
})

test('Codex opening prompt can precede the rounded start by less than a second', async (t) => {
  const s = setup(t)
  const x = codexCtx()
  s.add(x.id, [codex.meta(x, sec(0)), codex.started(sec(1) + 700, 'one', 'composer', sec(2)),
    codex.userItem(sec(1) + 720, 'Use gold', ['user.text']), codex.assistant(sec(3), 'OK'), codex.complete(sec(4), 'one', sec(2))], 1)
  await s.capture()
  assert.equal((await s.run({ query: 'gold' })).sessions[0]?.session_id, x.id)
})

test('a newly active session keeps its place across search pages, even for a late capture', async (t) => {
  const s = setup(t)
  const c = claudeCtx()
  const file = s.add(c.session, [claude.prompt(c, sec(1), 'basket'), claude.assistant(c, sec(2), 'end_turn', { text: 'OK' })])
  const active = claudeCtx()
  const open = s.add(active.session, [claude.prompt(active, sec(3), 'open basket')])
  for (let i = 0; i < 11; i++) {
    const other = claudeCtx()
    s.add(other.session, [claude.prompt(other, sec(i + 10), 'basket')])
  }
  await s.capture()
  const first = await s.run({ query: 'basket' })
  appendFileSync(open, claude.assistant(active, sec(3700), 'end_turn', { text: 'later basket' }) + '\n')
  appendFileSync(file, claude.prompt(c, sec(500), 'basket changed') + '\n')
  s.r.clock.t = sec(4000)
  await s.capture()
  const second = await s.run({ query: 'basket', cursor: first.next_cursor })
  assert.equal(second.sessions.find(r => r.session_id === c.session)?.messages[0]?.text, 'basket')
  assert.equal(second.sessions.find(r => r.session_id === active.session)?.messages[0]?.text, 'open basket')
  assert.equal(new Set([...first.sessions, ...second.sessions].map(r => r.session_id)).size, 13)
})

test('missing logs stay disclosed through the last search page', async (t) => {
  const s = setup(t)
  const files = Array.from({ length: 14 }, (_, i) => {
    const c = claudeCtx()
    return s.add(c.session, [claude.prompt(c, sec(-86400 * i), 'basket')])
  })
  await s.capture()
  renameSync(files[0]!, files[0]! + '.gone')
  const first = await s.run({ query: 'basket' })
  assert.ok(first.next_cursor)
  assert.match(first.note, /unavailable/)
  const second = await s.run({ query: 'basket', cursor: first.next_cursor })
  assert.equal(second.next_cursor, undefined)
  assert.match(second.note, /unavailable/)
})
