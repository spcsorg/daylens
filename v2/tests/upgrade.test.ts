import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { DB_FILE, Store } from '../capture/store.ts'
import { Storage } from '../storage/index.ts'
import { applyMigrations } from '../storage/migrations.ts'
import { Privacy } from '../capture/normalize.ts'
import { tempDir } from './support/tmp.ts'
import { Reader, dateOf } from '../app/reader/queries.ts'
import { settings } from '../app/reader/settings.ts'
import { month } from '../app/reader/month.ts'
import { week } from '../app/reader/today.ts'
import { ask } from '../retrieval/ask.ts'
import { Reader as Retrieval } from '../retrieval/reader.ts'
import { search } from '../retrieval/search.ts'
import { HourWriting } from '../engine/hourWriter.ts'
import { ChangeWatcher } from '../storage/changes.ts'
import { app, focus, line } from './support/lines.ts'
import { rig, T0, MIN, HOUR } from './storage/support.ts'

process.env.TZ = 'UTC'

const day = 86_400_000
const start = Date.UTC(2024, 1, 12, 11)
const root = process.platform === 'darwin' ? 'Daylens Desktop' : 'Daylens'

function world() {
  const home = tempDir('upgrade-')
  const data = path.join(home, 'Daylens V2')
  const open = () => new Database(path.join(data, DB_FILE), { fileMustExist: true })
  const launch = (...args: string[]) => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../capture/service.ts'), '--init-only', '--data-dir', data, '--v1-app-data', home, ...args], {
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

test('damaged activity rows are counted, without losing valid rows or retrying them on restart', () => {
  const { legacy, launch, open } = world()
  const { db } = legacy(root)
  db.exec(`INSERT INTO app_sessions VALUES (3,'bad','Missing time',NULL,NULL,1),(4,'bad','Too long',${start},NULL,9999999),
    (5,'bad','Reversed',${start},${start - 1},0),(6,X'ff','Bad name',${start},NULL,60);
    CREATE TABLE website_visits (id INTEGER PRIMARY KEY, browser_bundle_id TEXT, domain TEXT, url TEXT, page_title TEXT, visit_time INTEGER);
    INSERT INTO website_visits VALUES (1,NULL,'example.invalid',X'ff','Bad',${start}),(2,NULL,'example.invalid',NULL,'Good',${start + day})`)
  db.close()
  const first = launch()
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stderr, /read=8 imported=3 .*invalid=5/)
  assert.equal(launch().status, 0)
  const dest = open()
  assert.equal(dest.prepare('SELECT count(*) FROM observations').pluck().get(), 3)
  dest.close()
})

test('hidden blocks, individual apps and sites and their attached notes stay out of the record', () => {
  const { legacy, launch, open } = world()
  const { db } = legacy(root)
  db.exec(`INSERT INTO app_sessions VALUES (3,'example.visible','Visible',${start + 900000},NULL,20);
    CREATE TABLE timeline_blocks(id TEXT PRIMARY KEY, start_time INTEGER, end_time INTEGER, label_current TEXT, label_source TEXT);
    INSERT INTO timeline_blocks VALUES ('old',${start},${start + 70000},'Hidden label','user'),
      ('other',${start + day},${start + day + 120000},'Hidden title','ai');
    CREATE TABLE timeline_block_reviews(block_id TEXT, review_state TEXT, original_block_json TEXT);
    INSERT INTO timeline_block_reviews VALUES ('old','ignored','{"startTime":${start},"endTime":${start + 70000}}');
    CREATE TABLE evidence_exclusions(kind TEXT, bundle_id TEXT, app_name TEXT, domain TEXT, span_start_ms INTEGER, span_end_ms INTEGER);
    INSERT INTO evidence_exclusions VALUES ('app',NULL,'write',NULL,${start + day},${start + day + 120000}),
      ('site',NULL,NULL,'hidden.invalid',${start + 900000},${start + 910000});
    CREATE TABLE website_visits (id INTEGER PRIMARY KEY, browser_bundle_id TEXT, domain TEXT, url TEXT, page_title TEXT, visit_time INTEGER);
    INSERT INTO website_visits VALUES (1,NULL,'hidden.invalid',NULL,'Hidden site',${start + 900000}),
      (2,NULL,'open.invalid',NULL,'Hidden visit',${start + 1}),(3,NULL,'hidden.invalid',NULL,'Visible visit',${start + 910000})`)
  db.close()
  const result = launch()
  assert.equal(result.status, 0, result.stderr)
  const dest = open()
  assert.deepEqual(dest.prepare('SELECT coalesce(app_name,title) FROM observations ORDER BY event_wall_ms').pluck().all(), ['Visible', 'Visible visit'])
  assert.equal(dest.prepare('SELECT count(*) FROM previous_records').pluck().get(), 0)
  assert.equal(dest.prepare('SELECT count(*) FROM intervals').pluck().get(), 1)
  dest.close()
})

test('an unreadable ignored block keeps its date private without blocking other days', () => {
  const { legacy, launch, open } = world()
  const { db } = legacy(root)
  db.exec(`CREATE TABLE timeline_block_reviews(block_id TEXT, date TEXT, review_state TEXT, original_block_json TEXT);
    INSERT INTO timeline_block_reviews VALUES ('gone','2024-02-12','ignored','{')`)
  db.close()
  const result = launch()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /history_import_partial/)
  const dest = open()
  assert.deepEqual(dest.prepare('SELECT app_name FROM observations').pluck().all(), ['Write'])
  dest.close()
})

test('a failed hidden history merge still bars browser backfill and can retry', () => {
  const { data, legacy, launch, open } = world()
  const store = new Store(data)
  const storage = new Storage(store, data, { deletionStallMs: Infinity })
  storage.stop()
  store.close()
  const { db } = legacy(root)
  db.exec(`CREATE TABLE timeline_block_reviews(block_id TEXT, review_state TEXT, original_block_json TEXT);
    INSERT INTO timeline_block_reviews VALUES ('old','ignored','{"startTime":${start},"endTime":${start + 70000}}')`)
  db.close()
  const dest = open()
  dest.exec(`CREATE TRIGGER fail BEFORE INSERT ON observations BEGIN SELECT RAISE(ABORT,'full'); END`)
  const before = Date.now()
  assert.equal(launch().status, 1)
  assert.ok(Number(dest.prepare("SELECT value FROM meta WHERE key='history_from_wall_ms'").pluck().get()) >= before)
  dest.exec('DROP TRIGGER fail')
  assert.equal(launch().status, 0)
  assert.deepEqual(dest.prepare('SELECT app_name FROM observations').pluck().all(), ['Write'])
  dest.close()
})

test('only damaged rows retry after repair, not new records or earlier deletions', () => {
  const { legacy, launch, open } = world()
  const { db, file } = legacy(root)
  db.exec('UPDATE app_sessions SET start_time=NULL WHERE id=1')
  db.close()
  const first = launch()
  assert.match(first.stdout, /"op":"history_import_partial","count":1/)
  const dest = open()
  dest.exec("DELETE FROM observations WHERE app_name='Write'")
  assert.doesNotMatch(launch().stdout, /history_import_partial/)
  const repair = new Database(file)
  repair.exec(`UPDATE app_sessions SET start_time=${start} WHERE id=1;
    INSERT INTO app_sessions VALUES (3,'example.later','Later',${start + 2 * day},NULL,30)`)
  repair.close()
  assert.equal(launch().status, 0)
  assert.equal(launch().status, 0)
  assert.deepEqual(dest.prepare('SELECT app_name FROM observations').pluck().all(), ['Paint'])
  dest.close()
})

test('a visible session ends at a hidden boundary instead of disappearing', () => {
  const { legacy, launch, open } = world()
  const { db } = legacy(root)
  db.exec(`CREATE TABLE timeline_block_reviews(block_id TEXT, review_state TEXT, original_block_json TEXT);
    INSERT INTO timeline_block_reviews VALUES ('old','ignored','{"startTime":${start + 30000},"endTime":${start + 70000}}')`)
  db.close()
  assert.equal(launch().status, 0)
  const dest = open()
  assert.equal(dest.prepare("SELECT end_wall_ms-start_wall_ms FROM intervals WHERE app_name='Paint'").pluck().get(), 30000)
  dest.close()
})

test('privacy review after damaged settings starts paused, preserves valid rules and lets the person resume', () => {
  const { data, legacy, launch, open } = world()
  const bad = legacy(root)
  bad.db.close()
  writeFileSync(path.join(bad.dir, 'config.json'), '{')
  const valid = legacy('DaylensWindows')
  valid.db.close()
  writeFileSync(path.join(valid.dir, 'config.json'), JSON.stringify({ trackingControlsEnabled: true, trackingExcludedApps: ['Hidden Tool'] }))
  assert.equal(launch().status, 78)
  const review = launch('--review-v1-privacy')
  assert.equal(review.status, 0, review.stderr)
  const store = new Store(data)
  const storage = new Storage(store, data, { deletionStallMs: Infinity })
  assert.ok(storage.paused())
  assert.equal(storage.db.prepare('SELECT count(*) FROM observations').pluck().get(), 0)
  assert.ok(store.exclusions().some(r => r.value === 'Hidden Tool'))
  storage.addExclusion({ match: 'app_id', value: 'Paint', label: 'Paint' })
  storage.resume()
  storage.stop()
  store.close()
  assert.equal(launch().status, 0)
  const db = open()
  assert.equal(db.prepare('SELECT count(*) FROM pauses WHERE ended_wall_ms IS NULL').pluck().get(), 0)
  assert.deepEqual(db.prepare('SELECT app_name FROM observations').pluck().all(), ['Write'])
  assert.equal(db.prepare("SELECT count(*) FROM exclusions WHERE value IN ('Hidden Tool','Paint')").pluck().get(), 2)
  db.close()
  assert.equal(readFileSync(path.join(bad.dir, 'config.json'), 'utf8'), '{')
})

test('review flags missing exclusions before import and an unseen app added by name stays out', () => {
  const { data, legacy, launch, open } = world()
  const { dir, db } = legacy(root)
  db.close()
  writeFileSync(path.join(dir, 'config.json'), '{')
  assert.equal(launch('--review-v1-privacy').status, 0)
  const store = new Store(data)
  const storage = new Storage(store, data, { deletionStallMs: Infinity })
  try {
    const source = { record: new Reader(storage.db), finder: new Retrieval(storage.db) }
    const privacy = () => settings.privacy(source, { q: 'privacy' })
    assert.equal(privacy().review_exclusions, true)
    assert.deepEqual(privacy().seen_apps, [])
    storage.addExclusion({ match: 'app_id', value: 'Paint', label: 'Paint' })
    assert.ok(storage.paused())
    assert.equal(store.meta('v1_history_imported'), null)
    storage.resume()
    assert.equal(privacy().review_exclusions, false)
  } finally {
    storage.stop()
    store.close()
  }
  assert.equal(launch().status, 0)
  const dest = open()
  assert.deepEqual(dest.prepare('SELECT app_name FROM observations').pluck().all(), ['Write'])
  dest.close()
})

test('review keeps readable profile details when another settings file is damaged', () => {
  const { data, legacy, launch, open } = world()
  const active = legacy(root)
  active.db.close()
  writeFileSync(path.join(active.dir, 'config.json'), JSON.stringify({ userName: 'Robin', onboardingComplete: true }))
  const other = legacy('DaylensWindows')
  other.db.close()
  writeFileSync(path.join(other.dir, 'config.json'), '{')
  assert.equal(launch('--review-v1-privacy').status, 0)
  const store = new Store(data)
  const storage = new Storage(store, data, { deletionStallMs: Infinity })
  storage.pauseApp('example.app', null)
  storage.resumeApp('example.app')
  assert.equal(store.meta('v1_privacy_review'), '1')
  storage.resume()
  storage.stop()
  store.close()
  assert.equal(launch().status, 0)
  const db = open()
  assert.equal(db.prepare("SELECT count(*) FROM previous_records WHERE body LIKE '%Robin%'").pluck().get(), 1)
  db.close()
})

test('an incomplete pre-upgrade copy blocks changes, leaves no copy behind and can retry', { skip: process.platform === 'win32' }, () => {
  const dir = tempDir('disk-limit-')
  const file = path.join(dir, 'original.sqlite')
  const db = new Database(file)
  db.exec('CREATE TABLE notes (body BLOB); INSERT INTO notes VALUES (zeroblob(2097152))')
  db.close()
  const before = readFileSync(file)
  const copy = `
    import Database from 'better-sqlite3'
    import { checkedUpgrade } from './storage/upgrade.ts'
    process.on('SIGXFSZ', () => {})
    const db = new Database(process.argv[1])
    try {
      checkedUpgrade(db, () => db.exec('DELETE FROM notes'))
    } catch (err) {
      console.log(err.code)
    }
    db.close()
  `
  const args = [process.execPath, '--input-type=module', '-e', copy, file]
  const capped = spawnSync('/bin/sh', ['-c', 'ulimit -f 256 && exec "$@"', 'sh', ...args], { encoding: 'utf8' })
  assert.equal(capped.status, 0, capped.stderr)
  assert.match(capped.stdout, /SQLITE_(FULL|IOERR)/)
  assert.deepEqual(readFileSync(file), before)
  assert.deepEqual(readdirSync(dir), ['original.sqlite'])
  const retry = spawnSync(process.execPath, args.slice(1), { encoding: 'utf8' })
  assert.equal(retry.status, 0, retry.stderr)
  assert.equal(retry.stdout, '')
  assert.deepEqual(readdirSync(dir), ['original.sqlite'])
  const after = new Database(file, { readonly: true })
  assert.equal(after.prepare('SELECT count(*) FROM notes').pluck().get(), 0)
  after.close()
})

test('a second DaylensWindows writer keeps its later rows without replaying them over newer activity', () => {
  const { data, legacy, launch, open } = world()
  const old = legacy('DaylensWindows')
  old.db.close()
  assert.equal(launch().status, 0)
  const t = start + 3 * day
  const writer = new Database(old.file)
  writer.exec(`INSERT INTO app_sessions VALUES (3,'example.paint','Paint',${t},NULL,60),(4,'example.write','Write',${t + day},NULL,90)`)
  const store = new Store(data)
  const storage = new Storage(store, data, { deletionStallMs: Infinity })
  storage.importObservations([{ run: 'live', seq: 1, boot: 'test', platform: 'windows', source: 'test', kind: 'focus', event_wall_ms: t,
    event_mono_us: 0, tz: 'UTC', tz_offset_min: 0, app_id: 'example.paint', app_name: 'Paint', title: null, title_state: 'unavailable', title_raw: null,
    state: 'ok', pid: null, window: null, app_path: null, detail: null }])
  storage.stop()
  store.close()
  assert.equal(launch().status, 0)
  const dest = open()
  assert.equal(dest.prepare('SELECT count(*) FROM observations').pluck().get(), 3)
  assert.equal(dest.prepare('SELECT count(*) FROM observations WHERE event_wall_ms=?').pluck().get(t), 1)
  assert.equal(writer.prepare('SELECT count(*) FROM app_sessions').pluck().get(), 4)
  dest.close()
  writer.close()
})

test('old sessions ending before, during and after beta downtime keep their time and the beta stops', () => {
  const { data, legacy, launch } = world()
  const r = rig(data)
  const editor = app('example.editor')
  r.feed(focus(editor, 'First', T0))
  r.feed(focus(editor, 'Second', T0 + 2 * MIN))
  r.feed(line('power', { state: 'sleep' }, T0 + 3 * MIN))
  const point = (wall_ms: number) => ({ wall_ms, mono_us: null, boot: null })
  const gap = r.store.openGap({ reason: 'service_down', scope: 'all', run: null, start: point(T0 + 10 * MIN), detail: null })
  r.store.closeGap(gap, point(T0 + 30 * MIN))
  const beta = (db: Database.Database) => db.prepare("SELECT title, end_wall_ms FROM intervals WHERE app_id='example.editor' ORDER BY start_wall_ms").all()
  r.store.flush()
  const before = beta(r.storage.db)
  assert.deepEqual(before, [{ title: 'First', end_wall_ms: T0 + 90000 }, { title: 'Second', end_wall_ms: T0 + 3 * MIN }])
  r.close()
  const { db } = legacy(root)
  db.exec(`DELETE FROM app_sessions; INSERT INTO app_sessions VALUES
    (1,'example.walk','Walk',${T0 + 100000},NULL,10),
    (2,'example.paint','Paint',${T0 + 9 * MIN},NULL,120),
    (3,'example.write','Write',${T0 + 20 * MIN},NULL,${HOUR / 1000})`)
  db.close()
  const run = launch()
  assert.equal(run.status, 0, run.stderr)
  const after = rig(data)
  for (const rebuild of [false, true]) {
    if (rebuild) after.storage.derived.rebuild()
    assert.deepEqual(beta(after.storage.db), before)
    assert.deepEqual(after.q("SELECT app_name, end_wall_ms - start_wall_ms AS ms FROM intervals WHERE app_id!='example.editor' ORDER BY start_wall_ms"),
      [{ app_name: 'Walk', ms: 10000 }, { app_name: 'Paint', ms: 120000 }, { app_name: 'Write', ms: HOUR }])
  }
  after.close()
})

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

test('a name-only exclusion missed by an earlier beta is enforced on merge and future capture', () => {
  const { data, open, legacy, launch } = world()
  const store = new Store(data)
  const storage = new Storage(store, data, { deletionStallMs: Infinity })
  storage.stop()
  store.close()
  const { db, dir } = legacy(root)
  db.close()
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ trackingControlsEnabled: true, trackingExcludedApps: ['Paint'] }))
  const result = launch()
  assert.equal(result.status, 0, result.stderr)
  const dest = open()
  assert.deepEqual(dest.prepare('SELECT app_name FROM observations').pluck().all(), ['Write'])
  const rules = dest.prepare('SELECT match, value, label FROM exclusions WHERE is_default=0').all() as ConstructorParameters<typeof Privacy>[0]
  const privacy = new Privacy(rules)
  assert.equal(privacy.classify({ app_id: 'example.paint', name: 'Paint', path: null, pid: 1, registered_browser: false, engine: 'none',
    signer: null, version_info: null, identity_state: 'ok', store: null }).excluded, true)
  dest.close()
})

test('removing a named exclusion in the beta does not resurrect the rule or the older excluded activity', () => {
  const { data, open, legacy, launch } = world()
  const store = new Store(data, { firstSeed: () => ({ paused: false, rules: [{ match: 'app_id', label: 'Paint', value: 'Paint' }] }) })
  const storage = new Storage(store, data, { deletionStallMs: Infinity })
  storage.removeExclusion('app_id', 'Paint')
  storage.stop()
  store.close()
  const { db, dir } = legacy(root)
  db.close()
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ trackingControlsEnabled: true, trackingExcludedApps: ['Paint'] }))
  const result = launch()
  assert.equal(result.status, 0, result.stderr)
  const dest = open()
  assert.deepEqual(dest.prepare('SELECT app_name FROM observations').pluck().all(), ['Write'])
  assert.equal(dest.prepare("SELECT 1 FROM exclusions WHERE value='Paint'").get(), undefined)
  dest.close()
})

test('unreadable privacy settings block startup until repaired, including on a beta profile', () => {
  for (const existing of [false, true]) {
    const { legacy, launch, open } = world()
    if (existing) assert.equal(launch().status, 0)
    const { db, dir } = legacy(root)
    db.close()
    const file = path.join(dir, 'config.json')
    writeFileSync(file, '{"trackingPaused":true,')
    const bad = launch()
    assert.equal(bad.status, 78)
    assert.ok(!bad.stderr.includes('trackingPaused'))
    writeFileSync(file, JSON.stringify({ trackingControlsEnabled: true, trackingExcludedApps: ['Paint'] }))
    const retry = launch()
    assert.equal(retry.status, 0, retry.stderr)
    const dest = open()
    assert.deepEqual(dest.prepare('SELECT app_name FROM observations').pluck().all(), ['Write'])
    dest.close()
  }
})

test('a recent imported hour stays local even when mixed with beta activity and an automatic writer is enabled', async () => {
  const { legacy, launch, data } = world()
  legacy(root).db.close()
  assert.equal(launch().status, 0)
  const store = new Store(data)
  const storage = new Storage(store, data, { deletionStallMs: Infinity })
  const hour = day / 24
  for (const t of [start + 240000, start + 3 * hour]) {
    const beta = { run: 'beta', boot: 'test', platform: 'windows', source: 'test', tz: 'UTC', tz_offset_min: 0,
      app_id: null, app_name: null, title: null, title_state: null, title_raw: null, pid: null, window: null, app_path: null, detail: null }
    storage.importObservations([
      { ...beta, kind: 'focus', seq: t, event_wall_ms: t, event_mono_us: t * 1000, state: 'ok', app_id: 'example.new', app_name: 'New', title: 'New', title_state: 'ok' },
      { ...beta, kind: 'session', seq: t + 1, event_wall_ms: t + 90000, event_mono_us: (t + 90000) * 1000, state: 'locked' },
      { ...beta, kind: 'session', seq: t + 2, event_wall_ms: t + 120000, event_mono_us: (t + 120000) * 1000, state: 'unlocked' },
    ])
  }
  assert.deepEqual(storage.db.prepare("SELECT end_wall_ms-start_wall_ms FROM intervals WHERE app_id='example.new'").pluck().all(), [90000, 90000])
  const seen: string[] = []
  const hours = new HourWriting(storage, { log: () => {}, now: () => start + 5 * hour })
  hours.setWriter({ name: 'stub', async write(packet) { seen.push(packet.hour); throw new Error('offline') } })
  await hours.run()
  hours.stop()
  storage.stop()
  store.close()
  assert.deepEqual(seen, ['2024-02-12 14:00-15:00'])
})

test('terminating the writer mid-merge leaves only the old record and restart imports exactly once', () => {
  const { data, open, legacy, launch } = world()
  const { db, dir } = legacy(root)
  db.close()
  const args = [data, path.dirname(dir)]
  const cut = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { Store } from './capture/store.ts'
    import { Storage } from './storage/index.ts'
    import { importHistory } from './capture/v1History.ts'
    const [data, home] = process.argv.slice(1)
    const store = new Store(data)
    const storage = new Storage(store, data, { deletionStallMs: Infinity })
    storage.db.function('power_cut', () => process.exit(77))
    storage.db.exec("CREATE TEMP TRIGGER stop BEFORE INSERT ON observations WHEN NEW.app_name='Write' BEGIN SELECT power_cut(); END")
    importHistory(home, storage, () => {})
  `, ...args], { cwd: path.resolve(import.meta.dirname, '..'), timeout: 20000, encoding: 'utf8' })
  assert.equal(cut.status, 77, cut.stderr)
  const dest = open()
  assert.equal(dest.prepare('SELECT count(*) FROM observations').pluck().get(), 0)
  dest.close()
  assert.ok(readdirSync(data).some(f => f.startsWith('.upgrade-')))
  assert.equal(launch().status, 0)
  assert.equal(launch().status, 0)
  const after = open()
  assert.equal(after.prepare('SELECT count(*) FROM observations').pluck().get(), 2)
  after.close()
  assert.ok(!readdirSync(data).some(f => f.startsWith('.upgrade-')))
})

test('an open past month refreshes once on import, not on the next restart', () => {
  const { data, launch, legacy } = world()
  assert.equal(launch().status, 0)
  const read = Retrieval.open(path.join(data, DB_FILE))
  const calendar = new Reader(read.db, () => start + 400 * day)
  const totals = [month(calendar, '2024-02').total_ms]
  const watcher = new ChangeWatcher(read.db, data, c => {
    if (c.kind === 'hour') totals.push(month(calendar, '2024-02').total_ms)
  })
  legacy(root).db.close()
  for (let i = 0; i < 2; i++) {
    const result = launch()
    assert.equal(result.status, 0, result.stderr)
    watcher.catchUp()
    assert.deepEqual(totals, [0, 190000])
  }
  read.close()
})

test('400 imported days are visible to calendar, search and Chat without written summaries', async () => {
  const { data, launch, legacy } = world()
  const { db } = legacy(root)
  db.exec(`ALTER TABLE app_sessions ADD COLUMN window_title TEXT; DELETE FROM app_sessions;
    CREATE TABLE website_visits (id INTEGER PRIMARY KEY, browser_bundle_id TEXT, domain TEXT, url TEXT, page_title TEXT, visit_time INTEGER)`)
  const session = db.prepare(`INSERT INTO app_sessions VALUES (NULL, 'example.paper', 'Paper', ?, ?, 600, ?)`)
  const visit = db.prepare(`INSERT INTO website_visits VALUES (NULL, 'example.web', 'sample.invalid', 'https://sample.invalid/cups','Porcelain sample', ?)`)
  db.transaction(() => {
    for (let i = 0; i < 400; i++) {
      const t = start + i * day
      session.run(t, t + 600000, `Sketch ${i}`)
      visit.run(t + 120000)
    }
  })()
  db.close()
  const result = launch()
  assert.equal(result.status, 0, result.stderr)
  const now = () => start + 400 * day
  const read = Retrieval.open(path.join(data, DB_FILE))
  const calendar = new Reader(read.db, now)
  assert.equal(read.db.prepare('SELECT count(*) FROM hours').pluck().get(), 0)
  assert.equal(read.db.prepare('SELECT count(*) FROM observations').pluck().get(), 800)
  assert.equal(calendar.firstDay(), dateOf(start))
  for (let i = 0; i < 400; i++) {
    const t = start + i * day
    const view = calendar.day(dateOf(t))
    assert.equal(view.total_ms, 600000)
    assert.equal(view.hours[0]!.start_ms, t)
    assert.ok(view.hours[0]!.facts.titles.includes(`Sketch ${i}`))
  }
  assert.deepEqual(week(calendar, dateOf(start)).days.map(d => d.total_ms), Array(7).fill(600000))
  assert.equal(month(calendar, '2024-03').total_ms, 31 * 600000)
  assert.equal(search(read, 'Sketch 399', { perGroup: 8 }).windows[0]!.seen_in[0]!.hour_start_wall_ms, start + 399 * day)
  assert.equal(search(read, 'Porcelain', { perGroup: 8 }).pages[0]!.url, 'https://sample.invalid/cups')
  const noSend = () => assert.fail('no data leaves this test')
  const answer = await ask('What did I work on yesterday?', { reader: read, model: null, now,
    log: { recordRead: noSend, recordUsage: noSend, recordSend: noSend, settleSend: noSend } }, { maxHours: 12, maxSources: 40, perGroup: 8 })
  assert.equal(answer.kind, 'search_only')
  assert.deepEqual(answer.results.hours.map(h => h.start_wall_ms), [start + 399 * day])
  read.close()
})
