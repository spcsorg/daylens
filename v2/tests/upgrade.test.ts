import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { DB_FILE, Store } from '../capture/store.ts'
import { Storage } from '../storage/index.ts'
import { applyMigrations } from '../storage/migrations.ts'
import { tempDir } from './support/tmp.ts'

const day = 86_400_000
const start = Date.UTC(2024, 1, 12, 11)
const root = process.platform === 'darwin' ? 'Daylens Desktop' : 'Daylens'

function world() {
  const home = tempDir('upgrade-')
  const data = path.join(home, 'Daylens V2')
  const open = () => new Database(path.join(data, DB_FILE), { fileMustExist: true })
  const launch = () => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../capture/service.ts'), '--init-only', '--data-dir', data, '--v1-app-data', home], {
    encoding: 'utf8', env: { ...process.env, HOME: home, APPDATA: home }, timeout: 20_000,
  })
  const legacy = (folder: string, name = 'daylens.sqlite') => {
    const dir = path.join(home, folder)
    mkdirSync(dir)
    const file = path.join(dir, name)
    const db = new Database(file)
    db.pragma('journal_mode = WAL')
    db.exec(`CREATE TABLE app_sessions (id INTEGER PRIMARY KEY, bundle_id TEXT, app_name TEXT, start_time INTEGER, end_time INTEGER, duration_sec INTEGER);
      INSERT INTO app_sessions VALUES (1,'example.paint','Paint',${start},NULL,70),(2,'example.write','Write',${start + day},${start + day + 120000},120)`)
    return { file, db, dir }
  }
  return { data, open, launch, legacy }
}

test('a first launch brings both days across including uncheckpointed records, without changing version 1', () => {
  const { legacy, open, launch } = world()
  const { file, db, dir } = legacy('DaylensWindows', 'daylens.db')
  db.exec(`CREATE TABLE website_visits (id INTEGER PRIMARY KEY, browser_bundle_id TEXT, domain TEXT, url TEXT, page_title TEXT, visit_time INTEGER);
    INSERT INTO website_visits VALUES (1,'example.browser','sample.invalid','https://sample.invalid/part?token=test','A sketch',${start + 100}),
      (2,'example.browser','private.invalid','https://private.invalid/','Private',${start + 200})`)
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ trackingControlsEnabled: true, trackingPaused: true, trackingExcludedSites: ['private.invalid'] }))
  const bytes = () => [file, `${file}-wal`, path.join(dir, 'config.json')].map(f => readFileSync(f))
  const before = bytes()
  for (let i = 0; i < 2; i++) {
    const run = launch()
    assert.equal(run.status, 0, run.stderr)
    const dest = open()
    assert.deepEqual(dest.prepare('SELECT app_name, end_wall_ms-start_wall_ms AS ms FROM intervals ORDER BY start_wall_ms').all(), [{ app_name: 'Paint', ms: 70000 }, { app_name: 'Write', ms: 120000 }])
    assert.deepEqual(dest.prepare('SELECT url FROM observations WHERE url IS NOT NULL').pluck().all(), ['https://sample.invalid/part'])
    assert.equal(dest.prepare('SELECT count(*) FROM observations').pluck().get(), 3)
    assert.ok(dest.prepare("SELECT 1 FROM exclusions WHERE value='private.invalid'").get())
    assert.ok(dest.prepare("SELECT 1 FROM meta WHERE key='pause_owed'").get())
    dest.close()
    assert.deepEqual(bytes(), before)
  }
  db.close()
})

test('an existing beta record survives a failed merge, retry and relaunch without duplicates or restored deletions', () => {
  const { legacy, data, open, launch } = world()
  const store = new Store(data)
  const storage = new Storage(store, data, { deletionStallMs: Infinity, holdDeletions: true })
  storage.importObservations([{ run: 'beta', seq: 1, boot: 'test', platform: 'windows', source: 'test', kind: 'focus', event_wall_ms: start + day * 3,
    event_mono_us: 0, tz: 'UTC', tz_offset_min: 0, app_id: 'example.new', app_name: 'New', title: 'Keep me', title_state: 'ok', title_raw: null,
    state: 'ok', pid: null, window: null, app_path: null, detail: null }])
  storage.deleteRange(start - 1, start + 80000)
  storage.addExclusion({ match: 'site', value: 'later.invalid', label: 'Later' })
  storage.stop()
  store.close()
  const old = legacy(root)
  old.db.exec(`ALTER TABLE app_sessions ADD COLUMN window_title TEXT;
    UPDATE app_sessions SET window_title='Sketch';
    INSERT INTO app_sessions VALUES(3,'example.new','New',${start + day * 3},NULL,20,'Keep me'),
      (4,'example.draw','Draw',${start + day * 2},NULL,42,'Draft')`)
  old.db.close()
  const stale = legacy('DaylensWindows')
  stale.db.exec(`UPDATE app_sessions SET start_time=start_time-${day * 8}`)
  stale.db.close()
  const original = open()
  const row = original.prepare('SELECT * FROM observations').get()
  original.exec(`CREATE TRIGGER interrupted BEFORE INSERT ON observations WHEN NEW.app_name='Draw' BEGIN SELECT RAISE(ABORT,'interrupted'); END`)
  original.close()
  const failed = launch()
  assert.notEqual(failed.status, 0)
  const retry = open()
  assert.deepEqual(retry.prepare('SELECT * FROM observations').all(), [row])
  retry.exec('DROP TRIGGER interrupted')
  retry.close()
  for (let i = 0; i < 2; i++) {
    const run = launch()
    assert.equal(run.status, 0, run.stderr)
    if (!i) assert.match(run.stderr, /other_profiles=1/)
    const db = open()
    assert.deepEqual(db.prepare('SELECT * FROM observations WHERE run=?').get('beta'), row)
    assert.deepEqual(db.prepare('SELECT app_name FROM observations ORDER BY event_wall_ms').pluck().all(), ['Write', 'Draw', 'New'])
    assert.ok(db.prepare("SELECT 1 FROM exclusions WHERE value='later.invalid'").get())
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
    db.close()
    assert.ok(!readdirSync(data).some(f => f.startsWith('.upgrade-')))
  }
})

test('a full disk rolls back the entire upgrade and its verified backup includes the previous WAL', () => {
  const { data } = world()
  const store = new Store(data)
  const db = store.database
  db.exec(`CREATE TABLE history (id INTEGER PRIMARY KEY, note TEXT); INSERT INTO history VALUES (1,'kept')`)
  const pages = db.pragma('page_count', { simple: true })
  db.pragma(`max_page_count = ${Number(pages) + 5}`)
  let verified = false
  assert.throws(() => applyMigrations(db, [
    { name: 'first', up: d => {
      const dir = readdirSync(data).find(f => f.startsWith('.upgrade-'))
      assert.ok(dir)
      const copy = new Database(path.join(data, dir, 'before.sqlite'), { readonly: true })
      assert.equal(copy.prepare('SELECT note FROM history').pluck().get(), 'kept')
      copy.close()
      verified = true
      d.exec("UPDATE history SET note='changed'")
    } },
    { name: 'second', up: d => d.exec('UPDATE history SET note=zeroblob(1000000)') },
  ]), { code: 'SQLITE_FULL' })
  assert.ok(verified)
  assert.equal(db.prepare('SELECT note FROM history').pluck().get(), 'kept')
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
  store.close()
})
