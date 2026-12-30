import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { dbHostLookup, resolveHost } from '../capture/agents/gate.ts'
import type { Agent } from '../capture/agents/types.ts'
import { LOCK_END, LOCK_START, lastInput } from '../capture/agents/attribution.ts'
import {
  AGENT_MIGRATIONS, agentDeletedRecordsMigration, agentDeletedSessionsMigration, agentDeletedSpansMigration,
  agentDeletedSpansAppMigration, agentDeletedSpansWholeRangeMigration,
} from '../capture/agents/store.ts'
import { admitsSpan, type Span } from '../capture/agents/withheld.ts'
import type { ObservationRow, Privacy } from '../capture/normalize.ts'
import { DB_FILE, MAX_ROW_SPAN_MS, SCHEMA_VERSION, Store } from '../capture/store.ts'
import { AgentPolicy } from './agentPolicy.ts'
import { fenceEdges } from './deletion.ts'
import { Derived, HOUR_MS, MAX_INTERVAL_MS, hoursOf } from './derive.ts'
import { indexHour, pendingVerdict, type HourSource } from './hours.ts'
import { applyMigrations } from './migrations.ts'
import { Rules } from './rules.ts'
import { PRESENCE_KINDS, STORAGE_MIGRATIONS } from './schema.ts'
import { verifyDatabase } from './upgrade.ts'

export class ImportProblem extends Error {}

export interface HistoryPreview {
  token: string
  first: number | null
  last: number | null
  addedDay: number | null
  records: number
  hours: number
  rules: number
}

function copyHistory(selected: string, live: string, target: string): void {
  const file = statSync(selected).isDirectory() ? path.join(selected, DB_FILE) : selected
  const local = statSync(live)
  const before = statSync(file)
  if (!before.isFile()) throw new ImportProblem('wrong_history')
  if (before.dev === local.dev && before.ino === local.ino) throw new ImportProblem('current_history')
  if (!before.size) throw new ImportProblem('damaged_history')
  // Even a read-only SQLite connection can write shared memory beside the original.
  const wal = statSync(file + '-wal', { throwIfNoEntry: false })
  if (wal && !wal.isFile()) throw new ImportProblem('damaged_history')
  copyFileSync(file, target)
  chmodSync(target, 0o600)
  if (wal?.size) {
    copyFileSync(file + '-wal', target + '-wal')
    chmodSync(target + '-wal', 0o600)
  }
  const after = statSync(file)
  const end = statSync(file + '-wal', { throwIfNoEntry: false })
  if (before.mtimeMs !== after.mtimeMs || before.size !== after.size || wal?.mtimeMs !== end?.mtimeMs || wal?.size !== end?.size)
    throw new ImportProblem('busy_history')
}

function checkCopy(file: string): void {
  const db = new Database(file, { fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    verifyDatabase(db)
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").pluck().all())
    if (!['meta', 'observations', 'capture_runs', 'capture_gaps', 'exclusions'].every(t => tables.has(t))) throw new ImportProblem('wrong_history')
    const version = Number(db.prepare("SELECT value FROM meta WHERE key='schema_version'").pluck().get())
    if (!Number.isInteger(version) || version < 1) throw new ImportProblem('wrong_history')
    if (version > SCHEMA_VERSION || Number(db.pragma('user_version', { simple: true })) > 0) throw new ImportProblem('newer_history')
    if (tables.has('migrations')) {
      const known = new Set([...STORAGE_MIGRATIONS, ...AGENT_MIGRATIONS].map(m => m.name))
      for (const name of db.prepare('SELECT name FROM migrations').pluck().all() as string[])
        if (!known.has(name)) throw new ImportProblem('newer_history')
    }
    if ((db.pragma('table_info(observations)') as { name: string }[]).some(c => !/^[a-z_]+$/.test(c.name)))
      throw new ImportProblem('wrong_history')
    if (db.prepare('PRAGMA foreign_key_check').get()) throw new ImportProblem('damaged_history')
  } finally {
    db.close()
  }
}

type Observation = ObservationRow & { id: number; last_seen_wall_ms: number; recorded_wall_ms: number; repeat_count: number; url: string | null }

function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && Math.abs(value) < 8.64e15
}

function allowed(r: Rules, row: Observation, local: boolean): boolean {
  const { run, seq, app_id, url, event_wall_ms: start, last_seen_wall_ms: end } = row
  const through = row.kind === 'visit' && row.title ? Math.max(start, row.recorded_wall_ms) : Math.max(start, end - 1)
  return !r.removedObservation(run, seq) && r.accepts(start, app_id, url) && r.mayCover(app_id, url, start, through) &&
    !(local && r.excluded(row)) && !r.visitExcluded(row, start, through)
}

// An unpaired sleep, lock or idle can hide every later day. Only bring it over with its return, before any local work.
function unsafeStops(source: Database.Database, db: Database.Database, local: Rules, saved: Rules): Set<number> {
  const skip = new Set<number>()
  const occupied = db.prepare('SELECT end_wall_ms FROM intervals WHERE start_wall_ms<=? ORDER BY start_wall_ms DESC, end_wall_ms DESC LIMIT 1').pluck()
  const next = db.prepare('SELECT min(start_wall_ms) FROM intervals WHERE start_wall_ms>=?').pluck()
  let unlocked: number | undefined
  let awake: number | undefined
  let returned: number | undefined
  let active: number | undefined
  for (const row of source.prepare(`SELECT * FROM observations WHERE ${PRESENCE_KINDS} ORDER BY event_wall_ms DESC,id DESC`).iterate() as Iterable<Observation>) {
    const { event_wall_ms: at, state, kind } = row
    if (!state || !allowed(local, row, true) || !allowed(saved, row, false) || Number(occupied.get(at)) > at) continue
    const unsafe = (end: number | undefined, start = at) => {
      if (end !== undefined && ((occupied.get(start) as number | undefined) ?? -Infinity) <= start && ((next.get(start) as number | null) ?? Infinity) >= end) return false
      skip.add(row.id)
      return true
    }
    if (kind === 'input') {
      if (state === 'active') active = at
      if (state === 'idle') unsafe(active, Math.min(at, lastInput(row.detail) ?? at))
    } else if (kind === 'session') {
      if (LOCK_END.has(state)) unlocked = at
      if (LOCK_START.has(state)) unsafe(unlocked)
    } else if (kind === 'presence' && state === 'returned') returned = at
    else if (kind === 'power') {
      if (state === 'resume_user') awake = returned = at
      if (state === 'display_on') awake = at
      if (state === 'resume' && (row.source === 'v1_history' || !unsafe(returned))) awake = at
      if (state === 'sleep' && !unsafe(awake) && row.source !== 'v1_history') returned = at
    }
  }
  return skip
}

export function openHistory(selected: string, live: Store, local: Rules, transfer = false): SavedHistory {
  const dir = mkdtempSync(path.join(path.dirname(live.file), '.upgrade-'))
  let store: Store | undefined
  try {
    const file = path.join(dir, DB_FILE)
    copyHistory(selected, live.file, file)
    checkCopy(file)
    store = new Store(dir)
    applyMigrations(store.database, STORAGE_MIGRATIONS)
    if (hasTable(store.database, 'agent_sessions')) applyMigrations(store.database, AGENT_MIGRATIONS)
    verifyDatabase(store.database)
    if (store.database.prepare("SELECT 1 FROM deletions WHERE state='pending'").get()) throw new ImportProblem('pending_history')
    const copy = store
    // Split rows on the copy just as deletion does, so the parts outside a deleted range survive.
    copy.database.transaction(() => {
      for (const tombstone of local.tombstones) fenceEdges(copy.database, tombstone, () => copy.allocateObservationId())
    })()
    copy.database.pragma('query_only = ON')
    return new SavedHistory(store, transfer)
  } catch (error) {
    store?.close()
    rmSync(dir, { recursive: true, force: true })
    if (error instanceof ImportProblem) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new ImportProblem('missing_history')
    if (code === 'EACCES' || code === 'EPERM' || code === 'ENOSPC' || code === 'SQLITE_FULL') throw new ImportProblem('copy_failed')
    throw new ImportProblem('damaged_history')
  }
}

export class SavedHistory {
  readonly token = randomUUID()
  private readonly store: Store

  private readonly transfer: boolean

  constructor(store: Store, transfer = false) {
    this.transfer = transfer
    this.store = store
  }

  close(): void {
    this.store.close()
    rmSync(path.dirname(this.store.file), { recursive: true, force: true, maxRetries: 3 })
  }

  // Preview and commit make exactly the same decisions. Only commit runs inside the writer transaction.
  merge(live: Store, local: Rules, write: boolean): HistoryPreview {
    const db = live.database
    if (write && !db.inTransaction) throw new Error('transaction required')
    const source = this.store.database
    if (this.transfer) local = local.forTransfer()
    const sourceRules = new Rules(source, Date.now)
    const saved = this.transfer ? sourceRules.forTransfer() : sourceRules
    // The saved copy was pruned on its own clock. Only this computer's retention cutoff advances.
    saved.retentionDays = null
    const result: HistoryPreview = { token: this.token, first: null, last: null, addedDay: null, records: 0, hours: 0, rules: 0 }
    const cover = (start: number, end: number) => {
      result.first = Math.min(result.first ?? start, start)
      result.last = Math.max(result.last ?? end, end)
    }
    const added = (start: number) => { result.addedDay = Math.max(result.addedDay ?? start, start) }
    const skip = unsafeStops(source, db, local, saved)
    const ids = new Map<number, number>()
    const blocked = new Set<number>()
    const existing = db.prepare('SELECT * FROM observations WHERE event_wall_ms=?')
    const occupied = db.prepare('SELECT end_wall_ms FROM intervals WHERE start_wall_ms<=? ORDER BY start_wall_ms DESC, end_wall_ms DESC LIMIT 1').pluck()
    const tails = new Map<number, Observation>()
    const nextInterval = db.prepare('SELECT start_wall_ms FROM intervals WHERE start_wall_ms>? AND end_wall_ms>start_wall_ms ORDER BY start_wall_ms LIMIT 1').pluck()
    const focusAt = db.prepare("SELECT 1 FROM observations WHERE event_wall_ms=? AND kind IN ('focus','page')")
    const seen = new Map<string, number>()
    let at: number | undefined
    let firstNew: number | undefined
    // A run can reuse a sequence after deletion splits a row. Compare only rows at this instant.
    const identity = (o: Observation) => JSON.stringify([o.kind, o.app_id, o.app_path, o.window, o.title, o.url, o.document, o.state, o.detail])
    const origin = (o: Observation) => JSON.stringify([o.run, o.seq, o.kind])
    const remember = (row: Observation, id: number) => {
      seen.set(identity(row), id)
      seen.set(origin(row), id)
    }
    const columns = 'run,seq,boot,platform,source,kind,event_wall_ms,event_mono_us,tz,tz_offset_min,recorded_wall_ms,last_seen_wall_ms,repeat_count,app_id,app_name,app_path,pid,window,title,title_raw,title_state,state,detail,possibly_stale_since_wall_ms,url,document'
    const insert = db.prepare(`INSERT INTO observations(id,${columns}) VALUES (@id,${columns.split(',').map(c => '@' + c)})`)
    const rows = source.prepare(`SELECT id,${columns} FROM observations ORDER BY event_wall_ms, id`).iterate() as Iterable<Observation>
    for (const row of rows) {
      const { event_wall_ms: start, last_seen_wall_ms: end, tz_offset_min: offset } = row
      if (!validTime(start) || !validTime(end) || end < start || end - start > MAX_ROW_SPAN_MS || !Number.isInteger(offset) || Math.abs(offset) > 1440 ||
          !Number.isSafeInteger(row.seq) || typeof row.run !== 'string' || !['focus','page','visit','input','power','clock','session','presence'].includes(row.kind))
        throw new ImportProblem('damaged_history')
      cover(start, end)
      if (skip.has(row.id)) continue
      if (!allowed(local, row, true) || !allowed(saved, row, false)) {
        for (const h of hoursOf(start, end, offset)) blocked.add(h)
        continue
      }
      if (at !== start) {
        seen.clear()
        at = start
        for (const o of existing.all(start) as Observation[]) remember(o, o.id)
      }
      const prior = seen.get(origin(row)) ?? seen.get(identity(row))
      const until = row.kind === 'visit' ? undefined : occupied.get(start) as number | undefined
      // A backup can contain a longer sighting of a window the local recorder already saw.
      const covered = until !== undefined && until > start
      const edge = covered ? until : row.kind === 'focus' ? nextInterval.get(start) as number | undefined : undefined
      if (row.kind === 'focus' && edge !== undefined && end > edge &&
          local.cut(start, end, row) === end && saved.cut(start, end, row) === end) {
        let from = edge
        while (from < end) {
          const through = occupied.get(from) as number | undefined
          if (through !== undefined && through > from) {
            from = through
            continue
          }
          const to = Math.min(end, (nextInterval.get(from) as number | undefined) ?? end)
          if (!focusAt.get(from) && (tails.get(from)?.last_seen_wall_ms ?? -Infinity) < to) {
            tails.set(from, {
              ...row, event_wall_ms: from, last_seen_wall_ms: to, repeat_count: 0,
              event_mono_us: row.event_mono_us + (from - start) * 1000,
            })
          }
          from = to
        }
      }
      if (prior !== undefined) {
        ids.set(row.id, prior)
        continue
      }
      // A competing window or stop inside an existing interval would cut off the rest of that interval.
      if (covered) continue
      if (row.kind === 'focus') tails.delete(start)
      result.records++
      if (row.kind === 'focus' || row.kind === 'page' || row.kind === 'visit') added(start)
      const id = write ? live.allocateObservationId() : row.id
      ids.set(row.id, id)
      remember(row, id)
      if (write) {
        insert.run({ ...row, id })
        firstNew ??= id
      }
    }
    const touched: number[] = []
    for (const [from, row] of tails) {
      const id = write ? live.allocateObservationId() : row.id
      ids.set(row.id, id)
      result.records++
      added(from)
      if (write) {
        insert.run({ ...row, id })
        touched.push(id)
        firstNew ??= id
      }
    }
    this.mergeHours(db, local, saved, ids, blocked, write, result, cover, added)
    result.rules = mergeRules(db, source, write)
    if (firstNew !== undefined) {
      this.addGaps(live, local)
      const first = firstNew
      // Leave local intervals and their search entries in place. Both sets of boundaries apply before commit.
      new Derived(db, {
        admit: row => row.id >= first,
        cut: (start, end, row) => saved.cut(start, local.cut(start, end, row), row),
      }).refresh([first, ...touched])
    }
    return result
  }

  private addGaps(live: Store, local: Rules): void {
    const db = live.database
    const prior = db.prepare('SELECT 1 FROM capture_gaps WHERE start_wall_ms=@start_wall_ms AND end_wall_ms=@end_wall_ms AND reason=@reason AND scope=@scope')
    const insert = db.prepare('INSERT INTO capture_gaps(id,reason,scope,start_wall_ms,end_wall_ms) VALUES (@id,@reason,@scope,@start_wall_ms,@end_wall_ms)')
    const occupied = db.prepare('SELECT 1 FROM intervals WHERE start_wall_ms >= ? AND start_wall_ms < ? AND end_wall_ms > ? LIMIT 1')
    const gaps = this.store.database.prepare('SELECT reason,scope,start_wall_ms,end_wall_ms FROM capture_gaps WHERE end_wall_ms IS NOT NULL')
    for (const gap of gaps.iterate() as Iterable<{ start_wall_ms: number; end_wall_ms: number }>) {
      const { start_wall_ms: start, end_wall_ms: end } = gap
      if (occupied.get(start - MAX_INTERVAL_MS, end, start)) continue
      if (local.accepts(start, null, null) && local.mayCover(null, null, start, end - 1) && !prior.get(gap))
        insert.run({ ...gap, id: live.allocateGapId() })
    }
  }

  private mergeHours(db: Database.Database, local: Rules, saved: Rules, ids: Map<number, number>, blocked: Set<number>, write: boolean,
    result: HistoryPreview, cover: (start: number, end: number) => void, added: (start: number) => void): void {
    const source = this.store.database
    const deleted = [db, source].flatMap(conn => [
      ...(hasTable(conn, 'agent_deleted_sessions') ? [conn.prepare('SELECT 1 FROM agent_deleted_sessions WHERE agent=@agent AND session_id=@session')] : []),
      ...(hasTable(conn, 'agent_deleted_records') ? [conn.prepare("SELECT 1 FROM agent_deleted_records WHERE agent=@agent AND kind='session' AND key=@session")] : []),
      ...(hasTable(conn, 'agent_deleted_spans') ? [conn.prepare('SELECT 1 FROM agent_deleted_spans WHERE agent=@agent AND session_id=@session AND from_wall_ms<@end AND to_wall_ms>@start')] : []),
    ])
    const periods = [...local.exclusionPeriods, ...saved.exclusionPeriods]
    const excluded = (id: string | null, path: string | null, name: string | null, site: string | null, from: number, to: number) => {
      const matches = (privacy: Privacy) => privacy.excludes(id, path, null, name) || privacy.siteExcluded(site)
      return matches(local.privacy) || periods.some(p => p.from < to && p.to > from && p.from < p.to && matches(p.privacy))
    }
    let unknown: Span[] | undefined
    // A returning hour can cite an agent without carrying its original host table.
    const traces = [source, db].filter(conn => hasTable(conn, 'agent_hosts')).map(conn => ({
      hosts: dbHostLookup(conn),
      changes: conn.prepare('SELECT from_wall_ms FROM agent_hosts WHERE agent=? AND session_id=? AND from_wall_ms>? AND from_wall_ms<?').pluck(),
    }))
    const lookups = traces.map(t => t.hosts)
    // A parent link and its redacted host can be on opposite sides of a switch.
    if (traces.length === 2) lookups.push(dbHostLookup(source, db), dbHostLookup(db, source))
    const find = db.prepare('SELECT id, sources, observations FROM hours WHERE start_wall_ms=?')
    const corrections = source.prepare('SELECT * FROM corrections WHERE hour_id=? AND undone_wall_ms IS NULL ORDER BY id')
    const localFields = db.prepare('SELECT DISTINCT field FROM corrections WHERE hour_id=?').pluck()
    const insert = db.prepare(`INSERT INTO hours(start_wall_ms,end_wall_ms,tz,status,title,summary,detail,outcome,sources,observations,suggestion,writer,version,needs_rewrite,updated_wall_ms)
      VALUES (@start_wall_ms,@end_wall_ms,@tz,@status,@title,@summary,@detail,@outcome,@sources,@observations,@suggestion,@writer,@version,@needs_rewrite,@updated_wall_ms)`)
    const correct = db.prepare(`INSERT INTO corrections(hour_id,field,text,created_wall_ms,edit_id,field_edited)
      VALUES (@hour_id,@field,@text,@created_wall_ms,@edit_id,@field_edited)`)
    type SavedHour = { id: number; start_wall_ms: number; end_wall_ms: number; sources: string; observations: string; updated_wall_ms: number }
    for (const h of source.prepare('SELECT * FROM hours ORDER BY id').iterate() as Iterable<SavedHour>) {
      const { start_wall_ms: start, end_wall_ms: end } = h
      if (!validTime(start) || end !== start + HOUR_MS) throw new ImportProblem('damaged_history')
      cover(start, end - 1)
      const sources = JSON.parse(h.sources) as HourSource[]
      const refs = (JSON.parse(h.observations) as number[]).map(id => ids.get(id))
      // A session can follow its parent between apps within the same hour.
      const apps = new Set<string | null>([null])
      const withheld = sources.some(s => {
        if (s.app_id) apps.add(s.app_id)
        if (excluded(s.app_id ?? null, s.app_id ?? null, null, s.site ?? null, start, end)) return true
        if (!s.agent || !s.session) return false
        const agent = s.agent as Agent
        const sessions = new Set([s.session])
        const times = new Set([start])
        for (const session of sessions) {
          if (deleted.some(q => q.get({ agent, session, start, end }))) return true
          for (const { hosts, changes } of traces) {
            const parent = hosts.parent(agent, session)
            if (parent) sessions.add(parent)
            for (const at of changes.all(agent, session, start, end) as number[]) times.add(at)
          }
        }
        const edges = [...times].sort((a, b) => a - b)
        for (const [i, at] of edges.entries()) {
          const until = edges[i + 1] ?? end
          let known = false
          for (const hosts of lookups) {
            const host = resolveHost(hosts, agent, s.session, at)
            if (!host) continue
            known = true
            if (host.excluded || excluded(host.app_id, host.app_path, host.app_name ?? null, null, at, until)) return true
            if (host.app_id) apps.add(host.app_id)
          }
          if (!known) {
            unknown ??= [source, db].flatMap(conn => [local, saved].flatMap(rules => new AgentPolicy(conn, rules, Date.now).hostRefused(null)))
            if (!admitsSpan(unknown, at, until)) return true
          }
        }
        return false
      })
      const allowedText = (written: number) => [...apps].every(app => local.mayCover(app, null, start, end - 1, written))
      if (blocked.has(start) || refs.includes(undefined) || !local.accepts(start, null, null) || withheld ||
          pendingVerdict({ ...h, sources }, local.tombstones).verdict || !allowedText(h.updated_wall_ms)) continue
      const prior = find.get(start) as SavedHour | undefined
      // Undo is a local decision too. Never reactivate a field the person undid here.
      const taken = new Set(prior ? localFields.all(prior.id) : [])
      const edits = (corrections.all(h.id) as { field: string; edit_id: number | null; created_wall_ms: number }[])
        .filter(c => !taken.has(c.field) && allowedText(c.created_wall_ms))
      if (prior && !edits.length) continue
      result.hours++
      added(start)
      if (!write) continue
      const id = prior?.id ?? Number(insert.run({ ...h, observations: JSON.stringify(refs) }).lastInsertRowid)
      if (prior) {
        const combined = [...JSON.parse(prior.sources), ...sources]
        const observations = [...new Set([...JSON.parse(prior.observations), ...refs])]
        db.prepare('UPDATE hours SET sources=?, observations=?, version=version+1 WHERE id=?').run(JSON.stringify(combined), JSON.stringify(observations), id)
      }
      const groups = new Map<number, number>()
      for (const edit of edits) {
        const group = edit.edit_id
        const next = Number(correct.run({ ...edit, hour_id: id, edit_id: group === null ? null : groups.get(group) ?? null }).lastInsertRowid)
        if (group !== null && !groups.has(group)) {
          db.prepare('UPDATE corrections SET edit_id=? WHERE id=?').run(next, next)
          groups.set(group, next)
        }
      }
      indexHour(db, id)
    }
  }
}

function hasTable(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)
}

function mergeRules(db: Database.Database, source: Database.Database, write: boolean): number {
  let count = 0
  // A fresh install can receive deletion markers before its first read of any session logs.
  for (const [table, keys, migrations] of [
    ['agent_deleted_sessions', ['agent', 'session_id'], [agentDeletedSessionsMigration]],
    ['agent_deleted_records', ['agent', 'kind', 'key'], [agentDeletedRecordsMigration]],
    ['agent_deleted_spans', ['agent', 'session_id', 'app_id', 'from_wall_ms', 'to_wall_ms'],
      [agentDeletedSpansMigration, agentDeletedSpansAppMigration, agentDeletedSpansWholeRangeMigration]],
  ] as const) {
    if (!hasTable(source, table) || !source.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) continue
    const exists = hasTable(db, table)
    if (!exists && write) {
      for (const migration of migrations) {
        migration.up(db)
        db.prepare('INSERT INTO migrations (name, applied_wall_ms) VALUES (?, ?)').run(migration.name, Date.now())
      }
    }
    const prior = exists && db.prepare(`SELECT 1 FROM ${table} WHERE ${keys.map(k => k + '=@' + k).join(' AND ')}`)
    const columns = table === 'agent_deleted_sessions' ? [...keys, 'deleted_wall_ms'] : keys
    const insert = write && db.prepare(`INSERT INTO ${table}(${columns}) VALUES (${columns.map(k => '@' + k)})`)
    for (const row of source.prepare(`SELECT ${columns} FROM ${table}`).iterate() as Iterable<object>) {
      if (prior && prior.get(row)) continue
      count++
      if (insert) insert.run(row)
    }
  }
  for (const rule of source.prepare('SELECT match,value,label,is_default FROM exclusions').all() as { match: string; value: string }[]) {
    if (db.prepare('SELECT 1 FROM exclusions WHERE match=@match AND value=@value').get(rule)) continue
    count++
    if (write) {
      db.prepare('INSERT INTO exclusions(match,value,label,is_default) VALUES (@match,@value,@label,@is_default)').run(rule)
      const since = source.prepare('SELECT from_wall_ms FROM exclusion_periods WHERE match=@match AND value=@value AND to_wall_ms IS NULL').pluck().get(rule)
      if (since !== undefined) db.prepare('INSERT INTO exclusion_periods(match,value,from_wall_ms) VALUES (?,?,?)').run(rule.match, rule.value, since)
    }
  }
  for (const p of source.prepare('SELECT * FROM exclusion_periods WHERE to_wall_ms IS NOT NULL').all() as object[]) {
    if (db.prepare('SELECT 1 FROM exclusion_periods WHERE match=@match AND value=@value AND from_wall_ms=@from_wall_ms AND to_wall_ms=@to_wall_ms').get(p)) continue
    count++
    if (write) db.prepare('INSERT INTO exclusion_periods(match,value,from_wall_ms,to_wall_ms) VALUES (@match,@value,@from_wall_ms,@to_wall_ms)').run(p)
  }
  // Restore finished pause boundaries without pausing the new computer or reviving old browser holders.
  for (const p of source.prepare("SELECT * FROM pauses WHERE ended_wall_ms IS NOT NULL AND (holder IS NOT NULL AND holder <> 'edition' OR app_id IS NOT NULL OR gap_id IS NOT NULL OR until_wall_ms IS NOT ended_wall_ms)").all() as object[]) {
    if (db.prepare('SELECT 1 FROM pauses WHERE since_wall_ms=@since_wall_ms AND ended_wall_ms=@ended_wall_ms AND app_id IS @app_id').get(p)) continue
    count++
    if (write) db.prepare('INSERT INTO pauses(since_wall_ms,ended_wall_ms,app_id) VALUES (@since_wall_ms,@ended_wall_ms,@app_id)').run(p)
  }
  for (const d of source.prepare('SELECT * FROM deletions').all() as { id: number }[]) {
    let id = db.prepare(`SELECT id FROM deletions WHERE kind=@kind AND from_wall_ms IS @from_wall_ms AND to_wall_ms IS @to_wall_ms
      AND app_id IS @app_id AND site IS @site AND created_wall_ms=@created_wall_ms`).pluck().get(d) as number | undefined
    if (id === undefined) {
      count++
      if (write) id = Number(db.prepare(`INSERT INTO deletions(kind,from_wall_ms,to_wall_ms,app_id,site,created_wall_ms,state,announced)
        VALUES (@kind,@from_wall_ms,@to_wall_ms,@app_id,@site,@created_wall_ms,'purged','purged')`).run(d).lastInsertRowid)
    }
    for (const s of source.prepare('SELECT run,max_seq FROM deleted_seqs WHERE tombstone_id=?').all(d.id) as { run: string; max_seq: number }[]) {
      if (id !== undefined && db.prepare('SELECT 1 FROM deleted_seqs WHERE tombstone_id=? AND run=? AND max_seq>=?').get(id, s.run, s.max_seq)) continue
      count++
      if (write) db.prepare('INSERT INTO deleted_seqs VALUES (?,?,?) ON CONFLICT DO UPDATE SET max_seq=max(max_seq,excluded.max_seq)').run(id, s.run, s.max_seq)
    }
  }
  return count
}
