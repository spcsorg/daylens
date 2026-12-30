import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { Reader } from '../../app/reader/queries.ts'
import { AgentStore } from '../../capture/agents/store.ts'
import { DB_FILE, Store } from '../../capture/store.ts'
import { app, focus, resetSeq } from '../support/lines.ts'
import { HOUR, MIN, rig, T0, tmpDir } from './support.ts'

const editor = app('example.editor')
const day = 24 * HOUR

function seed(times: number[]) {
  resetSeq()
  const r = rig()
  for (const start of times) {
    r.reopenNormalizer()
    r.feed(focus(editor, 'Bakery plan', start))
    r.feed(focus(editor, 'Bakery plan', start + 20 * MIN, 'reconcile'))
  }
  r.clock.t += HOUR
  r.store.flush()
  return r
}

test('a checked copy includes the WAL and edits, cancel leaves no rows, a repeat adds nothing', () => {
  const old = seed([T0, T0 + day])
  const r = rig()
  try {
    old.storage.editHour(T0, 'Packed orders', 'Labels ready')
    const saved = () => readdirSync(old.dir).map(name => readFileSync(path.join(old.dir, name)))
    const bytes = saved()
    const first = r.storage.previewHistory(old.dir)
    assert.equal(first.records, 2)
    assert.equal(first.first, T0)
    assert.equal(first.last, T0 + day + 20 * MIN)
    r.storage.discardHistory(first.token)
    assert.throws(() => r.storage.importHistory(first.token), /expired_history/)
    assert.equal(r.q('SELECT * FROM observations').length, 0)
    const preview = r.storage.previewHistory(path.join(old.dir, DB_FILE))
    assert.deepEqual(r.storage.importHistory(preview.token), preview)
    assert.deepEqual(saved(), bytes)
    assert.equal(r.storage.hourAt(T0)?.title, 'Packed orders')
    assert.ok(r.storage.search('Labels').length)
    assert.equal(r.q('SELECT * FROM intervals').length, 2)
    const again = r.storage.previewHistory(old.dir)
    assert.deepEqual([again.records, again.hours, again.rules], [0, 0, 0])
    assert.equal(readdirSync(r.dir).filter(f => f.startsWith('.upgrade-')).length, 1)
    const changes = r.q('SELECT * FROM change_log')
    r.storage.importHistory(again.token)
    assert.deepEqual(r.q('SELECT * FROM change_log'), changes)
    assert.ok(!readdirSync(r.dir).some(f => f.startsWith('.upgrade-')))
  } finally {
    r.close()
    old.close()
  }
})

test('overlapping days preserve the local title and import the missing summary and day', () => {
  const old = seed([T0, T0 + day])
  const r = seed([T0, T0 + 2 * day, T0 + 3 * day])
  try {
    old.storage.editHour(T0, 'Other title', 'Packed twelve boxes')
    r.storage.editHour(T0, 'Local title')
    const p = r.storage.previewHistory(old.dir)
    assert.equal(p.records, 1)
    assert.equal(p.addedDay, T0 + day)
    r.storage.importHistory(p.token)
    assert.equal(r.storage.hourAt(T0)?.title, 'Local title')
    assert.equal(r.storage.hourAt(T0)?.summary, 'Packed twelve boxes')
    assert.equal(r.q('SELECT * FROM observations').length, 4)
    assert.equal(r.storage.previewHistory(old.dir).hours, 0)
    r.feed(focus(editor, 'After import', T0 + 4 * day))
    assert.equal(r.q('SELECT * FROM observations').length, 5)
  } finally {
    old.close()
    r.close()
  }
})

test('fresh import respects deletion boundaries and carries them and exclusions into later imports', async () => {
  const all = seed([T0, T0 + 21 * MIN, T0 + day])
  const saved = seed([T0, T0 + 21 * MIN, T0 + day])
  const r = rig()
  try {
    saved.storage.addExclusion({ match: 'app_id', value: 'example.secret', label: 'Secret' })
    await saved.storage.deleteRange(T0 + 20 * MIN, T0 + 21 * MIN).done
    await saved.storage.deleteRange(T0 + day, T0 + 2 * day).done
    const p = r.storage.previewHistory(saved.dir)
    r.storage.importHistory(p.token)
    assert.equal(r.q('SELECT end_wall_ms FROM intervals WHERE start_wall_ms=?', T0)[0]?.end_wall_ms, T0 + 20 * MIN)
    assert.ok(r.store.exclusions().some(x => x.value === 'example.secret'))
    assert.equal(r.storage.previewHistory(all.dir).records, 0)
    assert.equal(r.storage.previewHistory(saved.dir).rules, 0)
  } finally {
    all.close()
    saved.close()
    r.close()
  }
})

test('local deletions, exclusions and undo also protect against saved text in older copies', async () => {
  const old = seed([T0, T0 + day])
  const r = seed([T0])
  try {
    old.storage.editHour(T0, 'Discarded')
    old.storage.editHour(T0 + day, 'Removed')
    const edit = r.storage.editHour(T0, 'Discarded')
    r.storage.undoHourEdit(T0, edit)
    await r.storage.deleteRange(T0 + day, T0 + 2 * day).done
    const p = r.storage.previewHistory(old.dir)
    assert.deepEqual([p.records, p.hours], [0, 0])
    r.storage.addExclusion({ match: 'app_id', value: 'example.editor', label: 'Private' })
    assert.equal(r.storage.previewHistory(old.dir).hours, 0)
  } finally {
    old.close()
    r.close()
  }
})

test('a late failure rolls back activity, edits, search, rules and the change log', () => {
  const old = seed([T0])
  const r = seed([T0 + day])
  try {
    old.storage.editHour(T0, 'Added')
    old.storage.addExclusion({ match: 'site', value: 'private.example', label: 'Private' })
    const p = r.storage.previewHistory(old.dir)
    const tables = ['observations', 'hours', 'corrections', 'intervals', 'search_docs', 'exclusions', 'change_log']
    const snap = () => tables.map(t => r.q('SELECT * FROM ' + t))
    const before = snap()
    r.storage.db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON intervals BEGIN SELECT RAISE(ABORT,'disk full'); END")
    assert.throws(() => r.storage.importHistory(p.token), /disk full/)
    assert.deepEqual(snap(), before)
    assert.equal(r.storage.search('Added').length, 0)
  } finally {
    r.close()
    old.close()
  }
})

test('older capture schema migrates only on the copy, newer, damaged and unrelated files explain why', () => {
  const dir = tmpDir()
  const file = path.join(dir, DB_FILE)
  const store = new Store(dir)
  store.database.exec("UPDATE meta SET value='4' WHERE key='schema_version'; ALTER TABLE observations DROP COLUMN document")
  store.close()
  const before = readFileSync(file)
  chmodSync(file, 0o400)
  const r = rig()
  try {
    assert.equal(r.storage.previewHistory(dir).records, 0)
    assert.deepEqual(readFileSync(file), before)
    chmodSync(file, 0o600)
    const db = new Database(file)
    db.exec("UPDATE meta SET value='99' WHERE key='schema_version'")
    db.close()
    assert.throws(() => r.storage.previewHistory(file), /newer_history/)
    const wrong = path.join(dir, 'other.sqlite')
    new Database(wrong).exec('CREATE TABLE other(n)').close()
    assert.throws(() => r.storage.previewHistory(wrong), /wrong_history/)
    writeFileSync(wrong, 'incomplete')
    assert.throws(() => r.storage.previewHistory(wrong), /damaged_history/)
    assert.throws(() => r.storage.previewHistory(r.dir), /current_history/)
    assert.equal(r.q('SELECT * FROM observations').length, 0)
  } finally {
    r.close()
  }
})

test('a shorter overlapping focus cannot take the rest of the local interval away', () => {
  const r = seed([T0])
  const old = seed([T0 + MIN, T0 + HOUR])
  try {
    old.storage.db.prepare('UPDATE observations SET last_seen_wall_ms=event_wall_ms+5000').run()
    old.storage.db.exec("UPDATE observations SET title='Different window'")
    const p = r.storage.previewHistory(old.dir)
    r.storage.importHistory(p.token)
    assert.equal(r.q('SELECT end_wall_ms FROM intervals WHERE start_wall_ms=?', T0)[0]?.end_wall_ms, T0 + 20 * MIN)
    assert.equal(r.q('SELECT * FROM observations').length, 2)
  } finally {
    old.close()
    r.close()
  }
})

test('same-time rows in the saved file do not make preview disagree with commit', () => {
  const old = seed([T0, T0])
  const r = rig()
  try {
    assert.equal(old.q('SELECT * FROM observations').length, 2)
    const preview = r.storage.previewHistory(old.dir)
    assert.equal(preview.records, 1)
    r.storage.importHistory(preview.token)
    assert.equal(r.storage.previewHistory(old.dir).records, 0)
  } finally {
    old.close()
    r.close()
  }
})

test('a local deletion through the middle of a saved focus keeps both surviving pieces', async () => {
  const old = seed([T0])
  const r = rig()
  try {
    await r.storage.deleteRange(T0 + 5 * MIN, T0 + 15 * MIN).done
    const p = r.storage.previewHistory(old.dir)
    r.storage.importHistory(p.token)
    assert.deepEqual(r.q('SELECT start_wall_ms AS s,end_wall_ms AS e FROM intervals ORDER BY s'), [
      { s: T0, e: T0 + 5 * MIN }, { s: T0 + 15 * MIN, e: T0 + 20 * MIN },
    ])
    assert.equal(r.storage.previewHistory(old.dir).records, 0)
  } finally {
    old.close()
    r.close()
  }
})

test('an interrupted writer leaves the old calendar and cleans up the copy on restart', () => {
  const old = seed([T0])
  const r = seed([T0 + day])
  old.close()
  r.close()
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { rig } from './tests/storage/support.ts'
    const dest = rig(process.argv[1])
    const preview = dest.storage.previewHistory(process.argv[2])
    dest.storage.db.function('interrupt', () => process.exit(77))
    dest.storage.db.exec('CREATE TEMP TRIGGER stop_import BEFORE INSERT ON intervals BEGIN SELECT interrupt(); END')
    dest.storage.importHistory(preview.token)
  `, r.dir, old.dir], { cwd: path.resolve(import.meta.dirname, '../..'), encoding: 'utf8', timeout: 30000 })
  assert.equal(child.status, 77, child.stderr)
  const after = rig(r.dir)
  try {
    assert.deepEqual(after.q('SELECT event_wall_ms FROM observations'), [{ event_wall_ms: T0 + day }])
    assert.equal(after.q('SELECT * FROM intervals').length, 1)
    assert.ok(!readdirSync(after.dir).some(f => f.startsWith('.upgrade-')))
    assert.equal(after.storage.previewHistory(old.dir).records, 1)
  } finally {
    after.close()
  }
})

test('sleep, lock and idle at the end of an old backup cannot hide newer local days', () => {
  const old = seed([T0, T0 + HOUR, T0 + 2 * HOUR, T0 + 3 * HOUR])
  const r = seed([T0 + day])
  try {
    const reader = new Reader(r.storage.db, () => r.clock.t)
    const local = () => reader.spans(T0 + day, T0 + day + HOUR)
    const before = local()
    assert.ok(before.length > 0)
    const update = old.storage.db.prepare('UPDATE observations SET kind=?, state=? WHERE event_wall_ms=?')
    update.run('power', 'sleep', T0 + HOUR)
    update.run('session', 'locked', T0 + 2 * HOUR)
    update.run('input', 'idle', T0 + 3 * HOUR)
    r.storage.importHistory(r.storage.previewHistory(old.dir).token)
    assert.deepEqual(local(), before)
    assert.equal(r.storage.previewHistory(old.dir).records, 0)
  } finally {
    old.close()
    r.close()
  }
})

test('an import with only deletion markers still protects sessions, time ranges and individual records', () => {
  const old = rig()
  const r = rig()
  try {
    new AgentStore(old.storage.db)
    old.storage.db.exec(`
      INSERT INTO agent_deleted_sessions VALUES ('codex','gone',1);
      INSERT INTO agent_deleted_spans VALUES ('codex','part','example.app',10,20);
      INSERT INTO agent_deleted_records VALUES ('codex','turn','removed');
    `)
    const preview = r.storage.previewHistory(old.dir)
    assert.equal(preview.rules, 3)
    r.storage.importHistory(preview.token)
    new AgentStore(r.storage.db)
    for (const table of ['agent_deleted_sessions', 'agent_deleted_spans', 'agent_deleted_records'])
      assert.deepEqual(r.q('SELECT * FROM ' + table), old.q('SELECT * FROM ' + table))
    assert.equal(r.storage.previewHistory(old.dir).rules, 0)
  } finally {
    old.close()
    r.close()
  }
})

test('saved downtime never shortens a local interval when the next focus arrives', () => {
  const old = seed([T0 + day])
  const r = seed([T0])
  try {
    const gap = old.storage.db.prepare("INSERT INTO capture_gaps(reason, scope, start_wall_ms, end_wall_ms) VALUES ('service_down','all',?,?)")
    gap.run(T0 + 5 * MIN, T0 + 10 * MIN)
    gap.run(T0 + HOUR, T0 + 2 * HOUR)
    r.storage.importHistory(r.storage.previewHistory(old.dir).token)
    r.feed(focus(editor, 'Next order', T0 + 2 * HOUR))
    assert.ok(Number(r.q('SELECT end_wall_ms FROM intervals WHERE start_wall_ms=?', T0)[0]?.end_wall_ms) >= T0 + 20 * MIN)
    assert.deepEqual(r.q("SELECT start_wall_ms FROM capture_gaps WHERE reason='service_down'"), [{ start_wall_ms: T0 + HOUR }])
  } finally {
    old.close()
    r.close()
  }
})

test('saved hour text and edits respect a local pause, including hours with no observation links', () => {
  const old = rig()
  const r = rig()
  try {
    for (const start of [T0, T0 + HOUR]) {
      old.storage.db.prepare("INSERT INTO hours(start_wall_ms,end_wall_ms,tz,status,title,updated_wall_ms) VALUES (?,?,'UTC','written',?,?)")
        .run(start, start + HOUR, 'Bakery receipts', start === T0 ? start + MIN : start + HOUR)
      old.clock.t = start + HOUR
      old.storage.editHour(start, 'Packed parcels')
      r.clock.t = start + 10 * MIN
      r.storage.pause('until_resumed')
      r.clock.t = start + 50 * MIN
      r.storage.resume()
    }
    const p = r.storage.previewHistory(old.dir)
    assert.equal(p.hours, 1)
    r.storage.importHistory(p.token)
    assert.equal(r.storage.hourAt(T0)?.title, 'Bakery receipts')
    assert.equal(r.storage.hourAt(T0 + HOUR), null)
    assert.equal(r.storage.search('parcels').length, 0)
  } finally {
    old.close()
    r.close()
  }
})

test('an hour citing a child session respects exclusions when its parent changes apps', () => {
  const old = rig()
  const r = rig()
  try {
    new AgentStore(old.storage.db)
    old.storage.db.prepare("INSERT INTO agent_sessions(agent,session_id,origin,parent_session_id,first_wall_ms,last_wall_ms,recorded_wall_ms) VALUES ('codex','child','subagent','parent',?,?,?)")
      .run(T0, T0 + HOUR, T0 + HOUR)
    const host = old.storage.db.prepare("INSERT INTO agent_hosts(agent,session_id,app_id,basis,from_wall_ms) VALUES ('codex','parent',?,'process',?)")
    host.run('example.editor', T0)
    host.run('example.secret', T0 + 20 * MIN)
    host.run('example.editor', T0 + 40 * MIN)
    old.storage.db.prepare("INSERT INTO hours(start_wall_ms,end_wall_ms,tz,status,title,sources,updated_wall_ms) VALUES (?,?,'UTC','written','Hidden recipe',?,?)")
      .run(T0, T0 + HOUR, JSON.stringify([{ agent: 'codex', session: 'child' }]), T0 + HOUR)
    assert.equal(r.storage.previewHistory(old.dir).hours, 1)
    old.storage.db.exec("UPDATE agent_hosts SET app_name='Secret Editor' WHERE app_id='example.secret'")
    r.storage.setFirmApps([{ name: 'Secret Editor', from: T0 }])
    assert.equal(r.storage.previewHistory(old.dir, true).hours, 0)
    r.storage.setFirmApps([])
    r.storage.addExclusion({ match: 'app_id', value: 'example.secret', label: 'Secret' })
    const p = r.storage.previewHistory(old.dir)
    assert.equal(p.hours, 0)
    r.storage.importHistory(p.token)
    assert.equal(r.storage.search('recipe').length, 0)
  } finally {
    old.close()
    r.close()
  }
})

test('restart cleans a nested migration snapshot but leaves unrelated files alone', () => {
  const dir = tmpDir()
  const staging = path.join(dir, '.upgrade-abc123')
  const nested = path.join(staging, '.upgrade-def456')
  mkdirSync(nested, { recursive: true })
  writeFileSync(path.join(nested, 'before.sqlite'), 'snapshot')
  writeFileSync(path.join(staging, DB_FILE), 'copy')
  const other = path.join(dir, '.upgrade-ghi789', '.upgrade-jkl012')
  mkdirSync(other, { recursive: true })
  writeFileSync(path.join(other, 'keep.txt'), 'keep')
  const r = rig(dir)
  try {
    assert.equal(existsSync(staging), false)
    assert.equal(readFileSync(path.join(other, 'keep.txt'), 'utf8'), 'keep')
  } finally {
    r.close()
  }
})

for (const offset of [0, MIN]) {
  test(`a longer saved focus adds only the uncovered tail (offset ${offset})`, () => {
    const r = seed([T0])
    const old = seed([T0 + offset])
    try {
      old.storage.db.prepare('UPDATE observations SET last_seen_wall_ms=?').run(T0 + 35 * MIN)
      if (offset) old.storage.db.exec("UPDATE observations SET title='A different plan'")
      const preview = r.storage.previewHistory(old.dir)
      assert.equal(preview.records, 1)
      r.storage.importHistory(preview.token)
      const ranges = r.q('SELECT start_wall_ms AS s, end_wall_ms AS e FROM intervals ORDER BY s')
      assert.deepEqual(ranges, [{ s: T0, e: T0 + 20 * MIN }, { s: T0 + 20 * MIN, e: T0 + 35 * MIN }])
      assert.equal(r.storage.previewHistory(old.dir).records, 0)
    } finally {
      old.close()
      r.close()
    }
  })
}

test('a saved sighting reaches past adjacent local intervals and a shorter saved sighting', () => {
  const r = seed([T0, T0 + 20 * MIN])
  const old = seed([T0, T0 + MIN])
  try {
    old.storage.db.prepare('UPDATE observations SET last_seen_wall_ms=? + (id * ?)').run(T0 + 35 * MIN, 10 * MIN)
    const preview = r.storage.previewHistory(old.dir)
    assert.equal(preview.records, 1)
    r.storage.importHistory(preview.token)
    assert.equal(r.q('SELECT sum(end_wall_ms-start_wall_ms) AS total FROM intervals')[0]?.total, 55 * MIN)
    assert.equal(r.storage.previewHistory(old.dir).records, 0)
  } finally {
    old.close()
    r.close()
  }
})

test('a saved window fills every gap in one pass even with a visit at the edge and more work later', () => {
  const r = seed([T0, T0 + 30 * MIN, T0 + 70 * MIN])
  const old = seed([T0, T0 + 120 * MIN])
  try {
    r.storage.db.exec("UPDATE observations SET source='v1_history'; UPDATE intervals SET end_wall_ms=start_wall_ms+1200000")
    old.storage.db.exec("UPDATE observations SET source='v1_history'")
    old.storage.db.prepare('UPDATE observations SET last_seen_wall_ms=? WHERE event_wall_ms=?').run(T0 + 60 * MIN, T0)
    r.storage.db.prepare(`INSERT INTO observations(id,run,seq,boot,platform,source,kind,event_wall_ms,event_mono_us,tz,tz_offset_min,recorded_wall_ms,last_seen_wall_ms)
      SELECT ?,run,99,boot,platform,source,'visit',last_seen_wall_ms,event_mono_us,tz,tz_offset_min,recorded_wall_ms,last_seen_wall_ms FROM observations WHERE event_wall_ms=?`).run(r.store.allocateObservationId(), T0)
    const p = r.storage.previewHistory(old.dir)
    r.storage.importHistory(p.token)
    assert.deepEqual(r.q('SELECT start_wall_ms AS s, end_wall_ms AS e FROM intervals WHERE end_wall_ms > start_wall_ms ORDER BY s'),
      [[0, 20], [20, 30], [30, 50], [50, 60], [70, 90], [120, 140]].map(([s, e]) => ({ s: T0 + s! * MIN, e: T0 + e! * MIN })))
    assert.equal(r.storage.previewHistory(old.dir).records, 0)
  } finally {
    old.close()
    r.close()
  }
})

for (const crossing of [false, true]) {
  test(`import fills both sides of local work without shadowing a new saved window (crossing ${crossing})`, () => {
    const r = seed([T0 + (crossing ? 10 : 0) * MIN])
    const old = seed(crossing ? [T0] : [T0, T0 + 20 * MIN])
    try {
      old.storage.db.prepare('UPDATE observations SET last_seen_wall_ms=event_wall_ms+?').run((crossing ? 45 : 35) * MIN)
      r.storage.importHistory(r.storage.previewHistory(old.dir).token)
      const expected = crossing ? [[0,10],[10,30],[30,45]] : [[0,20],[20,55]]
      assert.deepEqual(r.q('SELECT start_wall_ms AS s,end_wall_ms AS e FROM intervals ORDER BY s'),
        expected.map(([s,e]) => ({ s: T0 + s! * MIN, e: T0 + e! * MIN })))
      assert.equal(r.storage.previewHistory(old.dir).records, 0)
    } finally {
      old.close()
      r.close()
    }
  })
}

test('a consented edition transfer alone can cross a switch boundary, never a real pause, and replay adds nothing', () => {
  const source = seed([T0, T0 + day])
  const destination = rig()
  try {
    destination.storage.recordFrom(T0 + 2 * day)
    destination.store.database.prepare('INSERT INTO pauses (since_wall_ms,ended_wall_ms) VALUES (?,?)').run(T0 + day, T0 + 2 * day)
    destination.store.database.prepare('UPDATE pauses SET holder=NULL WHERE holder=?').run('edition')
    destination.storage.rules.loadPauses()
    assert.equal(destination.storage.previewHistory(source.dir).records, 0)
    const preview = destination.storage.previewHistory(source.dir, true)
    assert.equal(preview.records, 1)
    assert.equal(destination.q('SELECT * FROM observations').length, 0)
    destination.storage.importHistory(preview.token)
    assert.equal(destination.q('SELECT * FROM intervals').length, 1)
    assert.equal(destination.storage.previewHistory(source.dir, true).records, 0)
    const back = source.storage.previewHistory(destination.dir, true)
    assert.equal(back.records, 0)
    assert.equal(back.rules, 1, 'only the user pause follows, never the other edition’s capture boundary')
    assert.equal(destination.storage.rules.accepts(T0, null, null), false, 'late browser activity stays out')
  } finally {
    source.close()
    destination.close()
  }
})

for (const side of ['source', 'destination'] as const) {
  test(`a closed ${side} rule protects a cited agent’s work and edits without observation links`, () => {
    const source = rig()
    const destination = rig()
    try {
      new AgentStore(source.storage.db)
      source.storage.db.prepare("INSERT INTO agent_sessions(agent,session_id,origin,parent_session_id,first_wall_ms,last_wall_ms,recorded_wall_ms) VALUES ('codex','child','subagent','parent',?,?,?)")
        .run(T0, T0 + 3 * HOUR, T0 + 3 * HOUR)
      const host = source.storage.db.prepare("INSERT INTO agent_hosts(agent,session_id,app_id,app_name,basis,from_wall_ms) VALUES ('codex','parent',?,?,'process',?)")
      host.run('sample.safe', 'Safe', T0)
      host.run('sample.secret', 'Private Editor', T0 + 20 * MIN)
      host.run('sample.safe', 'Safe', T0 + 40 * MIN)
      const hour = source.storage.db.prepare("INSERT INTO hours(start_wall_ms,end_wall_ms,tz,status,title,summary,sources,updated_wall_ms) VALUES (?,?,'UTC','written','Session',?,?,?)")
      const child = JSON.stringify([{ agent: 'codex', session: 'child' }])
      hour.run(T0, T0 + HOUR, 'Withheld recipe', child, T0 + HOUR)
      hour.run(T0 + HOUR, T0 + 2 * HOUR, 'Safe inventory', child, T0 + 2 * HOUR)
      hour.run(T0 + 2 * HOUR, T0 + 3 * HOUR, 'Withheld receipt', JSON.stringify([{ app_id: 'Ledger.exe' }]), T0 + 3 * HOUR)
      source.clock.t = T0 + 3 * HOUR
      source.storage.editHour(T0, 'Withheld correction')
      const controlled = side === 'source' ? source : destination
      const adjacent = { name: 'Safe', from: T0 + 20 * MIN, to: T0 + 40 * MIN }
      controlled.storage.setFirmApps([adjacent])
      assert.equal(destination.storage.previewHistory(source.dir, true).hours, 3, 'the agent was in another app then')
      controlled.storage.setFirmApps([
        adjacent,
        { name: 'Private Editor', from: T0 + 27 * MIN, to: T0 + 28 * MIN },
        { name: 'Ledger', from: T0 + 2 * HOUR + MIN, to: T0 + 2 * HOUR + 2 * MIN },
      ])
      for (const transfer of [false, true]) {
        const preview = destination.storage.previewHistory(source.dir, transfer)
        assert.equal(preview.records, 0)
        assert.equal(preview.hours, 1)
        if (transfer) destination.storage.importHistory(preview.token)
      }
      assert.equal(destination.storage.hourAt(T0), null)
      assert.equal(destination.storage.hourAt(T0 + HOUR)?.summary, 'Safe inventory')
      assert.equal(destination.storage.hourAt(T0 + 2 * HOUR), null)
      assert.equal(destination.storage.search('Withheld').length, 0)
      assert.deepEqual(destination.q('SELECT * FROM corrections'), [])
      assert.equal(destination.storage.previewHistory(source.dir, true).hours, 0)
    } finally {
      source.close()
      destination.close()
    }
  })
}

test('a returning agent summary without its original host table honors known hosts on this computer', () => {
  const source = rig()
  const destination = rig()
  try {
    new AgentStore(destination.storage.db)
    destination.storage.db.prepare("INSERT INTO agent_hosts(agent,session_id,app_id,app_name,basis,from_wall_ms) VALUES ('codex','original','sample.tool','Private Tool','process',?)").run(T0)
    source.storage.db.prepare("INSERT INTO hours(start_wall_ms,end_wall_ms,tz,status,title,sources,updated_wall_ms) VALUES (?,?,'UTC','written','Private instructions',?,?)")
      .run(T0, T0 + HOUR, JSON.stringify([{ agent: 'codex', session: 'original' }]), T0 + HOUR)
    const preview = destination.storage.previewHistory(source.dir, true)
    assert.equal(preview.hours, 1)
    destination.storage.setFirmApps([{ name: 'Private Tool', from: T0 + MIN, to: T0 + 2 * MIN }])
    assert.throws(() => destination.storage.importHistory(preview.token), /expired_history/)
    assert.equal(destination.storage.previewHistory(source.dir, true).hours, 0)
    assert.equal(destination.storage.search('instructions').length, 0)
  } finally {
    source.close()
    destination.close()
  }
})

test('an excluded parent host still protects the hour when only the other copy has the child link', () => {
  const source = rig()
  const destination = rig()
  try {
    new AgentStore(source.storage.db)
    new AgentStore(destination.storage.db)
    for (const store of [source.storage, destination.storage]) {
      store.db.exec('DELETE FROM exclusions; DELETE FROM exclusion_periods')
      store.rules.loadExclusions()
    }
    source.storage.db.prepare("INSERT INTO agent_sessions(agent,session_id,origin,parent_session_id,first_wall_ms,last_wall_ms,recorded_wall_ms) VALUES ('codex','child','subagent','parent',?,?,?)")
      .run(T0, T0 + HOUR, T0 + HOUR)
    source.storage.db.prepare("INSERT INTO hours(start_wall_ms,end_wall_ms,tz,status,title,sources,updated_wall_ms) VALUES (?,?,'UTC','written','Hidden note',?,?)")
      .run(T0, T0 + HOUR, JSON.stringify([{ agent: 'codex', session: 'child' }]), T0 + HOUR)
    destination.storage.db.prepare("INSERT INTO agent_hosts(agent,session_id,app_id,basis,from_wall_ms) VALUES ('codex','parent',NULL,'excluded',?)").run(T0 + MIN)
    assert.equal(destination.storage.previewHistory(source.dir, true).hours, 0)
  } finally {
    source.close()
    destination.close()
  }
})
