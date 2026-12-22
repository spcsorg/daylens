// Site icons: read from the browsers' own icon databases on this computer, kept with the record, and gone with it.
process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { Reader } from '../app/reader/queries.ts'
import { HistoryReader, MAC_HISTORY_BROWSERS } from '../capture/history.ts'
import { Deleter } from '../storage/deletion.ts'
import { diskContains, HOUR, MIN, rig, T0, tmpDir } from './storage/support.ts'

// T0 is 01:00 in Example/Town.
const NOON = T0 + 11 * HOUR
const SUPPORT = ['Library', 'Application Support']

// Not real pictures: each stands for one, and starts as a PNG does.
const png = (name: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from(name)])

type Icon = { pages: string[]; sizes: Record<number, Buffer> }

function chrome(home: string, visits: string[], icons: Icon[]): () => void {
  const root = path.join(home, ...SUPPORT, 'Google', 'Chrome')
  mkdirSync(path.join(root, 'Default'), { recursive: true })
  writeFileSync(path.join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Invented' } } } }))
  const history = new Database(path.join(root, 'Default', 'History'))
  history.exec(`
    CREATE TABLE urls (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR, hidden INTEGER DEFAULT 0 NOT NULL);
    CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER NOT NULL, visit_time INTEGER NOT NULL, transition INTEGER NOT NULL);
  `)
  for (const [i, url] of visits.entries()) {
    history.prepare('INSERT INTO urls (id, url, title) VALUES (?, ?, ?)').run(i + 1, url, 'A page')
    history.prepare('INSERT INTO visits (url, visit_time, transition) VALUES (?, ?, ?)').run(i + 1, BigInt(NOON + i * MIN) * 1000n + 11_644_473_600_000_000n, 0x30000000)
  }
  history.close()
  const db = new Database(path.join(root, 'Default', 'Favicons'))
  db.exec(`
    CREATE TABLE icon_mapping (id INTEGER PRIMARY KEY, page_url LONGVARCHAR NOT NULL, icon_id INTEGER);
    CREATE TABLE favicons (id INTEGER PRIMARY KEY, url LONGVARCHAR NOT NULL, icon_type INTEGER DEFAULT 1);
    CREATE TABLE favicon_bitmaps (id INTEGER PRIMARY KEY, icon_id INTEGER NOT NULL, last_updated INTEGER DEFAULT 0, image_data BLOB, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0);
  `)
  const add = ({ pages, sizes }: Icon) => {
    const id = db.prepare('INSERT INTO favicons (url) VALUES (?)').run('https://icons.example/').lastInsertRowid
    for (const p of pages) db.prepare('INSERT INTO icon_mapping (page_url, icon_id) VALUES (?, ?)').run(p, id)
    for (const [size, image] of Object.entries(sizes)) db.prepare('INSERT INTO favicon_bitmaps (icon_id, image_data, width, height) VALUES (?, ?, ?, ?)').run(id, image, Number(size), Number(size))
  }
  icons.forEach(add)
  return () => db.close()
}

function firefox(home: string, visits: string[], icons: (Icon & { root?: string })[]): void {
  const root = path.join(home, ...SUPPORT, 'Firefox')
  mkdirSync(path.join(root, 'invented.default'), { recursive: true })
  writeFileSync(path.join(root, 'profiles.ini'), '[Profile0]\nName=Invented\nIsRelative=1\nPath=invented.default\n')
  const history = new Database(path.join(root, 'invented.default', 'places.sqlite'))
  history.exec(`
    CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR, hidden INTEGER DEFAULT 0 NOT NULL);
    CREATE TABLE moz_historyvisits (id INTEGER PRIMARY KEY, from_visit INTEGER, place_id INTEGER, visit_date INTEGER, visit_type INTEGER);
  `)
  for (const [i, url] of visits.entries()) {
    history.prepare('INSERT INTO moz_places (id, url, title) VALUES (?, ?, ?)').run(i + 1, url, 'A page')
    history.prepare('INSERT INTO moz_historyvisits (place_id, visit_date, visit_type) VALUES (?, ?, 1)').run(i + 1, (NOON + i * MIN) * 1000)
  }
  history.close()
  const db = new Database(path.join(root, 'invented.default', 'favicons.sqlite'))
  db.exec(`
    CREATE TABLE moz_icons (id INTEGER PRIMARY KEY, icon_url TEXT NOT NULL, width INTEGER NOT NULL DEFAULT 0, root INTEGER NOT NULL DEFAULT 0, data BLOB);
    CREATE TABLE moz_pages_w_icons (id INTEGER PRIMARY KEY, page_url TEXT NOT NULL);
    CREATE TABLE moz_icons_to_pages (page_id INTEGER NOT NULL, icon_id INTEGER NOT NULL);
  `)
  for (const { pages, sizes, root } of icons) {
    const ids = Object.entries(sizes).map(([size, image]) => db.prepare('INSERT INTO moz_icons (icon_url, width, root, data) VALUES (?, ?, ?, ?)').run(root ?? 'https://icons.example/', Number(size), root ? 1 : 0, image).lastInsertRowid)
    for (const p of pages) {
      const page = db.prepare('INSERT INTO moz_pages_w_icons (page_url) VALUES (?)').run(p).lastInsertRowid
      for (const id of ids) db.prepare('INSERT INTO moz_icons_to_pages (page_id, icon_id) VALUES (?, ?)').run(page, id)
    }
  }
  db.close()
}

function setup() {
  const r = rig()
  r.clock.t = NOON + HOUR
  r.storage.start()
  const home = tmpDir()
  const copyDir = path.join(r.dir, 'history-copy')
  const reader = new HistoryReader(r.store, { home, copyDir, intervalMs: 60_000, now: () => r.clock.t, browsers: () => MAC_HISTORY_BROWSERS })
  // Icons are looked for once their pages are in the record: the second read.
  const read = async () => {
    await reader.readAll()
    r.store.flush()
    await reader.readAll()
    assert.equal(existsSync(path.join(copyDir, 'history.sqlite')), false, 'no copy of the browser’s icons is left')
  }
  const saved = () => r.q<{ site: string }>('SELECT site FROM site_icons ORDER BY site').map((x) => x.site)
  const icon = (site: string) => new Reader(r.store.database, () => r.clock.t).siteIcon(site)?.toString('latin1') ?? null
  const text = (image: Buffer) => image.toString('latin1')
  return { r, home, reader, read, saved, icon, text }
}

test('a site gets the icon most of its pages use in Chrome, at the largest size up to 64 pixels; a site never recorded is not saved', async () => {
  const s = setup()
  const close = chrome(s.home, ['https://www.garden.example/plan', 'https://docs.garden.example/', 'https://plain.example/'], [
    { pages: ['https://www.garden.example/plan', 'https://garden.example/beds'], sizes: { 16: png('small'), 48: png('right'), 128: png('huge') } },
    { pages: ['https://garden.example/alert'], sizes: { 64: png('alert') } },
    { pages: ['http://docs.garden.example:8080/'], sizes: { 256: png('docs') } },
    { pages: ['https://secret.example/'], sizes: { 32: png('secret') } },
  ])
  await s.read()
  assert.deepEqual(s.saved(), ['docs.garden.example', 'garden.example'])
  assert.equal(s.icon('garden.example'), s.text(png('right')))
  assert.equal(s.icon('docs.garden.example'), s.text(png('docs')))
  assert.equal(s.icon('plain.example'), null)
  close()
  s.r.close()
})

test('a Firefox icon is read from its own tables, a site’s root icon for pages that name none, and an SVG over a small picture', async () => {
  const s = setup()
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
  firefox(s.home, ['https://river.example/map', 'https://root.example/deep/page'], [
    { pages: ['https://river.example/map'], sizes: { 16: png('tiny'), 65535: svg } },
    { pages: [], root: 'https://root.example/favicon.ico', sizes: { 32: png('root') } },
  ])
  await s.read()
  assert.equal(s.icon('river.example'), s.text(svg))
  assert.equal(s.icon('root.example'), s.text(png('root')))
  s.r.close()
})

test('part of a site with no icon of its own takes the site’s', async () => {
  const s = setup()
  chrome(s.home, ['https://garden.example/', 'https://foo.garden.example/', 'https://garden.example.net/'], [{ pages: ['https://garden.example/'], sizes: { 32: png('garden') } }])()
  await s.read()
  assert.equal(s.icon('foo.garden.example'), s.text(png('garden')))
  assert.equal(s.icon('garden.example.net'), null)
  s.r.close()
})

test('a site with no icon yet is looked for again an hour later', async () => {
  const s = setup()
  chrome(s.home, ['https://garden.example/'], [])()
  await s.read()
  const db = new Database(path.join(s.home, ...SUPPORT, 'Google', 'Chrome', 'Default', 'Favicons'))
  db.exec(`INSERT INTO icon_mapping (page_url, icon_id) VALUES ('https://garden.example/', 1)`)
  db.prepare('INSERT INTO favicon_bitmaps (icon_id, image_data, width) VALUES (1, ?, 32)').run(png('garden'))
  db.close()
  await s.reader.readAll()
  assert.deepEqual(s.saved(), [])
  s.r.clock.t += HOUR
  await s.reader.readAll()
  assert.deepEqual(s.saved(), ['garden.example'])
  s.r.close()
})

test('a saved icon stays while any page of its site is recorded, and goes from the disk with the last one', async () => {
  const s = setup()
  const close = chrome(s.home, ['https://garden.example/', 'https://river.example/'], [
    { pages: ['https://garden.example/'], sizes: { 32: png('invented-garden-icon') } },
    { pages: ['https://river.example/'], sizes: { 32: png('invented-river-icon') } },
  ])
  close()
  await s.read()
  assert.deepEqual(s.saved(), ['garden.example', 'river.example'])
  await s.r.storage.deleteRange(NOON - HOUR, NOON - MIN).done
  assert.deepEqual(s.saved(), ['garden.example', 'river.example'])

  await s.r.storage.deleteSite('garden.example').purged
  assert.deepEqual(s.saved(), ['river.example'])
  assert.deepEqual(diskContains(s.r.dir, 'invented-garden-icon'), [])
  await s.reader.readAll()
  assert.deepEqual(s.saved(), ['river.example'], 'the browser still has the icon, but the site is no longer recorded')

  await s.r.storage.deleteSource('com.google.Chrome').purged
  assert.deepEqual(s.saved(), [])
  assert.deepEqual(diskContains(s.r.dir, 'invented-river-icon'), [])
  s.r.close()
})

test('shorter retention takes the icons of the sites it removes', async () => {
  const s = setup()
  chrome(s.home, ['https://garden.example/'], [{ pages: ['https://garden.example/'], sizes: { 32: png('garden') } }])()
  await s.read()
  assert.deepEqual(s.saved(), ['garden.example'])
  new Deleter(s.r.store.database).prune(NOON + 3 * HOUR, 0)
  assert.deepEqual(s.saved(), [])
  s.r.close()
})
