import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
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
    r.storage.discardHistory()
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
  const r = rig()
  try {
    assert.equal(r.storage.previewHistory(dir).records, 0)
    assert.deepEqual(readFileSync(file), before)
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
