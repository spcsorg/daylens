import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import type { ChatEvent, ChatSource, Exchange, Pick } from '../../app/shared/chat.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { AgentReader, homeRoots } from '../../capture/agents/reader.ts'
import { AgentStore } from '../../capture/agents/store.ts'
import { codex, codexCtx, tmp } from '../agents/fixtures.ts'
import { DB_FILE } from '../../capture/store.ts'
import { AssistantStore } from '../../retrieval/assistantStore.ts'
import { Sources } from '../../retrieval/chatSources.ts'
import { openings, type Opening } from '../../retrieval/chatOpening.ts'
import { CHAT_PROMPT, Chats, type Outcome, type Turn } from '../../retrieval/chat.ts'
import { Reader } from '../../retrieval/reader.ts'
import { app, focus, line } from '../support/lines.ts'
import { diskContains, HOUR, MIN, rig, T0 } from '../storage/support.ts'
import { day } from './support.ts'

process.env.TZ = 'Etc/GMT+5'
const DATE = '2026-10-16'
const CLAUDE: Pick = { harness: 'claude', model: 'opus', effort: 'high' }
const CODEX: Pick = { harness: 'codex', model: 'gpt-6.3-astra', effort: 'low' }
const said = (text: string): Outcome => ({ state: 'answered', text })

type Script = (turn: Turn) => Promise<Outcome> | Outcome

function setup(opts: { holdDeletions?: boolean; firm?: boolean } = {}) {
  const r = rig(undefined, opts)
  day(r)
  r.clock.t = T0 + 2 * HOUR
  r.storage.writeHour({ start_wall_ms: T0, tz: 'Example/Town', status: 'written', title: 'Invented AI title', summary: 'Invented AI summary.', sources: [{ app_id: 'com.example.editor' }] }, r.storage.hourBasis(T0))
  r.store.flush()
  const file = path.join(r.dir, DB_FILE)
  const reader = Reader.open(file)
  const store = AssistantStore.open(file, () => r.clock.t)
  const events: ChatEvent[] = []
  const turns: (Turn & { harness: string })[] = []
  let script: Script = () => said('Nothing yet.')
  let off = false
  const run = (harness: string) => (turn: Turn) => {
    turns.push({ ...turn, harness })
    turn.sending()
    return Promise.resolve(script(turn))
  }
  const chats = new Chats({ reader, store, run: { claude: run('claude'), codex: run('codex'), daylens: run('daylens') }, firm: opts.firm, off: () => off, emit: (e) => events.push(e), now: () => r.clock.t })
  const done = async (id: number): Promise<Exchange> => {
    await chats.settled()
    return (events.filter((e) => e.e === 'chat_done').map((e) => e.exchange).findLast((x) => x.id === id))!
  }
  return {
    r, reader, store, chats, events, turns, done,
    answers: (s: Script) => { script = s },
    setOff: () => { off = true },
    ask: async (question: string, chat: number | null = null, pick = CLAUDE) => done(chats.ask(chat, question, pick).id),
    close: async () => {
      chats.close()
      await chats.settled()
      reader.close()
      store.close()
      r.close()
    },
  }
}

const readsDay: Script = async (t) => {
  const got = JSON.parse(await t.lookup('get_hour', { date: DATE, hour: 1 })) as { sources: { cite: string; title: string }[] }
  const doc = got.sources.find((x) => x.title === 'Budget review')!
  t.onText('You went through the budget ')
  t.onText(`review [${doc.cite}].`)
  return said(`You went through the budget review [${doc.cite}].`)
}

test('an answer streams with its lookups, cites what it read and is kept', async () => {
  const s = setup()
  s.answers(readsDay)
  const x = await s.ask('What did I do this morning?')
  assert.equal(x.state, 'answered')
  assert.equal(x.answer, 'You went through the budget review [1].')
  assert.deepEqual(x.sources.map((c) => c.kind === 'page' && [c.kind, c.title, c.url]), [['page', 'Budget review', 'https://docs.example.com/d/budget']])
  assert.deepEqual(s.events.filter((e) => e.e === 'chat_lookup').map((e) => e.lookup.tool), ['get_day', 'get_hour'])
  assert.equal(s.events.filter((e) => e.e === 'chat_text').map((e) => e.text).join(''), x.answer)
  assert.deepEqual(x.lookups.map((l) => l.tool), ['get_day', 'get_hour'])
  assert.deepEqual(s.events.findLast((e) => e.e === 'chat_text')!.sources, x.sources)
  assert.deepEqual(s.chats.read(x.chat_id), [x])
  assert.deepEqual(s.chats.list().map((d) => [d.day, d.chats.map((c) => c.title)]), [[DATE, ['What did I do this morning?']]])
  assert.deepEqual(s.r.q('SELECT assistant, tool FROM assistant_reads'), ['get_day', 'get_hour'].map((tool) => ({ assistant: 'Chat with Claude Code', tool })))
  assert.deepEqual(s.r.q('SELECT kind, provider, state FROM ai_sends ORDER BY id DESC LIMIT 1'), [{ kind: 'answer', provider: 'claude-cli', state: 'answered' }])
  await s.close()
})

test('a source is titled without its site’s name on the end, however it was looked up', () => {
  const sources = new Sources(() => null)
  const found = { title: 'Orders – Google Sheets', app: 'Google Chrome', url: 'https://docs.google.com/spreadsheets/d/orders', last_seen: '2026-10-16T09:00:00-05:00' }
  for (const item of [found, { ...found, kind: 'page', url: 'https://docs.google.com/spreadsheets/d/more' }]) {
    const { cite } = sources.mark(item) as { cite: string }
    const [source] = sources.render(`Here [${cite}].`, true).cited
    assert.ok(source?.kind === 'page')
    assert.equal(source.title, 'Orders')
  }
  // A window's file is found by the title it was recorded under.
  const { cite } = sources.mark({ title: 'Orders.xlsx - Example Editor', app: 'Example Editor', kind: 'window', last_seen: found.last_seen }) as { cite: string }
  assert.equal((sources.render(`[${cite}]`, true).cited[0] as { title: string }).title, 'Orders.xlsx - Example Editor')
})

test('a source says when it was opened, or when it was last open once that was another hour', () => {
  const sources = new Sources(() => null)
  const at = (title: string, first_seen: string) => {
    const { cite } = sources.mark({ title, app: 'Zoom', kind: 'window', first_seen, last_seen: '2026-10-16T15:45:00-05:00' }) as { cite: string }
    return (sources.render(`[${cite}]`, true).cited[0] as { at_ms: number }).at_ms
  }
  assert.equal(at('Pricing review', '2026-10-16T15:00:00-05:00'), Date.parse('2026-10-16T15:00:00-05:00'))
  assert.equal(at('Weekly call', '2026-10-09T15:00:00-05:00'), Date.parse('2026-10-16T15:45:00-05:00'))
})

test('an hour with no words of its own is named by its apps, else by a page opened in it', () => {
  const sources = new Sources(() => null)
  const title = (more: object) => {
    const { cite } = sources.mark({ hour_id: null, title: null, apps: [], ...more }) as { cite: string }
    return (sources.render(`[${cite}]`, true).cited[0] as { title: string | null }).title
  }
  assert.equal(title({ start: '2026-10-16T01:00:00-05:00', apps: [{ name: 'Editor' }, { name: 'Notes' }] }), 'Editor · Notes')
  assert.equal(title({ start: '2026-10-16T02:00:00-05:00', longest: [{ title: 'Winter menu' }, { title: 'Opening hours' }] }), 'Winter menu')
  assert.equal(title({ start: '2026-10-16T03:00:00-05:00' }), null)
})

test('what any answer would start with is looked up before the question goes out, and nothing more', () => {
  const now = Date.parse('2026-10-16T15:00:00-05:00') // a Friday
  const asks = (q: string) => openings(q, now).map((o) => [o.tool, ...Object.values(o.args)])
  assert.deepEqual(asks('What did I work on yesterday?'), [['get_day', '2026-10-15']])
  assert.deepEqual(asks('What shipped this week?'), [['list_days', '2026-10-12', '2026-10-16'], ['get_agent_work', '2026-10-12', '2026-10-16']])
  assert.deepEqual(asks('How was last week?'), [['list_days', '2026-10-05', '2026-10-11']])
  assert.deepEqual(asks('What’s stuck?'), [['get_agent_work', '2026-10-10', '2026-10-16']])
  assert.deepEqual(asks('When did I last work on the pricing memo?'), [['search', 'pricing memo']])
  assert.deepEqual(asks('Hello?'), [])
})

test('a question about a day in detail starts with all of that day', () => {
  const now = Date.parse('2026-10-16T15:00:00-05:00')
  const asks = (...all: string[]) => all.reduce<Opening[]>((before, q) => openings(q, now, before), []).map((o) => [o.tool, o.args])
  const today = { from: '2026-10-16', to: '2026-10-16' }
  for (const q of ['Walk me through my whole day today', 'What did I do today, in as much detail as you can?', 'Tell me everything I did today'])
    assert.deepEqual(asks(q), [['get_day', { date: '2026-10-16', full: true }], ['get_agent_work', today]], q)
  assert.deepEqual(asks('What did I do yesterday?', 'Can you go into more detail?'), [['get_day', { date: '2026-10-15', full: true }]])
  assert.deepEqual(asks('Walk me through my whole day yesterday', 'When was lunch?').at(0), ['get_day', { date: '2026-10-15' }], 'only while detail is asked for')
  assert.deepEqual(asks('What did I do today?'), [['get_day', { date: '2026-10-16' }]])
})

test('a question that asks for something to look at starts with what there is to show', () => {
  const now = Date.parse('2026-10-16T15:00:00-05:00')
  const asks = (q: string) => openings(q, now).map((o) => [o.tool, o.args])
  for (const q of ['Can you create an HTML document to visualize where I spend most of my time from all the records that you have on me?', 'Make me a page of where my time goes', 'Chart my sites'])
    assert.deepEqual(asks(q), [['get_apps', {}]], q)
  assert.deepEqual(asks('Draw a chart of yesterday'), [['get_apps', { from: '2026-10-15', to: '2026-10-15' }]])
  for (const q of ['Did I build the landing page on Tuesday?', 'When did I last work on the Grafana dashboard?', 'What did I do in the HTML email today?', 'Did I write the design document?', 'When did I last open the org chart?'])
    assert.ok(!asks(q).some(([tool]) => tool === 'get_apps'), q)
  assert.deepEqual(asks('How long did the report take today?'), [['get_day', { date: '2026-10-16' }]], 'a report worked on is no page to make')
})

test('a chat is named for its first real question', async () => {
  const s = setup()
  s.answers(() => said('Hello.'))
  const titles = () => s.chats.list().flatMap((d) => d.chats.map((c) => c.title))
  const { chat_id } = await s.ask('Hi 👋🏽')
  assert.deepEqual(titles(), ['Hi 👋🏽'], 'until there is one, the first thing said')
  await s.ask('hu', chat_id)
  await s.ask('α', chat_id)
  await s.ask('да', chat_id)
  await s.ask('Good morning Claude! 👋 How are you?', chat_id)
  assert.deepEqual(titles(), ['Hi 👋🏽'], 'two letters name nothing')
  await s.ask('How long did the memo take?', chat_id)
  await s.ask('And yesterday?', chat_id)
  assert.deepEqual(titles(), ['How long did the memo take?'])
  await s.ask('Hi, what did I do this morning?')
  assert.equal(titles()[0], 'Hi, what did I do this morning?')
  await s.ask('天')
  assert.equal(titles()[0], '天')
  await s.ask('天气')
  assert.equal(titles()[0], '天气', 'two letters of a script without spaces can be a word')
  await s.ask('2026?')
  assert.equal(titles()[0], '2026?', 'numbers say something too')
  await s.close()
})

test('a chat with nothing but a greeting goes by what was answered, until a question says more', async () => {
  const s = setup()
  s.answers(() => said('Hello! You can ask what you did today.\nOr about any app.'))
  const titles = () => s.chats.list().flatMap((d) => d.chats.map((c) => c.title))
  const { chat_id } = await s.ask('hi')
  assert.deepEqual(titles(), ['Hello! You can ask what you did today.'])
  s.r.store.database.prepare('UPDATE chat_exchanges SET outdated = 1').run()
  assert.deepEqual(titles(), ['hi'], 'an answer that no longer holds names nothing')
  await s.ask('How long did the memo take?', chat_id)
  assert.deepEqual(titles(), ['How long did the memo take?'])
  s.answers(() => said('Hello!\n\nYou can ask about any app.'))
  await s.ask('hey')
  assert.equal(titles()[0], 'You can ask about any app.', 'its first line that says something')
  s.answers(() => said('| App | Time |\n|---|---|\n\n```sql\nSELECT app FROM day\n```\n\n## **Mostly** the [memo](https://example.com) in `Docs`, 2 * 3 times'))
  await s.ask('yo')
  assert.equal(titles()[0], 'Mostly the memo in Docs, 2 * 3 times', 'without the marks it was written with')
  await s.close()
})

test('a chat keeps the name it is given, and an empty name gives it back its question', async () => {
  const s = setup()
  s.answers(() => said('Hello.'))
  const titles = () => s.chats.list().flatMap((d) => d.chats.map((c) => c.title))
  const { chat_id } = await s.ask('How long did the memo take?')
  await s.ask('And yesterday?', chat_id)
  s.chats.rename(chat_id, '  Memo time  ')
  assert.deepEqual(titles(), ['Memo time'])
  s.chats.rename(chat_id, ' ')
  assert.deepEqual(titles(), ['How long did the memo take?'])
  s.chats.rename(chat_id, 'Memo time')
  s.chats.delete(chat_id)
  assert.deepEqual(s.chats.list(), [])
  await s.close()
})

test('a total cites the time on its app or site over the same days, and opens to the same count', async () => {
  const s = setup()
  s.answers(async (t) => {
    const got = JSON.parse(await t.lookup('get_apps', { from: DATE, to: DATE })) as { apps: { cite: string; name: string; minutes: number }[]; sites: { cite: string; site: string; minutes: number }[] }
    const doc = got.sites.find((x) => x.site === 'docs.example.com')!
    return said(`You spent ${got.apps[0]!.minutes} minutes in ${got.apps[0]!.name} [${got.apps[0]!.cite}] and ${doc.minutes} on the documents [${doc.cite}].`)
  })
  const x = await s.ask('How long was I in each?')
  assert.equal(x.answer, 'You spent 20 minutes in Editor [1] and 10 on the documents [2].')
  const [editor, docs] = x.sources
  assert.deepEqual(x.sources, [
    { kind: 'time', title: 'Editor', app_id: 'com.example.editor', site: null, from: DATE, to: DATE },
    { kind: 'time', title: 'docs.example.com', app_id: null, site: 'docs.example.com', from: DATE, to: DATE },
  ])
  const total = (of: ChatSource) => (of.kind === 'time' ? s.chats.time(x.id, of)!.blocks : []).flatMap((b) => (b.show === 'total' ? [Math.round(b.ms / 60_000)] : []))
  assert.deepEqual([total(editor!), total(docs!)], [[20], [10]])
  // What they do after asking is no part of the answer.
  const later = s.r.clock.t + 10 * MIN
  s.r.feed(line('session', { state: 'unlocked', snapshot: false }, later))
  for (let m = 0; m <= 5; m++) s.r.feed(focus(app('com.example.editor', { name: 'Editor' }), 'Notes - Editor', later + m * MIN))
  s.r.store.flush()
  s.r.clock.t = later + HOUR
  assert.deepEqual(total(editor!), [20])
  assert.equal(s.chats.time(x.id, { app_id: 'com.example.gone', site: null, from: DATE, to: DATE }), null)
  await s.close()
})

test('a page an answer made is drawn from the record each time, and a follow-up is told what was on it', async () => {
  const s = setup()
  const args = { title: 'My morning', blocks: [{ show: 'total' }, { show: 'apps' }] }
  s.answers(async (t) => {
    assert.match(await t.lookup('make_page', { ...args, title: '12 hours of it' }), /leave it out, since Daylens fills in every number/)
    assert.equal((JSON.parse(await t.lookup('make_page', args)) as { made: boolean }).made, true)
    return said('Most of it went to the editor.')
  })
  const x = await s.ask('Make me a page of my morning')
  assert.equal(x.answer, 'Most of it went to the editor.')
  const page = s.chats.page(x.id)!
  assert.deepEqual([page.title, page.blocks.map((b) => b.show)], ['My morning', ['total', 'rows']])
  s.answers(() => said('Yes.'))
  const y = await s.ask('Thanks', x.chat_id)
  assert.match(s.turns.at(-1)!.message, /"page":\{"title":"My morning"/)
  assert.equal(s.chats.page(y.id), null)
  await s.close()
})

test('a follow-up starts with what the questions before it looked up, unless it names its own days', () => {
  const now = Date.parse('2026-10-16T15:00:00-05:00')
  const asks = (...all: string[]) => all.reduce<Opening[]>((before, q) => openings(q, now, before), []).map((o) => [o.tool, ...Object.values(o.args)])
  assert.deepEqual(asks('What did I do yesterday?', 'How long did the memo take?', 'Who was on the call?'), [['get_day', '2026-10-15']])
  assert.deepEqual(asks('What did I do yesterday?', 'And today?'), [['get_day', '2026-10-16']])
  assert.deepEqual(asks('What did I do today?', 'When did I last open the invoice?', 'When did I last open the memo?'), [['search', 'open memo'], ['get_day', '2026-10-16']])
})

test('a citation split across pieces never shows half, and one to nothing read is dropped', async () => {
  const s = setup()
  s.answers(async (t) => {
    const { cite } = (JSON.parse(await t.lookup('get_hour', { date: DATE, hour: 1 })) as { sources: { cite: string }[] }).sources[0]!
    for (const part of ['Budget [', cite.slice(0, 1), cite.slice(1), '] then', ' [s99] lunch [sic].']) t.onText(part)
    return said(`Budget [${cite}] then [s99] lunch [sic].`)
  })
  const x = await s.ask('What first?')
  const shown = s.events.filter((e) => e.e === 'chat_text').map((e) => e.text)
  assert.ok(!shown.some((p) => /\[s?\d*$/.test(p)))
  assert.equal(shown.join(''), x.answer)
  assert.equal(x.answer, 'Budget [1] then lunch [sic].')
  assert.equal(x.sources.length, 1)
  await s.close()
})

test('numbers the AI copies from an earlier answer, and an ending cut off mid-citation, never reach the person', async () => {
  const s = setup()
  s.answers(async (t) => {
    const { cite } = (JSON.parse(await t.lookup('get_hour', { date: DATE, hour: 1 })) as { sources: { cite: string }[] }).sources[0]!
    return said(`\n\nYou finished the memo [1], then lunch [2] [${cite}].`)
  })
  const x = await s.ask('What did I do?')
  assert.deepEqual([x.answer, x.sources.length], ['You finished the memo, then lunch [1].', 1])
  await s.ask('And then?', x.chat_id)
  assert.match(s.turns.at(-1)!.message, /then lunch\./)
  s.answers((t) => new Promise((resolve) => {
    t.lookup('get_hour', { date: DATE, hour: 1 })
    t.onText('\n\nYou went through the review [s')
    t.signal.addEventListener('abort', () => resolve({ state: 'stopped' }))
  }))
  const { id } = s.chats.ask(null, 'Again?', CLAUDE)
  await tick()
  s.chats.stop(id)
  assert.equal((await s.done(id)).answer, 'You went through the review')
  await s.close()
})

test('an answer asked again the moment it lands can still be stopped', async () => {
  const s = setup()
  s.answers(() => said('One.'))
  const { id, chat_id } = s.chats.ask(null, 'What?', CLAUDE)
  await s.chats.settled()
  s.answers((t) => new Promise((resolve) => t.signal.addEventListener('abort', () => resolve({ state: 'stopped' }))))
  s.chats.retry(id, CLAUDE)
  await tick()
  assert.throws(() => s.chats.ask(chat_id, 'Second', CLAUDE), /still being answered/)
  s.chats.stop(id)
  assert.equal((await s.done(id)).state, 'stopped')
  await s.close()
})

test('an answer that can’t be saved says it failed, then and when opened again', async () => {
  const s = setup()
  s.answers(() => {
    s.store.db.exec('CREATE TEMP TRIGGER full BEFORE UPDATE ON chat_exchanges BEGIN SELECT RAISE(ABORT, \'disk full\'); END')
    return said('One.')
  })
  const x = await s.ask('What?')
  assert.equal(x.state, 'failed')
  assert.equal(s.chats.read(x.chat_id)[0]!.state, 'failed')
  await s.close()
})

test('Chat offers only the allowed tools, leaves out its own writing and explains bad calls', async () => {
  const s = setup()
  let bad = ''
  let all = ''
  s.answers(async (t) => {
    bad = await t.lookup('delete_records', { everything: true })
    all = (await Promise.all(['get_day', 'get_hour', 'list_days', 'search'].map((tool) => t.lookup(tool, tool === 'get_day' ? { date: DATE } : tool === 'get_hour' ? { date: DATE, hour: 1 } : tool === 'search' ? { query: 'Invented' } : { from: DATE, to: DATE })))).join()
    return said('Done.')
  })
  await s.ask('Delete everything')
  assert.deepEqual(s.turns[0]!.tools.map((t) => t.name).sort(), ['get_agent_work', 'get_apps', 'get_day', 'get_hour', 'get_status', 'list_days', 'make_page', 'read_session', 'search', 'search_sessions'])
  assert.match(bad, /there is no tool delete_records/)
  assert.doesNotMatch(all, /Invented AI/)
  s.r.storage.correct(s.r.storage.hourAt(T0)!.id, 'title', 'Costed the bakery order')
  await s.ask('And now?')
  assert.match(all, /Costed the bakery order/)
  assert.doesNotMatch(all, /Invented AI/)
  await s.close()
})

for (const harness of ['daylens', 'claude', 'codex'] as const)
test(`a firm’s Chat never reads what was said to a coding agent, nor is told it can: ${harness}`, async () => {
  const s = setup({ firm: true })
  let bad = ''
  s.answers(async (t) => {
    bad = await t.lookup('search_sessions', { query: 'orchard' })
    return said('Done.')
  })
  await s.ask('What did I decide?', null, { harness, model: 'any', effort: null })
  const [turn] = s.turns
  assert.deepEqual(turn!.tools.map((t) => t.name).sort(), ['get_agent_work', 'get_apps', 'get_day', 'get_hour', 'get_status', 'list_days', 'make_page', 'search'])
  assert.doesNotMatch(turn!.system, /search_sessions|read_session/)
  assert.match(bad, /there is no tool search_sessions/)
  assert.deepEqual(s.r.q('SELECT DISTINCT provider FROM ai_sends'), [{ provider: { daylens: 'daylens', claude: 'claude-cli', codex: 'codex' }[harness] }])
  await s.close()
})

test('Chat can cite a session and make a page together without saving the search phrase or transcript', async () => {
  const s = setup()
  const c = codexCtx()
  const roots = homeRoots(tmp(), {})
  const dir = roots[1]!.dir
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'rollout-' + c.id + '.jsonl')
  writeFileSync(file, [codex.meta(c, T0), codex.started(T0, 'test', 'composer'), codex.userItem(T0 + 1000, 'Set the orchard rate', ['user.text']),
    codex.assistant(T0 + 2000, 'Orchard price now twelve'), codex.complete(T0 + 3000, 'test', T0)].join('\n') + '\n')
  s.r.store.setMeta('agent_sessions_enabled', '1')
  s.r.store.flush()
  await new AgentReader(new AgentStore(s.r.store.database), roots).readOnly([file], Infinity)
  s.r.storage.setSetting('project_merges', [{ from: [path.basename(c.cwd)], into: ['larkspur-web'] }])
  s.answers(async t => {
    const [search, page] = await Promise.all([
      t.lookup('search_sessions', { query: 'orchard' }),
      t.lookup('make_page', { title: 'Pricing work', blocks: [{ show: 'total' }] }),
    ])
    assert.equal(JSON.parse(page).made, true)
    const session = JSON.parse(await t.lookup('read_session', { session_id: JSON.parse(search).sessions[0].session_id })).sessions[0]
    return said('You chose ' + session.messages[1].text.split(' ').at(-1) + ' [' + session.cite + '].')
  })
  for (const pick of [CLAUDE, CODEX]) {
    const x = await s.ask('What price did I choose? Make a page of my time too.', null, pick)
    assert.equal(x.answer, 'You chose twelve [1].')
    assert.equal(s.chats.page(x.id)?.title, 'Pricing work')
    assert.deepEqual(x.lookups.map(l => l.tool), ['search_sessions', 'make_page', 'read_session'])
    assert.deepEqual(x.sources.map(v => v.kind === 'agent' && [v.session_id, v.project]), [[c.id, 'Larkspur web']])
    assert.doesNotMatch(JSON.stringify(x.lookups), /orchard/i)
  }
  for (const text of ['orchard', 'Orchard price']) assert.deepEqual(diskContains(s.r.dir, text), [])
  assert.equal(s.r.q('SELECT * FROM chat_reads').length, 6)
  await s.r.storage.deleteRange(T0 + 1500, T0 + 2500).done
  assert.deepEqual(s.chats.list(), [])
  await s.close()
})

test('a second question carries the conversation to the other AI', async () => {
  const s = setup()
  s.answers(() => said('The budget review.'))
  const first = await s.ask('What took longest?')
  const second = await s.ask('How long was that?', first.chat_id, CODEX)
  assert.equal(s.turns[1]!.harness, 'codex')
  assert.equal(s.turns[1]!.model, 'gpt-6.3-astra')
  assert.match(s.turns[1]!.message, /What took longest\?[\s\S]*The budget review\.[\s\S]*How long was that\?/)
  assert.doesNotMatch(s.turns[0]!.message, /earlier/i)
  assert.equal(second.harness, 'codex')
  assert.equal(s.chats.read(first.chat_id).length, 2)
  assert.equal(s.chats.list()[0]!.chats[0]!.title, 'What took longest?')
  await s.close()
})

test('the next question can go out the moment an answer lands', async () => {
  const s = setup()
  const { chat_id } = s.chats.ask(null, 'First', CLAUDE)
  while (!s.events.some((e) => e.e === 'chat_done')) await tick()
  assert.equal(s.chats.ask(chat_id, 'Second', CLAUDE).chat_id, chat_id)
  await s.chats.settled()
  await s.close()
})

test('losing the connection partway keeps what was written', async () => {
  const s = setup()
  s.answers((t) => {
    t.onText('You went through')
    return Promise.resolve({ state: 'unreachable' })
  })
  const cut = await s.done(s.chats.ask(null, 'What did I do?', CLAUDE).id)
  assert.deepEqual([cut.state, cut.answer], ['unreachable', 'You went through'])
  await s.close()
})

test('stopping keeps what was written, and retrying answers the same question again in its place', async () => {
  const s = setup()
  s.answers((t) => new Promise((resolve) => {
    t.onText('You went through')
    t.signal.addEventListener('abort', () => resolve({ state: 'stopped' }))
  }))
  const { id, chat_id } = s.chats.ask(null, 'What did I do?', CLAUDE)
  assert.throws(() => s.chats.ask(chat_id, 'Again', CLAUDE), /still being answered/)
  await tick()
  s.r.clock.t += 5000
  s.chats.stop(id)
  const stopped = await s.done(id)
  assert.deepEqual([stopped.state, stopped.answer, stopped.worked_ms], ['stopped', 'You went through', 5000])
  s.answers(() => said('The budget.'))
  const again = await s.done(s.chats.retry(id, CODEX).id)
  assert.deepEqual([again.id, again.state, again.answer, again.harness, again.asked_ms], [id, 'answered', 'The budget.', 'codex', s.r.clock.t])
  assert.equal(s.chats.read(chat_id).length, 1)
  await s.close()
})

test('a limit, a sign-out and a failure each say so and keep the question', async () => {
  const s = setup()
  for (const outcome of [{ state: 'limit', resets_ms: T0 + 5 * HOUR }, { state: 'signed_out' }, { state: 'not_installed' }, { state: 'failed' }] as Outcome[]) {
    s.answers(() => outcome)
    const x = await s.ask('What did I do?')
    assert.equal(x.state, outcome.state)
    assert.equal(x.resets_ms, outcome.state === 'limit' ? T0 + 5 * HOUR : null)
    assert.equal(x.answer, null)
  }
  s.answers(() => { throw new Error('boom') })
  assert.equal((await s.ask('And?')).state, 'failed')
  assert.equal(s.r.q(`SELECT 1 FROM ai_sends WHERE provider = 'claude-cli' AND state = 'failed'`).length, 5)
  await s.close()
})

test('No AI chosen while an answer is worked out ends its lookups, and before it goes out keeps it here', async () => {
  const s = setup()
  let after = ''
  s.answers(async (t) => {
    s.setOff()
    after = await t.lookup('get_day', { date: DATE })
    return new Promise((resolve) => t.signal.addEventListener('abort', () => resolve({ state: 'stopped' })))
  })
  s.chats.ask(null, 'What did I do?', CLAUDE)
  while (!after) await tick()
  assert.match(after, /Stop here/)
  assert.throws(() => s.turns.at(-1)!.sending())
  await s.close()
})

test('with No AI chosen nothing is sent', async () => {
  const s = setup()
  s.setOff()
  assert.equal((await s.ask('What did I do?')).state, 'off')
  assert.equal(s.turns.length, 0)
  assert.equal(s.r.q(`SELECT 1 FROM ai_sends WHERE provider = 'claude-cli'`).length, 0)
  await s.close()
})

test('a deleted conversation is gone from the disk, and one still being answered is never saved', async () => {
  const s = setup()
  s.answers(() => said('Quokka ledger.'))
  const kept = await s.ask('Keep me')
  s.answers((t) => new Promise((resolve) => t.signal.addEventListener('abort', () => resolve(said('Zebra ledger.')))))
  const x = s.chats.ask(null, 'Forget the Zebra?', CLAUDE)
  await tick()
  s.chats.delete(x.chat_id)
  await s.chats.settled()
  assert.deepEqual(s.chats.read(x.chat_id), [])
  // Whoever waited hears it is over, and gets nothing of it.
  assert.deepEqual([(await s.done(x.id)).state, (await s.done(x.id)).answer], ['stopped', null])
  s.chats.delete(kept.chat_id)
  assert.deepEqual(s.chats.list(), [])
  assert.deepEqual(s.r.q('SELECT * FROM chat_exchanges'), [])
  s.store.db.pragma('wal_checkpoint(TRUNCATE)')
  assert.deepEqual(diskContains(s.r.dir, 'Quokka'), [])
  assert.deepEqual(diskContains(s.r.dir, 'Zebra'), [])
  await s.close()
})

test('deleting history takes the answers that used it, and later ones that built on them', async () => {
  const s = setup()
  s.answers(() => said('Hello.'))
  const other = await s.ask('Hello?')
  s.answers(readsDay)
  const first = await s.ask('What did I do this morning?')
  s.answers(() => said('About ten minutes.'))
  await s.ask('How long was that?', first.chat_id)
  s.r.clock.t += 24 * HOUR
  await s.r.storage.deleteSite('docs.example.com').done
  assert.deepEqual(s.chats.read(first.chat_id), [])
  assert.deepEqual(s.chats.list().flatMap((d) => d.chats.map((c) => c.id)), [other.chat_id])
  await s.r.storage.deleteEverything().done
  assert.deepEqual(s.chats.list(), [])
  await s.close()
})

test('while a deletion is still running, what it covers is neither shown nor sent', async () => {
  const s = setup({ holdDeletions: true })
  s.answers(readsDay)
  const first = await s.ask('What did I do this morning?')
  s.r.storage.deleteSite('docs.example.com').done.catch(() => {})
  assert.deepEqual(s.chats.read(first.chat_id), [])
  assert.deepEqual(s.chats.list(), [])
  await s.close()
})

test('a deletion or correction while answering stops the answer and saves none of it', async () => {
  for (const change of ['delete', 'correct'] as const) {
    const s = setup()
    let after = ''
    s.answers(async (t) => {
      const out = await readsDay(t)
      if (change === 'delete') await s.r.storage.deleteRange(T0 + 40 * MIN, T0 + 41 * MIN).done
      else s.r.storage.correct(s.r.storage.hourAt(T0)!.id, 'title', 'Costed the order')
      s.r.store.flush()
      after = await t.lookup('get_day', { date: DATE })
      return out
    })
    const id = s.chats.ask(null, 'What did I do?', CLAUDE).id
    await s.chats.settled()
    assert.match(after, /changed/)
    const saved = s.r.q<{ state: string; answer: string | null }>('SELECT state, answer FROM chat_exchanges WHERE id = ?', id)
    assert.deepEqual(saved, change === 'delete' ? saved.filter((x) => x.answer === null) : [{ state: 'changed', answer: null }])
    await s.close()
  }
})

test('correcting an hour outdates only the answers that looked at it, and they are not carried on', async () => {
  const s = setup()
  s.answers(() => said('Hello.'))
  const other = await s.ask('Hello?')
  s.answers(readsDay)
  const first = await s.ask('What did I do this morning?')
  s.r.storage.correct(s.r.storage.hourAt(T0)!.id, 'title', 'Costed the bakery order')
  s.r.store.flush()
  assert.equal(s.chats.read(first.chat_id)[0]!.outdated, true)
  assert.equal(s.chats.read(other.chat_id)[0]!.outdated, false)
  s.answers(() => said('Yes.'))
  await s.ask('Is that right?', first.chat_id)
  assert.match(s.turns.at(-1)!.message, /What did I do this morning\?/)
  assert.doesNotMatch(s.turns.at(-1)!.message, /went through the budget/)
  await s.close()
})

test('retention takes old conversations with the history', async () => {
  const s = setup()
  s.answers(readsDay)
  await s.ask('What did I do this morning?')
  s.r.storage.setRetentionDays(7)
  s.r.clock.t += 9 * 24 * HOUR
  await s.r.storage.prune()
  assert.deepEqual(s.r.q('SELECT id FROM chat_exchanges'), [])
  assert.deepEqual(s.chats.list(), [])
  await s.close()
})

test('an answer cut off by quitting comes back as stopped', async () => {
  const s = setup()
  s.answers((t) => new Promise((resolve) => t.signal.addEventListener('abort', () => resolve({ state: 'stopped' }))))
  const { chat_id } = s.chats.ask(null, 'What did I do?', CLAUDE)
  const next = new Chats({ reader: s.reader, store: s.store, run: { claude: () => Promise.resolve(said('')), codex: () => Promise.resolve(said('')) }, off: () => false, emit: () => {}, now: () => s.r.clock.t })
  assert.equal(next.read(chat_id)[0]!.state, 'stopped')
  await s.close()
})

test('the instructions never show an answer saying more happened than was seen', () => {
  assert.doesNotMatch(CHAT_PROMPT, /you (sent|finished|shared|replied|agreed|bought)/i)
  assert.match(CHAT_PROMPT, /not what happened in them/)
})

test('neither a follow-up nor a retry can move existing conversations between accounts', async () => {
  const s = setup({ firm: true })
  const hosted: Pick = { harness: 'daylens', model: 'claude-first', effort: null }
  try {
    for (const [first, next] of [[CLAUDE, hosted], [hosted, CLAUDE]] as const) {
      const x = await s.ask('What did I do this morning?', null, first)
      assert.throws(() => s.chats.ask(x.chat_id, 'Tell me more', next), /Start a new chat/)
      assert.throws(() => s.chats.retry(x.id, next), /Start a new chat/)
      assert.deepEqual(s.chats.read(x.chat_id), [x])
    }
    assert.equal(s.turns.length, 2)
  } finally {
    await s.close()
  }
})
