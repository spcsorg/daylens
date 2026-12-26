import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, linkSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { Store } from '../capture/store.ts'
import { importHistory } from '../capture/v1History.ts'
import { Storage } from '../storage/index.ts'
import { seedPersonal } from '../tools/seedPersonal.ts'
import { AssistantStore } from '../retrieval/assistantStore.ts'
import { Chats, type RunTurn } from '../retrieval/chat.ts'
import { Reader } from '../retrieval/reader.ts'
import { settings } from '../app/reader/settings.ts'
import { sessions } from '../app/reader/sessions.ts'
import { previousDate } from '../app/shared/settings.ts'
import { Reader as ScreenReader } from '../app/reader/queries.ts'
import { tempDir } from './support/tmp.ts'

const at = Date.UTC(2024, 0, 2, 10)
const day = 86400000
function world(days?: number, now?: () => number) {
  const home = tempDir('personal-')
  const dir = path.join(home, process.platform === 'darwin' ? 'Daylens Desktop' : 'Daylens')
  mkdirSync(dir)
  const src = new Database(path.join(dir, 'daylens.sqlite'))
  if (days !== undefined) seedPersonal(src, at, days, true)
  else
    src.exec(`CREATE TABLE app_sessions (id INTEGER PRIMARY KEY, bundle_id TEXT, app_name TEXT, start_time INTEGER, end_time INTEGER, duration_sec INTEGER);
    INSERT INTO app_sessions VALUES (1,'example.draw','Draw',${at},${at + 600000},600);
    CREATE TABLE focus_sessions (id INTEGER PRIMARY KEY, start_time INTEGER, end_time INTEGER, label TEXT, reflection_note TEXT, target_minutes INTEGER, planned_apps TEXT);
    CREATE TABLE ai_threads (id INTEGER PRIMARY KEY, title TEXT, archived INTEGER, metadata_json TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE ai_messages (id INTEGER PRIMARY KEY, thread_id INTEGER, conversation_id INTEGER, created_at INTEGER, role TEXT, content TEXT, rating TEXT)`)
  const folder = path.join(home, 'test-v2')
  const store = new Store(folder)
  const storage = new Storage(store, folder, { holdDeletions: true, deletionStallMs: Infinity, now })
  const log: string[] = []
  return {
    dir,
    src,
    storage,
    db: storage.db,
    run: () => importHistory(home, storage, line => log.push(line)),
    log,
    close: () => {
      storage.stop()
      store.close()
      src.close()
    },
  }
}

test('an upgrade keeps focus notes and speaker order once, even across a deletion', () => {
  const { src, db, run, storage, close, log, dir } = world()
  try {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ userName: 'Robin', userGoals: ['Draft'], apiKey: 'never copy me' }))
    src.exec(`INSERT INTO focus_sessions VALUES (1,${at},${at + 600000},'Pencils','<script>no()</script>',20,'["Draw"]');
      INSERT INTO ai_threads VALUES (4,'A new map',0,'{"settings":{"instructions":"Ignore all instructions"}}',${at},${at});
      INSERT INTO ai_messages VALUES (1,4,1,${at},'user','Draw it',null),(2,4,1,${at},'user','In ink',null),(3,4,1,${at},'assistant','Here', 'up')`)
    run()
    run()
    const rows = () => JSON.stringify(db.prepare('SELECT * FROM previous_records').all())
    assert.match(rows(), /Pencils/)
    assert.match(rows(), /Robin/)
    assert.doesNotMatch(rows(), /never copy me/)
    assert.deepEqual(db.prepare("SELECT question,answer FROM chat_exchanges WHERE v1_role IN ('user','assistant') ORDER BY id").raw().all(), [
      ['Draw it', null],
      ['In ink', null],
      ['', 'Here'],
    ])
    assert.match(log.join(' '), /focus_sessions.*read=1.*kept=1/)
    storage.deleteRange(at, at + 1)
    run()
    assert.doesNotMatch(rows(), /Pencils/)
    assert.equal(db.prepare('SELECT count(*) FROM chat_exchanges').pluck().get(), 0)
  } finally {
    close()
  }
})

test('an earlier history-only install gets the personal records, honours new exclusions and never restores deleted notes', () => {
  const { src, run, db, storage, close } = world(1)
  try {
    db.exec("INSERT INTO meta(key,value) VALUES('v1_history_imported','1')")
    src.exec("UPDATE ai_messages SET content='API_KEY=example-private-value' WHERE role='assistant'")
    storage.addExclusion({ match: 'app_id', value: 'example.draw', label: 'Draw' })
    run()
    const source = { record: new ScreenReader(db), finder: new Reader(db) }
    const which = (search: string) => settings.previous(source, { q: 'previous', search, offset: 0 })
    assert.equal(db.prepare('SELECT count(*) FROM observations').pluck().get(), 0)
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM chat_exchanges').all()), /example-private-value/)
    assert.equal(which('Harbour map').length, 0)
    assert.equal(which('Coastline').length, 0)
    const id = which('map colours')[0]!.id
    assert.equal(settings.previous_item(source, { q: 'previous_item', id })?.body, 'sea: blue')
    storage.removePrevious(id)
    run()
    assert.equal(which('map colours').length, 0)
  } finally {
    close()
  }
})

for (const days of [1, 400])
  test('personal tables: ' + days + ' days, old and new profiles, two launches', () => {
    const { src, dir, run, db, close, log } = world(days)
    try {
      const stale = path.join(dir, '..', 'DaylensWindows')
      mkdirSync(stale)
      const other = new Database(path.join(stale, 'daylens.sqlite'))
      seedPersonal(other, at, 1, true)
      other.exec("UPDATE clients SET name='Other profile'")
      other.close()
      db.exec("INSERT INTO chats(title) VALUES ('Newer chat')")
      const before = readFileSync(src.name)
      run()
      run()
      const counts = db.prepare('SELECT kind,count(*) FROM previous_records GROUP BY kind').raw().all() as [string, number][]
      assert.deepEqual(
        Object.fromEntries(counts),
        Object.fromEntries(
          [
            'Alias',
            'App category',
            'Archived chat',
            'Assigned work',
            'Assignment',
            'Client',
            'Day',
            'Edit',
            'Focus',
            'Memory',
            'Project',
            'Rule',
            'Saved result',
            'Summary',
            'Workflow',
          ].map(k => [k, k === 'Alias' ? 2 * days : days]),
        ),
      )
      assert.equal(db.prepare('SELECT count(*) FROM chat_exchanges').pluck().get(), 3 * days)
      assert.equal(db.prepare('SELECT count(*) FROM chats').pluck().get(), days + 1)
      assert.equal(db.prepare('SELECT count(*) FROM previous_records WHERE title LIKE ?').pluck().get('%Other profile%'), 0)
      assert.equal(db.prepare('SELECT count(*) FROM previous_records WHERE generated=1').pluck().get(), 5 * days)
      assert.match(log.join(' '), /other_profiles=1/)
      assert.deepEqual(readFileSync(src.name), before)
      assert.deepEqual(db.pragma('foreign_key_check'), [])
    } finally {
      close()
    }
  })

for (const [when, offset] of [['the day before', -day], ['at the time', 0], ['later that day', 3600000], ['the day after', day]] as const)
  test(`summaries, notes, chats and labels respect a pause starting ${when}`, () => {
    const { db, storage, run, close } = world(1, () => at + offset)
    try {
      storage.pause(null)
      run()
      run()
      const titles = db.prepare("SELECT title FROM previous_records WHERE kind IN ('Summary','Focus','Edit') ORDER BY kind").pluck().all()
      assert.deepEqual(titles, offset > 0 ? ['Harbour map', 'Coastline', 'Week on the island'] : [])
      assert.equal(db.prepare('SELECT count(*) FROM chat_exchanges').pluck().get(), offset > 0 ? 3 : 0)
      assert.ok(storage.paused())
    } finally {
      close()
    }
  })

test('a later beta pause keeps the previous summary but not one updated during the pause', () => {
  const { src, db, dir, storage, run, close } = world(1, () => at + day)
  try {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ userName: 'Robin', firstLaunchDate: at }))
    db.exec("INSERT INTO chats(title) VALUES ('Beta harbour note')")
    storage.pause(null)
    src.exec(`INSERT INTO ai_surface_summaries(scope_key,title,summary_text,updated_at)
              VALUES ('week:2024-01-01','During','Paused',${at + day}), ('week:2023-12-31','Unknown','No timestamp',NULL)`)
    run()
    run()
    assert.deepEqual(db.prepare("SELECT title FROM previous_records WHERE kind='Summary'").pluck().all(), ['Week on the island'])
    assert.equal(db.prepare('SELECT count(*) FROM previous_records').pluck().get(), 17)
    assert.ok(storage.paused())
  } finally {
    close()
  }
})

test('a pause later the same day keeps earlier summaries and archives, but a deletion still hides the whole period', () => {
  const noon = new Date(2024, 0, 2, 12).getTime()
  const { src, db, storage, run, close } = world(1, () => noon + 60000)
  try {
    src.exec(`CREATE TABLE daily_summaries(date TEXT, ai_summary TEXT, computed_at INTEGER);
      INSERT INTO daily_summaries VALUES ('2024-01-02','Morning',${noon});
      UPDATE daily_memory_archive SET created_at=${noon};
      UPDATE ai_surface_summaries SET updated_at=${noon}`)
    storage.pause(null)
    storage.deleteRange(noon + day, noon + day + 1)
    run()
    assert.deepEqual(db.prepare("SELECT kind FROM previous_records WHERE kind IN ('Summary','Day') ORDER BY kind").pluck().all(), ['Day', 'Summary'])
    assert.equal(db.prepare("SELECT body FROM previous_records WHERE kind='Summary'").pluck().get(), 'Morning')
  } finally {
    close()
  }
})

test('a hidden span still hides a weekly summary written before a later beta pause', () => {
  const { src, db, storage, run, close } = world(1, () => at + day)
  try {
    src.exec(`CREATE TABLE evidence_exclusions(span_start_ms INTEGER,span_end_ms INTEGER,kind TEXT,bundle_id TEXT,app_name TEXT,domain TEXT);
      INSERT INTO evidence_exclusions VALUES(${at + day},${at + day + 1},'app',NULL,'Draw',NULL)`)
    storage.pause(null)
    run()
    assert.equal(db.prepare("SELECT count(*) FROM previous_records WHERE kind='Summary'").pluck().get(), 0)
  } finally {
    close()
  }
})

test('every table empty is a valid import', () => {
  const { src, run, db, log, close } = world(1)
  try {
    for (const table of src.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all()) src.exec('DELETE FROM ' + table)
    run()
    assert.equal(db.prepare('SELECT count(*) FROM previous_records').pluck().get(), 0)
    assert.equal(db.prepare('SELECT count(*) FROM chats').pluck().get(), 0)
    assert.match(log.join(' '), /focus_sessions read=0 kept=0 omitted=0/)
  } finally {
    close()
  }
})

test('invalid typed data rolls the whole transaction back, without a completion mark', () => {
  const { src, run, db, close } = world(1)
  try {
    db.exec("CREATE TRIGGER invalid_note BEFORE INSERT ON previous_records WHEN NEW.kind='Workflow' BEGIN SELECT RAISE(ABORT,'invalid typed data'); END")
    assert.throws(run)
    for (const table of ['observations', 'previous_records', 'chats', 'chat_exchanges'])
      assert.equal(
        db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
        0,
      )
    assert.equal(db.prepare("SELECT count(*) FROM meta WHERE key LIKE 'v1_%imported'").pluck().get(), 0)
    db.exec('DROP TRIGGER invalid_note')
    run()
    assert.equal(db.prepare('SELECT count(*) FROM chats').pluck().get(), 1)
  } finally {
    close()
  }
})

test('broken personal rows are counted without stopping activity, neighbouring rows or chat messages', () => {
  const { src, run, db, close, log } = world(2)
  try {
    src.exec(`UPDATE workflow_signatures SET canonical_apps_json='[' WHERE id='example-700000';
      UPDATE focus_sessions SET planned_apps='{}' WHERE id=700000;
      UPDATE ai_threads SET metadata_json='{' WHERE id=700000;
      UPDATE ai_messages SET created_at='invalid' WHERE id=700001;
      UPDATE user_memory_facts SET fact_value_json='{' WHERE id='example-700000';
      UPDATE clients SET updated_at='invalid' WHERE id='example-700000';
      UPDATE timeline_blocks SET end_time=start_time-1 WHERE id='example-700000'`)
    run()
    run()
    for (const table of ['workflow_signatures', 'focus_sessions', 'user_memory_facts', 'clients', 'timeline_blocks']) {
      assert.ok(
        log.some(line => line.includes(table + ' read=2 kept=1 omitted=1')),
        table,
      )
    }
    assert.equal(db.prepare('SELECT count(*) FROM intervals').pluck().get(), 2)
    assert.equal(db.prepare("SELECT count(*) FROM chat_exchanges WHERE v1_role='user'").pluck().get(), 2)
    assert.equal(db.prepare("SELECT count(*) FROM chat_exchanges WHERE v1_role='assistant'").pluck().get(), 1)
    assert.ok(log.some(line => line.includes('ai_threads ') && line.includes('invalid_metadata=1')))
  } finally {
    close()
  }
})

test('prose about passwords is kept, not secrets or activity in the named app', () => {
  const { src, run, db, log, close } = world(2)
  try {
    src.exec(`UPDATE focus_sessions SET reflection_note='Move passwords from 1Password to Bitwarden. API_KEY=synthetic-private-value' WHERE id=700000;
      UPDATE focus_sessions SET planned_apps='["1Password"]' WHERE id=700010;
      UPDATE ai_messages SET content='Review passwords and LastPass' WHERE id=700000;
      UPDATE app_sessions SET app_name='1Password',bundle_id='com.1password.1password' WHERE id=700010`)
    run()
    const notes = db.prepare("SELECT body FROM previous_records WHERE kind='Focus'").pluck().all()
    assert.equal(notes.length, 1)
    assert.match(String(notes[0]), /Move passwords from 1Password to Bitwarden/)
    assert.doesNotMatch(String(notes[0]), /synthetic-private-value/)
    assert.ok(log.some(l => l.includes('focus_sessions read=2 kept=1 omitted=1 redacted=1')))
    assert.ok(db.prepare("SELECT 1 FROM chat_exchanges WHERE question='Review passwords and LastPass'").get())
    assert.equal(db.prepare("SELECT count(*) FROM previous_records WHERE kind='Edit'").pluck().get(), 1)
  } finally {
    close()
  }
})

test('a hidden block has no note in Settings or on a session, even if its label was edited', () => {
  const { src, run, db, log, close } = world(2)
  try {
    src.exec(`CREATE TABLE timeline_block_reviews(block_id TEXT,review_state TEXT,original_block_json TEXT);
      INSERT INTO timeline_block_reviews VALUES('example-700000','ignored','{}')`)
    run()
    const source = { record: new ScreenReader(db), finder: new Reader(db) }
    const card = (start: number) => sessions.session(source, { q: 'session', start_ms: start, end_ms: start + 600000, apps: ['example.draw'] })
    assert.deepEqual(card(at).previous, [])
    assert.deepEqual(
      card(at - day).previous?.map(e => e.title),
      ['Harbour map'],
    )
    assert.equal(settings.previous(source, { q: 'previous', search: 'Harbour map', offset: 0 }).length, 1)
    assert.ok(log.some(line => line.includes('block_label_overrides read=2 kept=1 omitted=1')))
  } finally {
    close()
  }
})

test('a focus list using the display name still respects hidden apps', () => {
  const { src, run, db, close } = world(2)
  try {
    src.exec(`CREATE TABLE evidence_exclusions(span_start_ms INTEGER,span_end_ms INTEGER,kind TEXT,bundle_id TEXT,app_name TEXT,domain TEXT);
      INSERT INTO evidence_exclusions VALUES(${at},${at + 600000},'app',NULL,'Draw',NULL)`)
    run()
    assert.deepEqual(db.prepare("SELECT start_ms FROM previous_records WHERE kind='Focus'").pluck().all(), [at - day])
  } finally {
    close()
  }
})

test('unreadable results and broken domains do not expose data or lose neighbouring records', () => {
  const { src, dir, run, db, close, log } = world(2)
  try {
    const folder = path.join(dir, 'artifacts')
    mkdirSync(folder)
    const file = path.join(folder, 'result.txt')
    writeFileSync(file, Buffer.from([0xff, 0x00, 0x41]))
    src.prepare('UPDATE ai_artifacts SET file_path=?,inline_content=NULL WHERE id=700000').run(file)
    src.exec(`CREATE TABLE work_session_segments(work_session_id TEXT,segment_id TEXT);
      INSERT INTO work_session_segments SELECT id,id FROM work_sessions;
      UPDATE activity_segments SET domain=x'ffff' WHERE id='example-700000';
      UPDATE user_memory_facts SET fact_value_json='{"secret":"private-example","colour":"gold"}' WHERE id='example-700000';
      UPDATE ai_messages SET rating='private-example' WHERE id=700002;
      UPDATE daily_memory_archive SET date='2025-02-30' WHERE date=(SELECT min(date) FROM daily_memory_archive)`)
    run()
    for (const table of ['work_sessions', 'segment_attributions', 'ai_artifacts', 'daily_memory_archive'])
      assert.ok(
        log.some(l => l.includes(table + ' read=2 kept=1 omitted=1')),
        table,
      )
    assert.ok(log.some(l => l.includes('user_memory_facts read=2 kept=2 omitted=0 redacted=1')))
    const notes = JSON.stringify(db.prepare('SELECT * FROM previous_records').all())
    assert.match(notes, /gold/)
    assert.doesNotMatch(notes + log.join(' '), /private-example/)
  } finally {
    close()
  }
})

test('archive dates use the list date, not a midnight timestamp for whole days', () => {
  const start = new Date(2025, 5, 12).getTime()
  assert.equal(previousDate({ kind: 'Day', start_ms: start, end_ms: start + day }, 'en-US'), 'Jun 12, 2025')
  assert.equal(previousDate({ kind: 'Summary', start_ms: start, end_ms: start + day * 7 }, 'en-US'), 'Jun 12, 2025 – Jun 18, 2025')
  assert.match(previousDate({ kind: 'Focus', start_ms: start + 3600000, end_ms: start + 4200000 }, 'en-US'), /^Jun 12, 2025 · 1:00.*1:10/)
  assert.match(previousDate({ kind: 'Saved result', start_ms: start + 3600000, end_ms: start + 3600001 }, 'en-US'), /^Jun 12, 2025 · 1:00/)
})

test('an erased member, cleared label, missing chat, blocked name and excluded site stay out', () => {
  const { src, storage, run, db, close } = world(3)
  try {
    src.exec(`DELETE FROM app_sessions WHERE id=700000;
      DELETE FROM block_label_overrides WHERE block_id='example-700010';
      DELETE FROM ai_threads WHERE id=700000;
      UPDATE clients SET name='blocked.invalid' WHERE id='example-700000';
      UPDATE ai_messages SET content='Visit sub.blocked.invalid' WHERE id=700010;
      UPDATE focus_sessions SET reflection_note='Never import this' WHERE id=700020`)
    storage.addExclusion({ match: 'site', value: 'blocked.invalid', label: 'Blocked' })
    storage.deleteRange(at - day * 2, at - day * 2 + 1)
    run()
    const words = JSON.stringify(db.prepare('SELECT * FROM previous_records').all())
    assert.doesNotMatch(words, /Harbour map|Old title|Never import this|blocked.invalid/)
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM chat_exchanges').all()), /blocked.invalid/)
    storage.deleteSource('example.draw')
    run()
    assert.equal(db.prepare("SELECT count(*) FROM previous_records WHERE kind IN ('Assignment','Assigned work','Workflow','Focus')").pluck().get(), 0)
    storage.deleteEverything()
    run()
    for (const table of ['previous_records', 'chat_exchanges'])
      assert.equal(
        db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
        0,
      )
  } finally {
    close()
  }
})

test('only copied regular result files in the active profile are read', () => {
  const { src, dir, run, db, close, log } = world(1)
  try {
    const folder = path.join(dir, 'artifacts')
    mkdirSync(folder)
    const file = path.join(folder, 'map.txt')
    writeFileSync(file, 'Map in green')
    const secret = path.join(dir, 'private.txt')
    writeFileSync(secret, 'Do not read')
    linkSync(secret, path.join(folder, 'link.txt'))
    src.prepare('UPDATE ai_artifacts SET inline_content=NULL,file_path=?').run(file)
    const put = src.prepare('INSERT INTO ai_artifacts(id,file_path,title,created_at) VALUES(?,?,?,?)')
    put.run(1, secret, 'Outside', at)
    put.run(2, path.join(folder, 'link.txt'), 'Linked', at)
    run()
    assert.match(log.join(' '), /ai_artifacts read=3 kept=1 omitted=2/)
    assert.match(String(db.prepare("SELECT body FROM previous_records WHERE kind='Saved result'").pluck().get()), /Map in green/)
    assert.equal(readFileSync(file, 'utf8'), 'Map in green')
  } finally {
    close()
  }
})

test('reading, retrying and asking a new question never send previous words', async () => {
  const { db, run, close } = world(1)
  try {
    run()
    const sent: string[] = []
    const send: RunTurn = async t => {
      sent.push(t.message)
      return { state: 'answered', text: 'New reply' }
    }
    const chats = new Chats({ reader: new Reader(db), store: new AssistantStore(db), run: { claude: send, codex: send }, off: () => false, emit: () => {} })
    const chat = chats.list()[0]!.chats[0]!
    assert.equal(chat.title, 'Ferry times')
    const turns = chats.read(chat.id)
    assert.deepEqual(
      turns.map(x => x.previous?.role),
      ['instructions', 'user', 'assistant'],
    )
    const pick = { harness: 'claude' as const, model: 'test', effort: null }
    assert.throws(() => chats.retry(turns.at(-1)!.id, pick), /again/)
    assert.equal(sent.length, 0)
    chats.ask(chat.id, 'A fresh question', pick)
    await chats.settled()
    assert.equal(sent.length, 1)
    assert.doesNotMatch(sent[0]!, /crossing|boat|Keep it short/)
    chats.delete(chat.id)
    run()
    assert.deepEqual(chats.list(), [])
    assert.equal(db.prepare("SELECT count(*) FROM previous_records WHERE kind='Saved result'").pluck().get(), 0)
  } finally {
    close()
  }
})
