import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, rmdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { HistoryReader } from '../../capture/history.ts'
import { rig, T0 } from '../storage/support.ts'

test('unchanged history makes zero copies and skips the icon scan, WAL-only writes resume capture', async (t) => {
  const r = rig()
  t.after(() => r.close())
  const dir = path.join(r.dir, 'Firefox')
  const copyDir = path.join(r.dir, 'copy')
  mkdirSync(path.join(dir, 'a'), { recursive: true })
  writeFileSync(path.join(dir, 'profiles.ini'), '[Profile0]\nPath=a\n')
  const db = new Database(path.join(dir, 'a', 'places.sqlite'))
  t.after(() => db.close())
  db.pragma('journal_mode = WAL')
  db.exec("CREATE TABLE moz_places(id INTEGER PRIMARY KEY,url TEXT,title TEXT,hidden INTEGER); INSERT INTO moz_places VALUES(1,'https://example.org/','Example',0); CREATE TABLE moz_historyvisits(id INTEGER PRIMARY KEY,from_visit INTEGER,place_id INTEGER,visit_date INTEGER,visit_type INTEGER)")
  const add = db.prepare('INSERT INTO moz_historyvisits VALUES(?,0,1,?,1)')
  const reader = new HistoryReader(r.store, { home: r.dir, copyDir, intervalMs: 1000, now: () => T0, browsers: () => [{ name: 'Firefox', app_id: 'firefox', family: 'firefox', dir: ['Firefox'] }] })
  const count = () => r.q("SELECT id FROM observations WHERE kind = 'visit'").length
  add.run(1, T0 * 1000)
  await reader.readAll()
  assert.equal(count(), 1)
  await reader.readAll() // pick up the flushed site
  rmdirSync(copyDir)
  const prepare = t.mock.method(r.storage.db, 'prepare')
  await reader.readAll()
  assert.equal(existsSync(copyDir), false)
  assert.ok(!prepare.mock.calls.some(c => String(c.arguments[0]).includes('SELECT DISTINCT site')))
  const page = r.storage.db.prepare("INSERT INTO search_docs(kind,hour_start_wall_ms,site,url,first_wall_ms,last_wall_ms) VALUES('activity',0,?,?,0,0)")
  const icons = new Database(path.join(dir, 'a', 'favicons.sqlite'))
  icons.exec('CREATE TABLE moz_pages_w_icons(id, page_url); CREATE TABLE moz_icons_to_pages(page_id, icon_id); CREATE TABLE moz_icons(id, icon_url, root, width, data)')
  icons.close()
  page.run('fresh.example', 'https://fresh.example/a')
  await reader.readAll()
  assert.ok(existsSync(copyDir))
  rmdirSync(copyDir)
  page.run('fresh.example', 'https://fresh.example/b')
  await reader.readAll()
  assert.equal(existsSync(copyDir), false)
  add.run(2, (T0 + 1) * 1000)
  await reader.readAll()
  assert.equal(count(), 2)
})
