import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Reader, startOf } from '../../app/reader/queries.ts'
import { month } from '../../app/reader/month.ts'
import { sessionsWeek } from '../../app/reader/sessions.ts'
import { openReadOnly } from '../../retrieval/reader.ts'
import { rig, HOUR, MIN } from '../storage/support.ts'

process.env.TZ = 'America/New_York'
const start = '2026-03-01'
const now = startOf(start, 32)

test('Month and Week share range reads across local midnight and the spring clock change', (t) => {
  const r = rig()
  t.after(() => r.close())
  const db = r.storage.db
  const span = db.prepare("INSERT INTO intervals(obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state) VALUES(?,?,?,0,'example','Editor','Notes','ok')")
  const hour = db.prepare("INSERT INTO hours(start_wall_ms,end_wall_ms,tz,status,title,updated_wall_ms) VALUES(?,?,'UTC','written','Work',?)")
  db.transaction(() => {
    for (let i = 0; i < 31; i++) {
      for (let j = 0; j < 8; j++) {
        const at = startOf(start, i) + (8 + j) * HOUR
        span.run(i * 8 + j, at, at + 30 * MIN)
        hour.run(at, at + HOUR, now)
      }
    }
    const midnight = startOf(start, 8)
    span.run(999, midnight - MIN, midnight + MIN)
  })()
  const ro = openReadOnly(db.name)
  t.after(() => ro.close())
  const reader = new Reader(ro, () => now)
  const prepare = ro.prepare.bind(ro)
  const sql: string[] = []
  t.mock.method(ro, 'prepare', (s: string) => { sql.push(s); return prepare(s) })
  function measure<T>(label: string, fn: () => T) {
    sql.length = 0
    const at = performance.now()
    const value = reader.read(fn)
    t.diagnostic([label, sql.length, 'prepares', (performance.now() - at).toFixed(2), 'ms'].join(' '))
    return { value, count: sql.length }
  }
  const cold = measure('month', () => month(reader, '2026-03'))
  const warm = measure('repeat', () => month(reader, '2026-03'))
  const scans = sql.filter(s => s.includes('FROM intervals'))
  const week = measure('week', () => sessionsWeek(reader, '2026-03-08'))
  assert.equal(cold.value.total_ms, 31 * 4 * HOUR + 2 * MIN)
  assert.deepEqual(warm.value, cold.value)
  assert.deepEqual(week.value.days.map(d => d.total_ms), cold.value.days.slice(7, 14).map(d => d.total_ms))
  assert.equal(week.value.days[0]!.total_ms, 4 * HOUR + MIN)
  db.exec('DELETE FROM intervals')
  assert.equal(reader.read(() => month(reader, '2026-03')).total_ms, 0)
  assert.equal(reader.firstDay(), null)
  assert.ok(cold.count < 35 && week.count < 35)
  assert.deepEqual(scans, [])
  assert.equal(ro.pragma('cache_size', { simple: true }), -16000)
  assert.equal(db.pragma('cache_size', { simple: true }), -8000)
})

test('gap states and both visit seeks use the partial observation indexes', (t) => {
  const r = rig()
  t.after(() => r.close())
  const db = r.storage.db
  const reader = new Reader(db, () => now)
  const prepare = db.prepare.bind(db)
  const sql = new Set<string>()
  t.mock.method(db, 'prepare', (s: string) => { sql.add(s); return prepare(s) })
  db.exec(`INSERT INTO intervals(obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id)
    VALUES(1,${startOf(start)},${startOf(start) + MIN},0,'a'),(2,${startOf(start) + 2 * HOUR},${startOf(start) + 2 * HOUR + MIN},0,'b')`)
  reader.day(start)
  const plans = (pattern: RegExp) => [...sql].filter(s => pattern.test(s)).map(s => {
    const rows = prepare('EXPLAIN QUERY PLAN ' + s).all(...Array(s.split('?').length - 1).fill(now)) as { detail: string }[]
    return rows.map(r => r.detail).join(' ')
  })
  const presence = plans(/SELECT kind, state, event_wall_ms AS t(, id)? FROM observations/)
  const visits = plans(/FROM observations WHERE .*kind = 'visit'/)
  t.diagnostic(JSON.stringify({ presence, visits }))
  assert.equal(presence.length, 2)
  assert.equal(visits.length, 2)
  for (const plan of presence) assert.match(plan, /SEARCH observations USING .*observations_presence/)
  for (const plan of visits) assert.match(plan, /SEARCH observations USING .*observations_visits/)
})
