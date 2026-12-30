import Database from 'better-sqlite3'
import { constants, copyFileSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { Storage } from '../storage/index.ts'
import { checkedUpgrade, verifyDatabase } from '../storage/upgrade.ts'
import { importPersonal } from './v1Personal.ts'
import { hiddenEvidence } from './v1Hidden.ts'
import { FROM_KEY as HISTORY_FROM_KEY } from './history.ts'
import { cleanAddress } from './address.ts'
import { KNOWN_BROWSER_APP_IDS, KNOWN_BROWSER_EXES } from './defaults.ts'
import { basename, cleanTitle, type ObservationRow } from './normalize.ts'
import { MAX_ROW_SPAN_MS } from './store.ts'
import { appsByName, readV1Privacy, v1Dirs } from './v1Privacy.ts'

const MARK = 'v1_history_imported'
const INDEXED = 'v1_session_time_indexed'
const RETRY = 'v1_damaged_activity'
type Pending = { file: string; stamp: string; rows: Record<string, (string | number)[]> }
const SOURCE = 'v1_history'
const files = ['', '-wal', '-journal']

export function restoreV1Exclusions(appData: string, storage: Storage, review: boolean): 'ready' | 'review' | 'blocked' {
  const key = 'v1_exclusions_checked'
  if (storage.store.meta(key)) return 'ready'
  const { db, rules } = storage
  const removed = new Set(rules.exclusionPeriods.filter(p => p.rule.match === 'app_id' && Number.isFinite(p.to)).map(p => p.rule.value.toLowerCase()))
  const resolve = appsByName()
  const privacy = readV1Privacy(appData, process.platform, name => removed.size && resolve(name).some(id => removed.has(id.toLowerCase())) ? [] : [name])
  if (!privacy) return 'ready'
  if (privacy.damaged && !review) return 'blocked'
  const missing = privacy.rules.filter(rule => !rules.exclusionPeriods.some(p =>
    p.rule.match === rule.match && (p.rule.value.toLowerCase() === rule.value.toLowerCase() || p.rule.label.toLowerCase() === rule.value.toLowerCase())))
  if (missing.length) {
    checkedUpgrade(db, () => {
      const insert = db.prepare('INSERT INTO exclusions (match, value, label, is_default) VALUES (?, ?, ?, 0)')
      for (const rule of missing) insert.run(rule.match, rule.value, rule.label)
      if (!privacy.damaged) db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(key, '1')
    }, write => storage.bus.commit('exclusion', { imported: true }, write, () => rules.loadExclusions()))
  } else if (!privacy.damaged) {
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(key, '1')
  }
  return privacy.damaged ? 'review' : 'ready'
}

function stat(file: string) {
  const s = lstatSync(file, { throwIfNoEntry: false, bigint: true })
  if (s && !s.isFile()) throw new Error('invalid version 1 file')
  return s && `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
}

function profiles(appData: string, confirmed: boolean) {
  const sources = []
  for (const [index, dir] of v1Dirs(appData, process.platform).entries()) {
    const folder = lstatSync(dir, { throwIfNoEntry: false })
    if (!folder) continue
    if (!folder.isDirectory()) throw new Error('invalid version 1 directory')
    const config = path.join(dir, 'config.json')
    let onboarded = false
    try {
      if (stat(config)) onboarded = JSON.parse(readFileSync(config, 'utf8').replace(/^\uFEFF/, ''))?.onboardingComplete === true
    } catch (error) {
      if (!confirmed) throw error
    }
    let last = 0
    for (const name of ['config.json', 'daylens.sqlite', 'daylens.sqlite-wal', 'daylens.db', 'artifacts', 'generated-reports', 'tracker-owner.json']) {
      last = Math.max(last, lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0)
    }
    for (const name of ['daylens.sqlite', 'daylens.db']) {
      const file = path.join(dir, name)
      if (!stat(file)) continue
      const info = lstatSync(file)
      const wal = lstatSync(file + '-wal', { throwIfNoEntry: false })
      if (info.size === 0 && !wal?.size) continue
      sources.push({ file, rank: (onboarded ? 2 : 0) + (index === 0 ? 1 : 0), last, size: info.size + (wal?.size ?? 0) })
      break
    }
  }
  return sources.sort((a, b) => b.rank - a.rank || b.last - a.last || b.size - a.size)
}

function snapshot(file: string, dir: string): Database.Database {
  const dest = path.join(dir, 'history.sqlite')
  const stamps = files.map(s => stat(file + s))
  for (const [i, suffix] of files.entries()) {
    if (stamps[i]) copyFileSync(file + suffix, dest + suffix, constants.COPYFILE_EXCL)
  }
  if (files.some((s, i) => stamps[i] !== stat(file + s))) throw new Error('version 1 is still writing')
  return new Database(dest, { fileMustExist: true })
}

interface Session {
  bundle_id: string
  app_name: string
  start_time: number
  end_time: number | null
  duration_sec: number
  window_title?: string | null
}

interface Visit {
  browser_bundle_id: string | null
  domain: string
  url: string | null
  page_title: string | null
  visit_time: number
}

const states = new Map<string, [ObservationRow['kind'], string]>([
  ['lock_screen', ['session', 'locked']], ['unlock_screen', ['session', 'unlocked']],
  ['suspend', ['power', 'sleep']], ['resume', ['power', 'resume']],
  ['idle_start', ['input', 'idle']], ['idle_end', ['input', 'active']], ['away_end', ['input', 'active']],
])

function merge(src: Database.Database, storage: Storage, hidden: ReturnType<typeof hiddenEvidence>, pending: Pending, prior?: Pending) {
  const { db, rules, store } = storage
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
  const same = db.prepare(`SELECT 1 FROM observations WHERE event_wall_ms=? AND kind=? AND app_id IS ? AND url IS ? AND state IS ? AND source<>?`)
  const count = db.prepare('SELECT count(*) FROM observations').pluck()
  const before = count.get() as number
  let read = 0, imported = 0, filtered = 0, duplicates = 0, invalid = 0
  let first = Infinity
  function add(t: number, end: number, kind: ObservationRow['kind'], state: string, id: string | null, name: string | null, title: string | null, url: string | null = null, domain?: string) {
    read++
    if (!Number.isSafeInteger(t) || !Number.isSafeInteger(end) || end < t || end - t > MAX_ROW_SPAN_MS ||
        !Number.isSafeInteger(t * 1000) || [id, name, title].some(value => value != null && typeof value !== 'string') ||
        (kind === 'focus' && (!id || !name))) {
      invalid++
      return
    }
    if (kind === 'focus') end = hidden.cut(t, end, id, name)
    if (hidden.hidden(t, end, id, name, url, domain)) {
      filtered++
      return
    }
    const exe = id ? basename(id) : ''
    const browser = kind === 'focus' && id && (KNOWN_BROWSER_APP_IDS.has(id.toLowerCase()) || KNOWN_BROWSER_EXES.has(exe))
    const row: ObservationRow = {
      run: SOURCE, seq: read, boot: SOURCE, platform, source: SOURCE, kind, state, event_wall_ms: t, event_mono_us: t * 1000,
      tz, tz_offset_min: -new Date(t).getTimezoneOffset(), app_id: id, app_name: name, app_path: id && (id.includes('/') || id.includes('\\') || exe.endsWith('.exe')) ? id : null,
      window: null, pid: null, title: !browser && title ? cleanTitle(title).title : null, title_raw: null,
      title_state: browser ? 'withheld_browser' : title ? 'ok' : 'unavailable', detail: null, url,
    }
    if ((kind === 'visit' && !url) || rules.excluded(row) || rules.visitExcluded(row, t, Math.max(t, end - 1)) || !rules.accepts(t, id, url)) {
      filtered++
      return
    }
    if (same.get(t, kind, id, url, state, SOURCE)) {
      duplicates++
      return
    }
    const stop = rules.cut(t, Math.max(t, end), { ...row, id: 0, url, last_seen_wall_ms: end })
    store.insertHistorical(row, stop)
    first = Math.min(first, t)
    imported++
  }
  const has = (table: string) => src.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
  let expected = 0
  function* rows<T>(table: string, order: string) {
    const select = prior ? `${table} WHERE id IN (SELECT value FROM json_each(?))` : table
    const args = prior ? [JSON.stringify(prior.rows[table] ?? [])] : []
    expected += src.prepare(`SELECT count(*) FROM ${select}`).pluck().get(...args) as number
    for (const row of src.prepare(`SELECT * FROM ${select} ORDER BY ${order}, id`).iterate(...args) as Iterable<T & { id: string | number }>) {
      const previous = invalid
      yield row
      if (invalid !== previous) (pending.rows[table] ??= []).push(row.id)
    }
  }
  for (const s of rows<Session>('app_sessions', 'start_time')) {
    const end = s.end_time ?? (Number.isFinite(s.duration_sec) ? s.start_time + s.duration_sec * 1000 : NaN)
    add(s.start_time, end, 'focus', 'ok', s.bundle_id, s.app_name, s.window_title ?? null)
  }
  if (has('website_visits')) {
    for (const v of rows<Visit>('website_visits', 'visit_time')) {
      if (typeof v.domain !== 'string' || (v.url != null && typeof v.url !== 'string')) {
        read++
        invalid++
        continue
      }
      const address = cleanAddress(v.url || `https://${v.domain}/`)
      add(v.visit_time, v.visit_time, 'visit', 'normal', v.browser_bundle_id, null, v.page_title, address, v.domain)
    }
  }
  if (has('activity_state_events')) {
    for (const e of rows<{ event_ts: number; event_type: string }>('activity_state_events', 'event_ts')) {
      const state = states.get(e.event_type)
      if (state) add(e.event_ts, e.event_ts, state[0], state[1], null, null, null)
      else { read++; filtered++ }
    }
  }
  if (read !== expected || read !== imported + duplicates + filtered + invalid || count.get() !== before + imported) throw new Error('incomplete history')
  if (imported) {
    db.prepare(`INSERT INTO meta VALUES ('derive_from', ?) ON CONFLICT(key) DO UPDATE SET value=CAST(min(CAST(value AS INTEGER), ?) AS TEXT)`).run(String(first), first)
    storage.derived.refreshFromMark()
  }
  db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES(?,?)').run(MARK, '1')
  db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES(?,?)').run(INDEXED, '1')
  if (invalid) db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)').run(RETRY, JSON.stringify(pending))
  else if (prior) db.prepare('DELETE FROM meta WHERE key=?').run(RETRY)
  return { read, imported, filtered, duplicates, invalid }
}

export function importHistory(appData: string, storage: Storage, log: (line: string) => void): number | undefined {
  const historyDone = storage.store.meta(MARK)
  if (historyDone && !storage.store.meta(INDEXED)) {
    try {
      const { restored, kept } = checkedUpgrade(storage.db, () => {
        const result = storage.derived.restoreImportedTime(row => !storage.rules.excluded(row) && !storage.rules.visitExcluded(row, row.event_wall_ms, row.last_seen_wall_ms - 1))
        storage.db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(INDEXED, '1')
        return result
      }, write => storage.bus.commit('hour', { imported: true }, write))
      log(`v1 time restored=${restored} kept=${kept}`)
    } catch {
      log('v1 time index unchanged; retry on next start')
      return
    }
  }
  const retry = storage.store.meta(RETRY)
  const prior: Pending | undefined = retry ? JSON.parse(retry) : undefined
  if (historyDone && !prior && storage.store.meta('v1_personal_imported')) return
  const sources = profiles(appData, storage.store.meta('v1_privacy_review') === 'confirmed')
  const source = prior ? sources.find(s => path.relative(appData, s.file) === prior.file) : sources[0]
  if (!source) return
  const stamp = JSON.stringify(files.map(s => stat(source.file + s)))
  if (prior?.stamp === stamp) return
  const pending: Pending = { file: path.relative(appData, source.file), stamp, rows: {} }
  const staging = mkdtempSync(path.join(path.dirname(storage.store.file), '.upgrade-'))
  try {
    const src = snapshot(source.file, staging)
    try {
      verifyDatabase(src)
      const folder = path.dirname(source.file)
      const hidden = hiddenEvidence(src)
      if (hidden.any && !prior) {
        storage.db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)').run(HISTORY_FROM_KEY, String(Date.now()))
      }
      const result = checkedUpgrade(storage.db, () => {
        const activity = historyDone && !prior ? { read: 0, imported: 0, filtered: 0, duplicates: 0, invalid: 0 } : merge(src, storage, hidden, pending, prior)
        const counts = importPersonal(src, storage, folder, staging, hidden)
        return { ...activity, counts }
      }, write => storage.bus.commit('hour', { imported: true }, write))
      for (const line of result.counts) log(line)
      log(`v1 history read=${result.read} imported=${result.imported} filtered=${result.filtered} duplicates=${result.duplicates} invalid=${result.invalid} other_profiles=${sources.length - 1}`)
      if (!prior) return result.invalid + hidden.damaged
    } finally {
      src.close()
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
