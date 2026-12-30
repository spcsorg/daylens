import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { search as screen } from '../../app/reader/search.ts'
import { DB_FILE } from '../../capture/store.ts'
import { Reader } from '../../retrieval/reader.ts'
import { search } from '../../retrieval/search.ts'
import { app, focus, line } from '../support/lines.ts'
import { HOUR, MIN, rig, T0 } from '../storage/support.ts'
import { day, page } from './support.ts'

const notes = app('com.example.notes', { name: 'Notes' })
const editor = app('com.example.editor', { name: 'Editor' })
const chrome = app('com.google.Chrome', { name: 'Chrome' })

// The day from support.ts at T0, then two hours later, unlocked, the same page under a new title, the same file, and a note.
function twoHours(r: ReturnType<typeof rig>): void {
  day(r)
  const t = T0 + 2 * HOUR
  r.feed(line('session', { state: 'unlocked', snapshot: false }, t))
  r.feed(focus(editor, 'q4-budget.xlsx - Editor', t))
  r.feed(focus(chrome, null, t + 5 * MIN, 'app_changed'))
  r.store.insertObservation({ ...page(t + 5 * MIN, 'https://docs.example.com/d/budget', 'Q4 costs'), seq: 1 })
  r.feed(focus(notes, 'Budget questions for Keza', t + 10 * MIN, 'app_changed'))
  r.feed(focus(notes, 'Budget questions for Keza', t + 11 * MIN))
  r.store.flush()
  r.storage.writeHour({ start_wall_ms: T0, tz: 'Example/Town', status: 'written', title: 'Budget review with the team', sources: [{ app_id: 'com.example.editor' }] }, r.storage.hourBasis(T0))
}

const open = (r: { dir: string }) => Reader.open(path.join(r.dir, DB_FILE))

test('opening Search has no index warm-up request before the first query', () => {
  assert.equal('search_warm' in screen, false)
})

test('a window seen every day for a year resolves written and unwritten hours together', t => {
  const r = rig()
  t.after(() => r.close())
  const db = r.storage.db
  db.exec(`
    WITH RECURSIVE days(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM days WHERE n < 364)
    INSERT INTO search_docs(kind, hour_start_wall_ms, app_id, title, first_wall_ms, last_wall_ms)
      SELECT 'activity', ${T0}+n*86400000, 'notes', 'Orchard orders', ${T0}+n*86400000, ${T0 + MIN}+n*86400000 FROM days;
    INSERT INTO hours(start_wall_ms, end_wall_ms, tz, status, updated_wall_ms)
      VALUES (${T0}, ${T0 + HOUR}, 'Example/Town', 'facts', ${T0});
  `)
  const prepare = db.prepare.bind(db)
  let reads = 0
  db.prepare = ((sql: string) => {
    const st = prepare(sql)
    if (/FROM hours/i.test(sql)) {
      const get = st.get.bind(st)
      st.get = ((...args: unknown[]) => {
        reads++
        return get(...args)
      }) as typeof st.get
    }
    return st
  }) as typeof db.prepare
  const seen = search(new Reader(db), 'Orchard', { perGroup: 5 }).windows[0]!.seen_in
  assert.equal(seen.length, 365)
  assert.equal(seen[0]!.hour_id, null)
  assert.deepEqual(seen.at(-1), { hour_start_wall_ms: T0, hour_id: 1 })
  assert.equal(reads, 0, 'no individual hour lookups')
})

test('results come grouped into pages, files, windows and hours, each item once with every hour it was seen in, and say how to open', () => {
  const r = rig()
  twoHours(r)
  const reader = open(r)
  assert.ok(reader.warmSearch() > 0)
  const hourId = r.storage.hourAt(T0)!.id
  const res = search(reader, 'budget', { perGroup: 5 })

  assert.equal(res.pages.length, 1)
  const p = res.pages[0]!
  assert.equal(p.url, 'https://docs.example.com/d/budget')
  assert.equal(p.title, 'Q4 costs', 'the newest title is shown, though only the older one has the word')
  assert.deepEqual(p.seen_in, [{ hour_start_wall_ms: T0 + 2 * HOUR, hour_id: null }, { hour_start_wall_ms: T0, hour_id: hourId }])
  assert.deepEqual(p.open, { kind: 'url', url: 'https://docs.example.com/d/budget' })

  assert.deepEqual(res.files.map((f) => [f.file, f.app_id, f.seen_in.length]), [['q4-budget.xlsx', 'com.example.editor', 2]])
  assert.deepEqual(res.files[0]!.open, { kind: 'app', app_id: 'com.example.editor', app_name: 'Editor' })

  assert.deepEqual(res.windows.map((w) => [w.title, w.seen_in.map((s) => s.hour_start_wall_ms)]), [['Budget questions for Keza', [T0 + 2 * HOUR]]])
  assert.equal(res.windows[0]!.open.kind, 'app')

  assert.deepEqual(res.hours.map((h) => [h.hour_id, h.title]), [[hourId, 'Budget review with the team']])
  assert.deepEqual(res.hours[0]!.open, { kind: 'hour', hour_start_wall_ms: T0, hour_id: hourId })

  assert.deepEqual(search(reader, 'q4 budget xlsx', { perGroup: 5 }).windows, [], 'a window whose file name has the words is listed once, as the file')
  assert.deepEqual(search(reader, 'budget', { perGroup: 5, fromWallMs: T0 + HOUR }).hours, [], 'a date range applies')
  assert.equal(search(reader, 'budget', { perGroup: 5, fromWallMs: T0 + HOUR }).pages[0]!.seen_in.length, 1)
  reader.close()
  r.close()
})

test('each group stops at the number of items asked for, which has no default', () => {
  const r = rig()
  for (let i = 0; i < 6; i++) r.feed(focus(notes, `Budget draft ${i}`, T0 + i * MIN, 'app_changed'))
  r.store.flush()
  const reader = open(r)
  assert.deepEqual([search(reader, 'budget draft', { perGroup: 4 })].map((x) => [x.windows.length, x.more]), [[4, ['windows']]], 'a group says it had more')
  assert.deepEqual([search(reader, 'budget draft', { perGroup: 6 })].map((x) => [x.windows.length, x.more]), [[6, []]])
  assert.throws(() => search(reader, 'budget', { perGroup: 0 }), RangeError)
  assert.throws(() => search(reader, 'budget', {} as { perGroup: number }), RangeError)
  assert.deepEqual(search(reader, '"; DROP TABLE x; --', { perGroup: 4 }), { pages: [], files: [], windows: [], hours: [], more: [], looser: false }, 'query syntax typed by the user is never passed through')
  reader.close()
  r.close()
})

test('nothing a pending deletion covers is found, and an hour is found by the user’s own correction', () => {
  const r = rig(undefined, { holdDeletions: true })
  twoHours(r)
  const hourId = r.storage.hourAt(T0)!.id
  r.storage.correct(hourId, 'title', 'Forecast for the board')
  const reader = open(r)
  assert.deepEqual(search(reader, 'forecast board', { perGroup: 5 }).hours.map((h) => h.title), ['Forecast for the board'])
  r.clock.t = T0 + 3 * HOUR
  r.storage.deleteSource('com.example.editor')
  const res = search(reader, 'budget', { perGroup: 5 })
  assert.deepEqual(res.files, [])
  assert.deepEqual(res.hours, [], 'the hour drew on the deleted app')
  assert.deepEqual([res.pages.length, res.windows.length], [1, 1])
  r.storage.deleteSite('docs.example.com')
  assert.deepEqual(search(reader, 'budget', { perGroup: 5 }).pages, [])
  reader.close()
  r.close()
})

test('a search within dates reads only entries in them, and an item’s sightings read only its own entries', () => {
  const r = rig()
  r.feed(line('session', { state: 'unlocked', snapshot: false }, T0))
  for (let h = 0; h < 20; h++) {
    r.feed(focus(notes, `Budget notes ${h}`, T0 + h * HOUR, 'app_changed'))
    r.feed(focus(notes, 'Budget', T0 + h * HOUR + 10 * MIN, 'app_changed'))
  }
  r.store.flush()
  const reader = open(r)
  const prepare = reader.db.prepare.bind(reader.db)
  let rows = 0
  reader.db.prepare = ((sql: string) => {
    const st = prepare(sql)
    if (!/search MATCH|json_each/.test(sql)) return st
    const all = st.all.bind(st)
    st.all = ((...a: unknown[]) => {
      const out = all(...a) as unknown[]
      rows += out.length
      return out
    }) as typeof st.all
    return st
  }) as typeof reader.db.prepare
  const day = search(reader, 'budget', { perGroup: 5, fromWallMs: T0 + 5 * HOUR, toWallMs: T0 + 6 * HOUR })
  assert.deepEqual(day.windows.map((w) => w.title), ['Budget', 'Budget notes 5'])
  assert.ok(rows <= 6, `${rows} rows read for the two entries in that hour`)
  rows = 0
  const all = search(reader, 'budget', { perGroup: 1 })
  assert.deepEqual(all.windows.map((w) => [w.title, w.seen_in.length]), [['Budget', 20]])
  assert.ok(rows <= 64 + 64 + 20, `${rows} rows read`)
  reader.close()
  r.close()
})

test('when no entry has every word typed, search shows entries with any of them, labelled as looser matches', () => {
  const r = rig()
  twoHours(r)
  const reader = open(r)
  const exact = search(reader, 'budget xlsx', { perGroup: 5 })
  assert.deepEqual([exact.looser, exact.files.map((f) => f.file)], [false, ['q4-budget.xlsx']])
  const loose = search(reader, 'budget zebra', { perGroup: 5 })
  assert.equal(loose.looser, true)
  assert.deepEqual(loose.files.map((f) => f.file), ['q4-budget.xlsx'])
  assert.deepEqual([search(reader, 'zebra', { perGroup: 5 })].map((x) => [x.looser, x.files.length]), [[false, 0]], 'one word has nothing looser to fall back to')
  assert.deepEqual([search(reader, 'zebra okapi', { perGroup: 5 })].map((x) => [x.looser, x.files.length, x.windows.length]), [[false, 0, 0]], 'nothing looser found, nothing labelled')
  assert.equal(search(reader, 'budget zebra', { perGroup: 5, match: 'any' }).looser, false, 'Ask asks for any word itself')
  reader.close()
  r.close()
})

test('a title with several file names gives each file on its own, never the names run together', () => {
  const r = rig()
  for (let m = 0; m < 5; m++) r.feed(focus(editor, 'budget.ts and notes.md - Editor', T0 + m * MIN, m === 0 ? 'app_changed' : undefined))
  for (let m = 5; m < 8; m++) r.feed(focus(editor, 'budget.ts - Editor', T0 + m * MIN, m === 5 ? 'app_changed' : undefined))
  r.store.flush()
  const reader = open(r)
  const budget = search(reader, 'budget', { perGroup: 5 }).files
  assert.deepEqual(budget.map((f) => [f.file, f.sightings.length]), [['budget.ts', 2]], 'seen under both titles')
  assert.deepEqual(search(reader, 'notes', { perGroup: 5 }).files.map((f) => f.file), ['notes.md'])
  const both = search(reader, 'budget notes', { perGroup: 5 })
  assert.deepEqual([both.looser, both.files.map((f) => f.file).sort()], [true, ['budget.ts', 'notes.md']], 'no one file has both words: each is a looser match')
  reader.close()
  r.close()
})

test('search reads ranked matches only until each group is full', () => {
  const r = rig()
  // Long window titles rank below the pages, whose addresses have the words too.
  for (let i = 0; i < 200; i++) r.feed(focus(notes, `Budget draft ${i} with the notes from the long review meeting`, T0 + i * MIN, 'app_changed'))
  for (let i = 0; i < 3; i++) {
    const t = T0 + (200 + 2 * i) * MIN
    r.feed(focus(chrome, null, t, 'app_changed'))
    r.store.insertObservation({ ...page(t, `https://docs.example.com/budget-draft/${i}`, `Budget draft ${i}`), seq: 10 + i })
    r.feed(focus(chrome, null, t + MIN))
  }
  r.store.flush()
  const reader = open(r)
  const prepare = reader.db.prepare.bind(reader.db)
  let rows = 0
  reader.db.prepare = ((sql: string) => {
    const st = prepare(sql)
    if (!/search MATCH/.test(sql)) return st
    const all = st.all.bind(st)
    const iterate = st.iterate.bind(st)
    st.all = ((...a: unknown[]) => {
      const out = all(...a) as unknown[]
      rows += out.length
      return out
    }) as typeof st.all
    st.iterate = ((...a: unknown[]) => {
      const it = iterate(...a) as IterableIterator<unknown>
      return {
        next: () => {
          const n = it.next()
          if (!n.done) rows++
          return n
        },
        return: (v?: unknown) => it.return?.(v) ?? { done: true, value: v },
        [Symbol.iterator]() {
          return this
        },
      }
    }) as typeof st.iterate
    return st
  }) as typeof reader.db.prepare
  const res = search(reader, 'budget draft', { perGroup: 2 })
  assert.deepEqual([res.pages.length, res.windows.length, res.more], [2, 2, ['pages', 'windows']])
  // Ranked best first, the pages come first: three of each chosen (one to learn there are more), then each chosen item's
  // own sighting; nothing near the 200 windows that matched.
  assert.ok(rows <= 40, `${rows} rows read`)
  reader.close()
  r.close()
})

test('a page whose title names a file is found even when local files fill their group first', () => {
  const r = rig()
  r.feed(focus(chrome, null, T0, 'app_changed'))
  r.store.insertObservation({ ...page(T0, 'https://sheets.example.com/s/1', 'budget-old.xlsx'), seq: 1 })
  r.feed(focus(chrome, null, T0 + MIN))
  for (let i = 0; i < 5; i++) r.feed(focus(editor, `budget-${i}.xlsx - Editor`, T0 + (10 + i) * MIN, 'app_changed'))
  r.store.flush()
  const reader = open(r)
  const res = search(reader, 'budget xlsx', { perGroup: 2 })
  assert.deepEqual([res.files.length, res.more], [2, ['files']])
  assert.deepEqual(res.pages.map((p) => p.url), ['https://sheets.example.com/s/1'])
  reader.close()
  r.close()
})

test('a file whose name has spaces keeps its whole name in search, hour sources, and stores derived before the fix', async () => {
  const preview = app('com.example.preview', { name: 'Preview' })
  const r = rig()
  r.feed(focus(preview, 'Autumn menu proof.pdf — Preview', T0))
  r.feed(focus(editor, 'Menu (final).md - Editor', T0 + 10 * MIN, 'app_changed'))
  r.store.flush()
  const check = () => {
    const reader = open(r)
    reader.warmSearch()
    assert.deepEqual(search(reader, 'autumn', { perGroup: 5 }).files.map((f) => f.file), ['Autumn menu proof.pdf'])
    assert.deepEqual(reader.hourAt(T0)!.sources.filter((s) => s.kind === 'file').map((s) => s.file), ['Autumn menu proof.pdf', 'Menu (final).md'])
    reader.close()
  }
  check()
  // As stored before: the name cut to its last word, and a name with parentheses not seen at all.
  r.store.database.exec(`UPDATE intervals SET files = 'proof.pdf' WHERE files = 'Autumn menu proof.pdf'; UPDATE search_docs SET files = 'proof.pdf' WHERE files = 'Autumn menu proof.pdf'`)
  r.store.database.exec(`UPDATE intervals SET files = '' WHERE files = 'Menu (final).md'; UPDATE search_docs SET files = '' WHERE files = 'Menu (final).md'`)
  r.store.database.exec(`DELETE FROM migrations WHERE name = 'file_names_with_spaces'`)
  r.close()
  const again = rig(r.dir)
  check()
  again.close()
})
