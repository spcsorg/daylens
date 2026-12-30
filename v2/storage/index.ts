// Step 2 storage: the single source of truth around the capture store. The capture service is the only
// writer; every other reader opens the database read-only and follows the change log (changes.ts).
import type Database from 'better-sqlite3'
import type { ExclusionRule } from '../capture/defaults.ts'
import { FROM_KEY as HISTORY_FROM_KEY } from '../capture/history.ts'
import { canonicalKeptTitleId, keptTitleIdentity, knownBrowser, Privacy, type GapPoint, type KeptTitleApp, type OrderingPoint, type ObservationRow } from '../capture/normalize.ts'
import type { AppIdentity } from '../capture/protocol.ts'
import { Store, WAL_AUTOCHECKPOINT } from '../capture/store.ts'
import { ChangeBus, type ChangeKind } from './changes.ts'
import { DeletionWorker, fenceEdges, fenceGaps, planAfter, planDeletion, pruneStep, type DeletionResult, type PruneResult } from './deletion.ts'
import { Derived, HOUR_MS, siteName, siteOf } from './derive.ts'
import { readFacts, type HourFacts } from './facts.ts'
import { clearHoursForRemoved, indexHour, pendingVerdict, readHour, sourceMatches, type Hour, type HourField, type HourSource } from './hours.ts'
import { ImportProblem, openHistory, type HistoryPreview, type SavedHistory } from './importHistory.ts'
import { applyMigrations } from './migrations.ts'
import { planAgentDeletion } from './agentDeletion.ts'
import { AgentPolicy } from './agentPolicy.ts'
import type { Span } from '../capture/agents/withheld.ts'
import { validAppRules, type AppRule } from '../app/shared/managedApps.ts'
import { DAY_MS, firmRules, fencedBy, pendingTombstones, Rules, searchFence, type PauseState, type Tombstone } from './rules.ts'
import { deletePrevious } from './previous.ts'
import { STORAGE_MIGRATIONS } from './schema.ts'
import { scrubBlocked } from './scrub.ts'
import { AgentStore, deleteAgentSession } from '../capture/agents/store.ts'
import { dbHostLookup, resolveHost, type GatePolicy, type SessionHost } from '../capture/agents/gate.ts'
import type { Agent } from '../capture/agents/types.ts'
import { immediate, isBusy } from './tx.ts'

export type { DeletionResult } from './deletion.ts'
export type { FactGap, FactInterval, HourFacts } from './facts.ts'
export { HOUR_FIELDS, readHour, type Hour, type HourField, type HourSource } from './hours.ts'
export type { PauseState, Tombstone } from './rules.ts'

const PRUNE_BATCH = 500
const CHANGE_LOG_KEEP_MS = 7 * DAY_MS

export interface HourInput {
  start_wall_ms: number
  tz: string
  status: 'facts' | 'written'
  title?: string | null
  summary?: string | null
  detail?: string | null
  outcome?: string | null
  suggestion?: string | null
  sources?: HourSource[]
  // The observations the text rests on; their apps and sites are added to the sources deletions match on.
  observations?: number[]
  writer?: string | null
}

export type PauseFor = 'hour' | 'tomorrow' | 'until_resumed'

// There is no start-of-day setting yet, so "until tomorrow" ends at the next local midnight (as on the browser branch).
export function nextLocalMidnight(nowMs: number): number {
  const d = new Date(nowMs)
  d.setHours(24, 0, 0, 0)
  return d.getTime()
}

// Both projects by all the folders they had when the person merged them.
export interface ProjectMerge {
  from: string[]
  into: string[]
}

export interface UsageEntry {
  kind: 'answer' | 'hour'
  provider: string
  model: string
  input_tokens: number
  output_tokens: number
  cost_micro_usd: number
  ref?: string | null
}

// One send to an AI, recorded as it goes out: an hour, an Ask answer, or the rewrite of a follow-up before it is answered.
export interface AiSendEntry {
  kind: 'answer' | 'hour' | 'rewrite'
  provider: string
  ref: string
}

// How a send ended. failed: no answer came back. unsent: it provably never left the computer, so it is not listed.
export type SendOutcome = 'answered' | 'failed' | 'unsent'

export interface PlanEntry {
  plan: string
  status: string
  confirmed_wall_ms: number
  expires_wall_ms?: number | null
  payload?: Record<string, unknown>
}

export interface AssistantRead {
  assistant: string
  tool: string
  from_wall_ms: number
  to_wall_ms: number
  query?: string | null
  // What the read returned: hours, and apps or sites whose activity it showed.
  hours?: number[]
  sources?: HourSource[]
}

export interface SearchHit {
  kind: 'activity' | 'hour'
  hour_start_wall_ms: number
  app_id: string
  app_name: string | null
  title: string
  url: string
  hour_id: number | null
  first_wall_ms: number
  last_wall_ms: number
}

/** What storage needs from the live capture pipeline when shared state changes under it. */
export interface CaptureControl {
  // Forget open rows and ask the helper for current state, so no row is extended across the change.
  interrupt(): void
  setPrivacy(privacy: Privacy): void
}

/** A deletion is in force (capture and import refuse the material) when this returns; `done` settles once it is removed. */
export interface AgentSessionRef {
  agent: Agent
  session_id: string
}

export interface DeletionHandle {
  tombstone: number
  // Deleting an app: the agent sessions in its time whose app is not known. They are not deleted; the confirmation
  // can offer them (deleteAgentSession).
  unknownAgentSessions?: AgentSessionRef[]
  // Removed from every table and the search index.
  done: Promise<DeletionResult>
  // Also gone from the files on disk (the write-ahead log can hold old pages while a reader uses them).
  purged: Promise<void>
}

export class KeepTitlesRefused extends Error {
  readonly reason: 'opens_web_links' | 'browser' | 'browser_engine' | 'engine_unknown' | 'unsigned' | 'already_kept' | 'ordering_unavailable'

  constructor(reason: KeepTitlesRefused['reason']) {
    const messages = {
      opens_web_links: "Daylens can't keep titles for apps that open web links, since they can show private browsing.",
      browser: "Daylens can't keep titles for browsers, since they can show private browsing.",
      browser_engine: "Daylens can't keep titles for browser engines, since they can show private browsing.",
      engine_unknown: "Daylens can't verify whether this app can show private browsing.",
      unsigned: "Daylens can't verify this app's signed identity.",
      ordering_unavailable: "Daylens can't verify the capture clock. Try keeping titles again when capture is available.",
      already_kept: 'Daylens already keeps titles for this app.',
    }
    super(messages[reason])
    this.reason = reason
  }
}

export class DeletedMaterialError extends Error {}
// The write references material a deletion is still removing; it would survive the deletion's planned work.
export class PendingDeletionError extends DeletedMaterialError {}
// The hour changed (rewritten, cleared by a deletion) or material in it was deleted after the result was computed.
export class StaleHourError extends Error {}

/** What an hour's text is computed from: read it before computing, pass it back when writing. */
export interface HourBasis {
  version: number | null
  deletion: number
  // How many agent tombstones each table holds: any change since means agent records the text may draw on are gone.
  agentTombstones: string
}

const NOTHING_CHANGED = 'storage is failing; nothing was changed'

export class Storage {
  readonly store: Store
  readonly db: Database.Database
  readonly bus: ChangeBus
  readonly derived: Derived
  readonly rules: Rules
  private readonly now: () => number
  private readonly orderingPoint: () => OrderingPoint | null | Promise<OrderingPoint | null>
  // The current boot as the helper names it; until it is read, titles kept in an earlier boot stay withheld.
  private bootPoint: OrderingPoint | null = null
  private bootRead: Promise<void> | null = null
  private capture: CaptureControl | null = null
  private pauseTimer: ReturnType<typeof setTimeout> | null = null
  private retentionTimer: ReturnType<typeof setTimeout> | null = null
  private readonly onError: (code: string) => void
  private backfill: Promise<void> = Promise.resolve()
  private stopped = false
  private readonly deletions: DeletionWorker

  private readonly holdDeletions: boolean

  /**
   * Called once a deletion is in force; it is done only when this settles. The capture service stops a first read of
   * agent logs here, whose staging copy may hold what was deleted.
   */
  onDeleted: () => Promise<void> = async () => {}

  /**
   * deletionStallMs: how long the deletion worker may commit nothing while it has work before capture takes
   * checkpointing back (Infinity: never). holdDeletions: commit each deletion's fence but leave its removal for the
   * next start (crash tests).
   */
  constructor(
    store: Store,
    dir: string,
    opts: { deletionStallMs: number; now?: () => number; orderingPoint?: () => OrderingPoint | null | Promise<OrderingPoint | null>; onError?: (code: string) => void; holdDeletions?: boolean },
  ) {
    this.holdDeletions = opts.holdDeletions ?? false
    this.store = store
    this.db = store.database
    this.now = opts.now ?? Date.now
    this.orderingPoint = opts.orderingPoint ?? (() => null)
    this.onError = opts.onError ?? (() => {})
    this.db.pragma('foreign_keys = ON')
    // Freed pages are overwritten, so deleted text does not linger in the file.
    this.db.pragma('secure_delete = ON')
    // The log is reused, not shrunk, after a large write (a rebuild, a big deletion); this caps what stays on disk.
    this.db.pragma('journal_size_limit = 16777216')
    applyMigrations(this.db, STORAGE_MIGRATIONS, this.now)
    this.bus = new ChangeBus(this.db, dir, this.now)
    this.rules = new Rules(this.db, this.now)
    this.agentRules = new AgentPolicy(this.db, this.rules, this.now)
    // Derivation follows the same rules as admission, so a rebuild never brings back deleted or paused time.
    this.derived = new Derived(this.db, {
      cut: (s, e, row) => this.rules.cut(s, e, row),
      admit: (row) => this.rules.accepts(row.event_wall_ms, row.app_id, row.url, true),
    })
    this.deletions = new DeletionWorker(store.file, opts.deletionStallMs)
    // The worker's large writes would otherwise be checkpointed inside capture's next commit, on the capture thread;
    // while it has work its own connection checkpoints after each of its commits instead.
    this.deletions.onCheckpoints = (worker) => {
      if (this.db.open) this.db.pragma(`wal_autocheckpoint = ${worker ? 0 : WAL_AUTOCHECKPOINT}`)
    }
    this.deletions.onStall = (stalled) => {
      if (stalled) this.onError('deletion_worker_stalled')
    }
    store.onWriteStart = () => this.deletions.captureWriting(true)
    store.onWriteEnd = () => this.deletions.captureWriting(false)
    store.writerYields = () => this.deletions.busy
    store.purgeFile = () =>
      this.deletions.purgeFile().catch((err: Error) => {
        this.onError(`purge_file_${err.message}`)
        return false
      })
    store.acceptObservation = (row) => this.admit(row)
    store.acceptExtension = (row, from, to) => {
      const url = (row as { url?: string | null }).url ?? null
      return this.rules.mayCover(row.app_id, url, from, to) && (row.kind !== 'visit' || !this.rules.visitExcluded(row, from, to))
    }
    store.onFlushed = () => {
      try {
        this.derived.refreshFromMark()
      } catch (err) {
        if (isBusy(err)) throw err
        // Derived state is rebuildable; a failure here never blocks capture.
        this.onError(`derive_${(err as { code?: string }).code ?? 'failed'}`)
      }
    }
  }

  attachCapture(control: CaptureControl): void {
    this.capture = control
    this.installPrivacy()
  }

  /** Arms the pause and retention timers, and resumes work left unfinished: derivation, and deletions still pending. */
  start(): void {
    // Without the scrub, no deletion or retention is ever reported purged; say so once at start as well.
    const blocked = scrubBlocked(this.db)
    if (blocked !== null) this.onError(blocked)
    // Only the capture service holding the store sends hours, so one still out from before it started got no answer.
    this.bus.commit('ai_send', {}, () => this.db.prepare(`UPDATE ai_sends SET state = 'failed' WHERE state = 'sending' AND kind = 'hour'`).run())
    this.backfill = this.runBackfill()
    this.backfill.catch(() => {})
    if (this.db.prepare(`SELECT 1 FROM meta WHERE key = 'retention_purge_pending'`).get()) this.retentionPurge = this.checkpointWhenFree()
    const announced = new Map((this.db.prepare('SELECT id, announced FROM deletions').all() as { id: number; announced: string | null }[]).map((d) => [d.id, d.announced]))
    for (const t of this.rules.tombstones) {
      if (t.state === 'pending') {
        this.track(this.finishDeletion(t.id))
          .then(() => this.purgeWhenFree(t.id))
          .catch((err: Error) => this.onError(`deletion_resume_${err.message}`))
        continue
      }
      // The worker's commit of done or purged and its announcement are separate; a crash between them leaves it unsaid.
      if (announced.get(t.id) === null) this.announceDone(t.id)
      if (t.state === 'done') this.purgeWhenFree(t.id).catch((err: Error) => this.onError(`purge_${err.message}`))
      if (t.state === 'purged' && announced.get(t.id) !== 'purged') this.purges.set(t.id, this.announcePurged(t.id))
    }
    this.expireDuePauses()
    // A pairing-key scrub an earlier run could not finish; the store retries it every minute until it completes.
    if (this.store.scrubOwed()) void this.store.retryScrub()
    this.scheduleRetention(60_000)
  }

  /** Resolves once derivation has caught up with everything captured before start(). */
  derivationSettled(): Promise<void> {
    return this.backfill
  }

  // Busy and other errors are retried with backoff; settled is reported only when the work is done.
  private async runBackfill(): Promise<void> {
    for (let wait = 50, merged = false; ; ) {
      if (this.stopped) throw new Error('storage stopped before derivation caught up')
      try {
        // A mark left by a capture flush whose derivation never ran becomes part of the backfill.
        if (!merged) {
          immediate(this.db, () => {
            this.db.exec(`INSERT INTO meta (key, value) SELECT 'derive_backfill_from', value FROM meta WHERE key = 'derive_from'
                          ON CONFLICT (key) DO UPDATE SET value = CAST(min(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)`)
            this.db.exec(`DELETE FROM meta WHERE key = 'derive_from'`)
          })
          merged = true
        }
        if (!this.derived.backfillStep()) return
        wait = 50
        await new Promise((r) => setImmediate(r))
      } catch (err) {
        if (!isBusy(err)) this.onError(`backfill_${(err as { code?: string }).code ?? 'failed'}`)
        await new Promise((r) => setTimeout(r, wait).unref())
        wait = Math.min(wait * 2, 5000)
      }
    }
  }

  stop(): void {
    this.stopped = true
    this.discardHistory()
    if (this.pauseTimer) clearTimeout(this.pauseTimer)
    if (this.retentionTimer) clearTimeout(this.retentionTimer)
    this.pauseTimer = this.retentionTimer = null
    void this.deletions.close()
  }

  // --- what may be stored --------------------------------------------------

  /** One rule for capture and import: paused, past retention, or deleted material is never written. */
  accepts(eventWallMs: number, appId: string | null, url: string | null): boolean {
    return this.rules.accepts(eventWallMs, appId, url)
  }

  /** Material that belongs to no app, such as a commit or a calendar event: refused if a pause or deletion covers any of [from, to]. */
  acceptsSpan(fromWallMs: number, toWallMs: number): boolean {
    return this.rules.mayCover(null, null, fromWallMs, toWallMs)
  }

  /**
   * The one gate for every row, from capture or import. An excluded app's row becomes an excluded gap; paused,
   * expired or deleted material is dropped.
   */
  private admit(row: ObservationRow & { url?: string | null; last_seen_wall_ms?: number }): boolean {
    if (this.rules.removedObservation(row.run, row.seq)) return false
    // A visit has no time of its own, so an excluded one leaves no excluded gap either.
    if (row.kind === 'visit' && (this.rules.excluded(row) || this.rules.visitExcluded(row, row.event_wall_ms))) return false
    if (this.rules.excluded(row) || ((row.kind === 'focus' || row.kind === 'page') && this.rules.visitExcluded(row, row.event_wall_ms))) {
      if (this.rules.accepts(row.event_wall_ms, null, null)) {
        const gap = this.store.openGap({ reason: 'excluded', scope: 'all', run: row.run, start: this.point(row.event_wall_ms), detail: null })
        this.store.closeGap(gap, this.point(Math.max(row.event_wall_ms, row.last_seen_wall_ms ?? row.event_wall_ms)))
      }
      return false
    }
    return this.rules.accepts(row.event_wall_ms, row.app_id, row.url ?? null)
  }

  private history?: { copy: SavedHistory; preview: HistoryPreview }

  previewHistory(selected: string, transfer = false): HistoryPreview {
    this.discardHistory()
    if (pendingTombstones(this.db).length) throw new ImportProblem('pending_history')
    const copy = openHistory(selected, this.store, this.rules, transfer)
    try {
      const preview = this.db.transaction(() => copy.merge(this.store, this.rules, false))()
      this.history = { copy, preview }
      return preview
    } catch (error) {
      copy.close()
      throw error instanceof ImportProblem ? error : new ImportProblem('damaged_history')
    }
  }

  discardHistory(token?: string): void {
    if (!this.history || (token !== undefined && token !== this.history.preview.token)) return
    const { copy } = this.history
    this.history = undefined
    try {
      copy.close()
    } catch {
      // Startup also removes interrupted imports.
      this.onError('history_cleanup_failed')
    }
  }

  importHistory(token: string): HistoryPreview {
    if (!this.history || this.history.preview.token !== token) throw new ImportProblem('expired_history')
    const { copy, preview } = this.history
    try {
      if (!preview.records && !preview.hours && !preview.rules) return preview
      return this.privacyWrite(true, () => this.bus.commit('exclusion', { imported: true }, () => {
        if (pendingTombstones(this.db).length) throw new ImportProblem('pending_history')
        const result = copy.merge(this.store, this.rules, true)
        if (JSON.stringify(result) !== JSON.stringify(preview)) throw new ImportProblem('expired_history')
        if (result.rules) this.forgetExcludedLogs(this.store.exclusions())
        return result
      }, result => {
        if (result.rules) {
          this.rules.loadTombstones()
          this.rules.loadPauses()
          this.installExclusions()
        }
      }))
    } finally {
      this.discardHistory()
    }
  }

  /** Re-import (a backup, an older Daylens): the same rules as capture, so deleted material stays deleted. */
  importObservations(rows: readonly (ObservationRow & { url?: string | null })[]): { imported: number; refused: number } {
    let imported = 0
    for (const r of rows) if (this.store.insertObservation(r) !== Store.REFUSED) imported++
    this.flushOrThrow()
    return { imported, refused: rows.length - imported }
  }

  /**
   * A privacy action keeps the deletion worker standing back from its first write until its change has committed:
   * the worker checks before each transaction, so the action gets the lock within one worker batch.
   */
  private privacyWrite<T>(flushFirst: boolean, write: () => T): T {
    this.deletions.captureWriting(true)
    try {
      if (flushFirst) this.flushOrThrow()
      return write()
    } catch (err) {
      // The change takes the lock before it writes anything, so a busy database means it never began.
      if (isBusy(err)) (err as Error).message = NOTHING_CHANGED
      throw err
    } finally {
      this.deletions.captureWriting(false)
    }
  }

  private flushOrThrow(): void {
    // Queued capture writes go in first, so a deletion or pause applies to everything captured before it.
    if (!this.store.flush(true)) throw new Error(NOTHING_CHANGED)
  }

  private point(wallMs = this.now()): GapPoint {
    return { wall_ms: wallMs, mono_us: null, boot: null }
  }

  // --- deletion --------------------------------------------------------------

  removePrevious(record: number): void {
    this.bus.commit('setting', { key: 'previous_records' }, () => this.db.prepare('DELETE FROM previous_records WHERE id=?').run(record))
  }

  deleteLast(ms: number): DeletionHandle {
    const now = this.now()
    return this.deleteRange(now - ms, now)
  }

  /**
   * Deletes everything stored, whatever its time: before now (also before 1970) by range, and what is dated after now
   * (a clock that ran ahead) by name. Nothing stored now is imported again; what is recorded after it is kept.
   */
  deleteEverything(): DeletionHandle {
    this.agentTables()
    return this.delete({ kind: 'range', from_wall_ms: null, to_wall_ms: this.now(), app_id: null, site: null }, true)
  }

  /** Deletes everything captured in [from, to). */
  deleteRange(fromWallMs: number, toWallMs: number): DeletionHandle {
    return this.delete({ kind: 'range', from_wall_ms: fromWallMs, to_wall_ms: toWallMs, app_id: null, site: null })
  }

  /**
   * Deletes one app's material, in a range or across all time, with the agent sessions known to have run in it.
   * Across all time means up to now: what the app does afterwards is recorded again unless it is excluded.
   */
  deleteSource(appId: string, range?: { from_wall_ms: number; to_wall_ms: number }): DeletionHandle {
    const to = range?.to_wall_ms ?? this.now()
    const unknown = this.unknownHostSessions(range?.from_wall_ms ?? Number.MIN_SAFE_INTEGER, to)
    const handle = this.delete({ kind: 'source', from_wall_ms: range?.from_wall_ms ?? null, to_wall_ms: to, app_id: appId.toLowerCase(), site: null })
    return { ...handle, unknownAgentSessions: unknown }
  }

  private agentTables(): AgentStore | null {
    if (this.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_hosts'`).get() === undefined) return null
    this.agentStore ??= new AgentStore(this.db, this.now)
    return this.agentStore
  }

  private agentStore: AgentStore | null = null

  // Sessions with a turn in [from, to) begun while the app they ran in was not known.
  private unknownHostSessions(from: number, to: number): AgentSessionRef[] {
    const agents = this.agentTables()
    if (!agents) return []
    const turns = this.db.prepare('SELECT agent, session_id, start_wall_ms FROM agent_turns WHERE start_wall_ms >= ? AND start_wall_ms < ? ORDER BY agent, session_id').all(from, to) as { agent: Agent; session_id: string; start_wall_ms: number }[]
    const out = new Map<string, AgentSessionRef>()
    for (const t of turns) {
      const key = `${t.agent}\n${t.session_id}`
      if (!out.has(key) && agents.hostAt(t.agent, t.session_id, t.start_wall_ms) === null) out.set(key, { agent: t.agent, session_id: t.session_id })
    }
    return [...out.values()]
  }

  /** What the agent gate asks storage, live and for the first read's merge. */
  private readonly agentRules: AgentPolicy

  agentPolicy(): GatePolicy {
    return this.agentRules.gatePolicy()
  }

  agentHostAllowed(host: SessionHost | null, atWallMs: number): boolean {
    return this.agentRules.hostAllowed(host, atWallMs)
  }

  agentHostRefused(host: SessionHost | null): Span[] {
    return this.agentRules.hostRefused(host)
  }

  agentHostExcludedAt(host: SessionHost, atWallMs: number): boolean {
    return this.agentRules.hostExcludedAt(host, atWallMs)
  }

  agentAppDeleted(appId: string): Span[] {
    return this.agentRules.appDeleted(appId)
  }

  excludesAgentHost(host: SessionHost): boolean {
    return this.agentRules.hostExcluded(host)
  }

  /**
   * Inside the transaction that adds an exclusion: the logs of sessions it now holds back (in the app, or whose app is
   * not known while it may be) keep no path, read position or parser state. The reader keeps their positions in memory.
   */
  private forgetExcludedLogs(rules: readonly ExclusionRule[]): void {
    if (this.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_hosts'`).get() === undefined) return
    const privacy = new Privacy(rules)
    const look = dbHostLookup(this.db)
    let unknown: boolean | null = null
    const del = this.db.prepare('DELETE FROM agent_sources WHERE agent = ? AND session_id = ?')
    for (const s of this.db.prepare('SELECT DISTINCT agent, session_id FROM agent_sources WHERE session_id IS NOT NULL').all() as { agent: Agent; session_id: string }[]) {
      const host = resolveHost(look, s.agent, s.session_id, Number.MAX_SAFE_INTEGER)
      const held = host === null ? (unknown ??= this.agentRules.unknownExcluded(privacy, rules)) : host.excluded === true || (host.app_id !== null && privacy.excludes(host.app_id, host.app_path, null, host.app_name))
      if (held) del.run(s.agent, s.session_id)
    }
  }

  /** Deletes one agent session for good (one a deleted app's confirmation offered); resolves once it is purged. */
  async deleteAgentSession(agent: Agent, session: string): Promise<boolean> {
    if (!this.agentTables()) return true
    this.privacyWrite(true, () =>
      this.bus.commit('deletion', { agent_session: true }, () => {
        const { sessions, copies } = deleteAgentSession(this.db, agent, session, this.now())
        // A fork's hours lose their text only where they could draw on the copies that went.
        clearHoursForRemoved(this.db, agent, [...sessions.map((s) => ({ session: s, from: Number.MIN_SAFE_INTEGER, to: Number.MAX_SAFE_INTEGER })), ...copies], this.now())
      }),
    )
    await this.onDeleted()
    // One a reader holds up is retried, and health says so meanwhile.
    return this.store.retryScrub()
  }

  /** Deletes one site (and its subdomains), in a range or across all time. */
  deleteSite(site: string, range?: { from_wall_ms: number; to_wall_ms: number }): DeletionHandle {
    const s = siteName(site) ?? site.toLowerCase()
    return this.delete({ kind: 'site', from_wall_ms: range?.from_wall_ms ?? null, to_wall_ms: range?.to_wall_ms ?? this.now(), app_id: null, site: s })
  }

  private delete(t: Omit<Tombstone, 'id' | 'state'>, everything = false): DeletionHandle {
    let tombstone: number
    try {
      tombstone = this.privacyWrite(true, () => this.bus.commit(
        'deletion',
        { state: 'started', kind: t.kind, from_wall_ms: t.from_wall_ms, to_wall_ms: t.to_wall_ms },
        () => {
          const id = Number(
            this.db
              .prepare(`INSERT INTO deletions (kind, from_wall_ms, to_wall_ms, app_id, site, created_wall_ms, state) VALUES (?, ?, ?, ?, ?, ?, 'pending')`)
              .run(t.kind, t.from_wall_ms, t.to_wall_ms, t.app_id, t.site, this.now()).lastInsertRowid,
          )
          fenceEdges(this.db, t, () => this.store.allocateObservationId())
          if (t.kind === 'range' && t.to_wall_ms !== null) fenceGaps(this.db, t.from_wall_ms ?? Number.MIN_SAFE_INTEGER, t.to_wall_ms, () => this.store.allocateGapId())
          // The agent plan first: the hours plan takes in every hour citing a session it reaches.
          if (t.kind === 'range' || (t.kind === 'source' && t.app_id !== null)) {
            planAgentDeletion(this.db, id, t.kind === 'range' ? null : t.app_id, t.from_wall_ms ?? Number.MIN_SAFE_INTEGER, t.to_wall_ms ?? Number.MAX_SAFE_INTEGER)
          }
          planDeletion(this.db, id, t)
          deletePrevious(this.db, t, everything)
          if (everything) {
            this.putSetting('project_merges', [])
            this.putSetting('project_splits', [])
            planAfter(this.db, id, t.to_wall_ms!)
          }
          return id
        },
        () => {
          this.rules.loadTombstones()
          this.store.forgetOpenRows()
          this.capture?.interrupt()
        },
      ))
    } catch (err) {
      this.rules.loadTombstones()
      throw err
    }
    if (this.holdDeletions) return { tombstone, done: new Promise(() => {}), purged: new Promise(() => {}) }
    const done = this.track(this.finishDeletion(tombstone, this.onDeleted()))
    // A removal that purged as it finished has its announcement registered there; purgeWhenFree returns it.
    return { tombstone, done, purged: done.then(() => this.purgeWhenFree(tombstone)) }
  }

  private readonly inFlight = new Set<Promise<unknown>>()

  private track<T>(p: Promise<T>): Promise<T> {
    this.inFlight.add(p)
    const forget = () => this.inFlight.delete(p)
    p.then(forget, forget)
    return p
  }

  /** Resolves once every deletion started so far (or resumed at start) has finished or failed. */
  async deletionsSettled(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight])
  }

  // `staged`: settles once no copy outside the database (the first read's staging) holds what the deletion removed.
  private async finishDeletion(tombstone: number, staged: Promise<void> = Promise.resolve()): Promise<DeletionResult> {
    const [result] = await Promise.all([this.deletions.run(tombstone, this.now()), staged])
    this.announceDone(tombstone)
    if (result.purged) this.purges.set(tombstone, this.announcePurged(tombstone))
    return result
  }

  private announceDone(tombstone: number): void {
    const done = this.announceDeletion('done', tombstone)
    this.doneAnnouncements.set(tombstone, done)
    void done.then(() => this.doneAnnouncements.delete(tombstone))
  }

  private readonly doneAnnouncements = new Map<number, Promise<void>>()

  // The done announcement may still be retrying against a busy lock; purged never reaches listeners before it.
  private announcePurged(tombstone: number): Promise<void> {
    return (this.doneAnnouncements.get(tombstone) ?? Promise.resolve()).then(() => this.announceDeletion('purged', tombstone))
  }

  /**
   * Announces a deletion's state from the capture thread without waiting on the lock: while another connection holds
   * it, the announcement is retried with backoff and each failed try is reported. Settles once committed; stopping
   * leaves it unsettled.
   */
  private announceDeletion(state: 'done' | 'purged', tombstone: number): Promise<void> {
    return new Promise((resolve) => {
      const attempt = (retryMs: number) => {
        if (this.stopped) return
        const busyTimeout = Number(this.db.pragma('busy_timeout', { simple: true }))
        this.db.pragma('busy_timeout = 0')
        try {
          this.bus.commit('deletion', { state, tombstone }, () => this.db.prepare('UPDATE deletions SET announced = ? WHERE id = ?').run(state, tombstone), () => this.rules.loadTombstones())
          resolve()
        } catch (err) {
          this.onError(`deletion_announce_${(err as { code?: string }).code ?? 'failed'}`)
          setTimeout(() => attempt(Math.min(retryMs * 2, 30_000)), retryMs).unref()
        } finally {
          this.db.pragma(`busy_timeout = ${busyTimeout}`)
        }
      }
      attempt(100)
    })
  }

  private readonly purges = new Map<number, Promise<void>>()
  private retentionPurge: Promise<void> | null = null

  /** Resolves once text pruned by retention is gone from the files on disk. */
  retentionPurged(): Promise<void> {
    return this.retentionPurge ?? Promise.resolve()
  }

  private async checkpointWhenFree(): Promise<void> {
    for (let wait = 250; ; wait = Math.min(wait * 2, 30_000)) {
      if (this.stopped) return new Promise<void>(() => {})
      let ok = false
      try {
        ok = await this.deletions.checkpoint()
      } catch (err) {
        if (this.stopped) return new Promise<void>(() => {})
        this.onError(`checkpoint_${(err as Error).message}`)
      }
      if (ok) return
      await new Promise<void>((r) => setTimeout(r, wait).unref())
    }
  }

  /** Retries moving deleted pages out of the log, with backoff, until no reader holds them. */
  private purgeWhenFree(tombstone: number): Promise<void> {
    let p = this.purges.get(tombstone)
    if (p) return p
    // Stopping leaves it unsettled and the tombstone 'done': the next start resumes the purge.
    const never = () => new Promise<void>(() => {})
    p = (async () => {
      for (let wait = 250; ; wait = Math.min(wait * 2, 30_000)) {
        if (this.stopped) return never()
        let ok = false
        try {
          ok = await this.deletions.purge(tombstone)
        } catch (err) {
          if (this.stopped) return never()
          this.onError(`purge_${(err as Error).message}`)
        }
        if (ok) return this.announcePurged(tombstone)
        await new Promise<void>((r) => setTimeout(r, wait).unref())
      }
    })()
    this.purges.set(tombstone, p)
    return p
  }

  // --- hours, corrections, threads ----------------------------------------

  /** Inside the writing transaction: refuse what references an hour, app, site or span a pending deletion covers. */
  private refuseFenced(hourIds: readonly number[], sources: readonly HourSource[] = [], span?: { from_wall_ms: number; to_wall_ms: number }): void {
    const pending = pendingTombstones(this.db)
    if (pending.length === 0) return
    const hour = this.db.prepare('SELECT start_wall_ms, end_wall_ms, sources FROM hours WHERE id = ?')
    for (const id of hourIds) {
      if (fencedBy(this.db, 'hour', id).length > 0) throw new PendingDeletionError('this hour is being deleted')
      const h = hour.get(id) as { start_wall_ms: number; end_wall_ms: number; sources: string } | undefined
      if (h && pendingVerdict({ ...h, sources: JSON.parse(h.sources) as HourSource[] }, pending).verdict !== null) throw new PendingDeletionError('this hour is being deleted')
    }
    for (const t of pending) {
      const overlaps = !span || ((t.to_wall_ms === null || span.from_wall_ms < t.to_wall_ms) && (t.from_wall_ms === null || span.to_wall_ms > t.from_wall_ms))
      if (!overlaps) continue
      if (span && t.kind === 'range') throw new PendingDeletionError('this span is being deleted')
      if (sources.some((src) => sourceMatches(t, src))) throw new PendingDeletionError('this app or site is being deleted')
    }
  }

  hourBasis(startWallMs: number): HourBasis {
    const h = this.db.prepare('SELECT version FROM hours WHERE start_wall_ms = ?').get(startWallMs) as { version: number } | undefined
    const d = this.db.prepare('SELECT max(id) AS id FROM deletions').get() as { id: number | null }
    return { version: h?.version ?? null, deletion: d.id ?? 0, agentTombstones: this.agentTombstones() }
  }

  // Per table: a session deletion drops its span tombstones as it adds its own, so a total can stay level.
  private agentTombstones(): string {
    if (!this.agentTables()) return ''
    const tables = ['agent_deleted_sessions', 'agent_deleted_records', 'agent_deleted_spans']
    return (this.db.prepare(`SELECT ${tables.map((t) => `(SELECT count(*) FROM ${t})`).join(` || '/' || `)} AS n`).get() as { n: string }).n
  }

  /** Whether an agent turn active in [from, to) is still open with nothing on record from `to` on. */
  agentTurnOpen(fromWallMs: number, toWallMs: number): boolean {
    if (!this.agentTables()) return false
    return this.db.prepare('SELECT 1 FROM agent_turns WHERE last_activity_wall_ms >= ? AND last_activity_wall_ms < ? AND end_state IS NULL AND replayed = 0 LIMIT 1').get(fromWallMs, toWallMs) !== undefined
  }

  /**
   * What was recorded in [from, to) as one snapshot, captured lines flushed first. Refused while a deletion that
   * overlaps the span is still being carried out, so nothing it covers can be written into an hour.
   */
  hourFacts(fromWallMs: number, toWallMs: number): HourFacts {
    this.flushOrThrow()
    return this.db.transaction(() => {
      for (const t of pendingTombstones(this.db)) {
        if ((t.from_wall_ms === null || toWallMs > t.from_wall_ms) && (t.to_wall_ms === null || fromWallMs < t.to_wall_ms)) {
          throw new PendingDeletionError('material in this span is being deleted')
        }
      }
      return readFacts(this.db, this.agentTables(), fromWallMs, toWallMs)
    })()
  }

  writeHour(h: HourInput, basis: HourBasis): Hour {
    this.flushOrThrow()
    const start = h.start_wall_ms
    const end = start + HOUR_MS
    const corrected = this.hourAt(start)
    const keep = corrected?.corrected.length ? corrected : null
    const observations = [...new Set([...(h.observations ?? []), ...(keep?.observations ?? [])])]
    const sources = this.citedSources([...(h.sources ?? []), ...(keep?.sources ?? [])], observations)
    const current = this.db.prepare('SELECT version FROM hours WHERE start_wall_ms = ?').get(start) as { version: number } | undefined
    if ((current?.version ?? null) !== basis.version) throw new StaleHourError('the hour changed after this text was computed')
    for (const t of this.rules.tombstones) {
      const overlaps = (t.from_wall_ms === null || end > t.from_wall_ms) && (t.to_wall_ms === null || start < t.to_wall_ms)
      if (overlaps && t.id > basis.deletion) throw new StaleHourError('material in this hour was deleted after this text was computed')
    }
    if (this.agentTombstones() !== basis.agentTombstones) throw new StaleHourError('agent records were deleted after this text was computed')
    for (const t of this.rules.tombstones) {
      const overlaps = (t.from_wall_ms === null || end > t.from_wall_ms) && (t.to_wall_ms === null || start < t.to_wall_ms)
      if (!overlaps) continue
      const covers = t.kind === 'range' && (t.from_wall_ms ?? -Infinity) <= start && (t.to_wall_ms ?? Infinity) >= end
      const uses = sources.some((s) => sourceMatches(t, s))
      if (covers || uses) throw new DeletedMaterialError('this hour draws on deleted material')
    }
    const id = this.bus.commit('hour', { start_wall_ms: start }, () => {
      const v = {
        start,
        end,
        tz: h.tz,
        status: h.status,
        title: h.title ?? null,
        summary: h.summary ?? null,
        detail: h.detail ?? null,
        outcome: h.outcome ?? null,
        suggestion: h.suggestion ?? null,
        sources: JSON.stringify(sources),
        observations: JSON.stringify(observations),
        writer: h.writer ?? null,
        now: this.now(),
      }
      const row = this.db
        .prepare(
          `INSERT INTO hours (start_wall_ms, end_wall_ms, tz, status, title, summary, detail, outcome, sources, observations, suggestion, writer, updated_wall_ms)
           VALUES (@start, @end, @tz, @status, @title, @summary, @detail, @outcome, @sources, @observations, @suggestion, @writer, @now)
           ON CONFLICT (start_wall_ms) DO UPDATE SET tz = excluded.tz, status = excluded.status, title = excluded.title, summary = excluded.summary,
             detail = excluded.detail, outcome = excluded.outcome, sources = excluded.sources, observations = excluded.observations, suggestion = excluded.suggestion,
             writer = excluded.writer, version = version + 1, needs_rewrite = 0, updated_wall_ms = excluded.updated_wall_ms
           RETURNING id`,
        )
        .get(v) as { id: number }
      indexHour(this.db, row.id)
      return row.id
    })
    return this.hour(id)!
  }

  // A cited observation or agent session that is no longer recorded was deleted (or never existed): the text is refused.
  private citedSources(given: HourSource[], observations: number[]): HourSource[] {
    const out = [...given]
    const seen = new Set(given.map((s) => JSON.stringify(s)))
    const add = (s: HourSource) => {
      const k = JSON.stringify(s)
      if (seen.has(k)) return
      seen.add(k)
      out.push(s)
    }
    const row = this.db.prepare('SELECT app_id, url FROM observations WHERE id = ?')
    for (const id of observations) {
      const o = row.get(id) as { app_id: string | null; url: string | null } | undefined
      if (!o) throw new DeletedMaterialError('this hour cites an observation that is no longer recorded')
      if (o.app_id) add({ app_id: o.app_id })
      const site = siteOf(o.url)
      if (site) add({ site })
    }
    const agents = this.agentTables()
    for (const s of given) {
      if (s.agent === undefined && s.session === undefined) continue
      if (!agents || !s.agent || !s.session) throw new DeletedMaterialError('this hour cites an agent session that is not recorded')
      if (this.db.prepare('SELECT 1 FROM agent_deleted_sessions WHERE agent = ? AND session_id = ?').get(s.agent, s.session)) {
        throw new DeletedMaterialError('this hour cites a deleted agent session')
      }
    }
    return out
  }

  /** The hour as every screen shows it: the user's latest correction of a field wins over the written text. */
  hour(id: number): Hour | null {
    return readHour(this.db, id)
  }

  hourAt(startWallMs: number): Hour | null {
    const row = this.db.prepare('SELECT id FROM hours WHERE start_wall_ms = ?').get(startWallMs) as { id: number } | undefined
    return row ? this.hour(row.id) : null
  }

  correct(hourId: number, field: HourField, text: string): number {
    return this.bus.commit('correction', { hour_id: hourId, field }, () => {
      this.refuseFenced([hourId])
      const id = Number(this.db.prepare('INSERT INTO corrections (hour_id, field, text, created_wall_ms) VALUES (?, ?, ?, ?)').run(hourId, field, text, this.now()).lastInsertRowid)
      indexHour(this.db, hourId)
      return id
    })
  }

  editHour(start: number, title?: string, summary?: string): number {
    if (!Number.isSafeInteger(start) || start < 0 || start >= this.now() || start < (this.cutoff() ?? 0)) throw new Error('no_hour')
    if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.trim().length > 200)) throw new Error('bad_correction')
    if (summary !== undefined && (typeof summary !== 'string' || summary.trim().length > 512)) throw new Error('bad_correction')
    this.flushOrThrow()
    const end = start + HOUR_MS
    return this.bus.commit('correction', { start_wall_ms: start }, () => {
      const existing = this.hourAt(start)
      const facts = readFacts(this.db, this.agentTables(), start, Math.min(end, this.now()))
      const visits = this.db.prepare("SELECT id FROM observations WHERE kind = 'visit' AND event_wall_ms >= ? AND event_wall_ms < ?").all(start, Math.min(end, this.now())) as { id: number }[]
      const observations = [...new Set([...facts.intervals.map((i) => i.obs_id), ...visits.map((v) => v.id)])]
      if (!observations.length && !existing?.title && !existing?.corrected.length) throw new Error('no_hour')
      const sources = this.citedSources(existing?.sources ?? [], observations)
      this.refuseFenced(existing ? [existing.id] : [], sources, { from_wall_ms: start, to_wall_ms: end })
      for (const t of this.rules.tombstones) {
        if (t.kind === 'range' && (t.from_wall_ms ?? -Infinity) <= start && (t.to_wall_ms ?? Infinity) >= end) throw new Error('no_hour')
      }
      const now = this.now()
      const id = existing?.id ?? Number(this.db.prepare("INSERT INTO hours (start_wall_ms, end_wall_ms, tz, status, sources, observations, updated_wall_ms) VALUES (?, ?, ?, 'facts', ?, ?, ?)").run(start, end, Intl.DateTimeFormat().resolvedOptions().timeZone, JSON.stringify(sources), JSON.stringify(observations), now).lastInsertRowid)
      if (existing) this.db.prepare('UPDATE hours SET sources = ?, observations = ? WHERE id = ?').run(JSON.stringify(sources), JSON.stringify([...new Set([...existing.observations, ...observations])]), id)
      const insert = this.db.prepare('INSERT INTO corrections (hour_id, field, text, created_wall_ms, edit_id, field_edited) VALUES (?, ?, ?, ?, ?, 1)')
      const given = ([['title', title], ['summary', summary]] as const).flatMap(([field, text]) => (text === undefined ? [] : [{ field, text: text.trim(), was: existing?.[field] ?? '' }]))
      const changed = given.filter((g) => g.text !== g.was.trim())
      // Generated text saved just as it was is the person choosing it.
      const chosen = given.filter((g) => g.text && !existing?.corrected.includes(g.field))
      let edit: number | null = null
      for (const { field, text } of changed.length > 0 ? changed : chosen) {
        const row = insert.run(id, field, text, now, edit)
        edit ??= Number(row.lastInsertRowid)
      }
      if (edit === null) throw new Error('bad_correction')
      this.db.prepare('UPDATE corrections SET edit_id = ? WHERE id = ?').run(edit, edit)
      indexHour(this.db, id)
      return edit
    })
  }

  undoHourEdit(start: number, editId: number): void {
    if (!Number.isSafeInteger(start) || start < (this.cutoff() ?? 0) || !Number.isSafeInteger(editId)) throw new Error('no_hour')
    this.bus.commit('correction', { start_wall_ms: start, undone: editId }, () => {
      const h = this.hourAt(start)
      if (!h || !this.db.prepare('SELECT 1 FROM corrections WHERE hour_id = ? AND edit_id = ? AND undone_wall_ms IS NULL').get(h.id, editId)) throw new Error('no_edit')
      this.refuseFenced([h.id], h.sources, { from_wall_ms: start, to_wall_ms: start + HOUR_MS })
      this.db.prepare('UPDATE corrections SET undone_wall_ms = ? WHERE hour_id = ? AND edit_id = ? AND undone_wall_ms IS NULL').run(this.now(), h.id, editId)
      indexHour(this.db, h.id)
    })
  }

  /** Undo restores what was shown before this correction: an earlier correction, or the written text. */
  undoCorrection(correctionId: number): void {
    const c = this.db.prepare('SELECT hour_id FROM corrections WHERE id = ? AND undone_wall_ms IS NULL').get(correctionId) as { hour_id: number } | undefined
    if (!c) return
    this.bus.commit('correction', { hour_id: c.hour_id, undone: correctionId }, () => {
      this.db.prepare('UPDATE corrections SET undone_wall_ms = ? WHERE id = ?').run(this.now(), correctionId)
      indexHour(this.db, c.hour_id)
    })
  }

  createThread(title: string, hourIds: number[] = []): number {
    return this.bus.commit('hour', { thread: 'created' }, () => {
      this.refuseFenced(hourIds)
      const now = this.now()
      const id = Number(this.db.prepare('INSERT INTO threads (title, created_wall_ms, updated_wall_ms) VALUES (?, ?, ?)').run(title, now, now).lastInsertRowid)
      for (const h of hourIds) this.db.prepare('INSERT OR IGNORE INTO thread_hours (thread_id, hour_id) VALUES (?, ?)').run(id, h)
      return id
    })
  }

  linkHour(threadId: number, hourId: number): void {
    this.bus.commit('hour', { thread: threadId }, () => {
      if (fencedBy(this.db, 'thread', threadId).length > 0) throw new PendingDeletionError('this thread is being deleted')
      this.refuseFenced([hourId])
      this.db.prepare('INSERT OR IGNORE INTO thread_hours (thread_id, hour_id) VALUES (?, ?)').run(threadId, hourId)
      this.db.prepare('UPDATE threads SET updated_wall_ms = ? WHERE id = ?').run(this.now(), threadId)
    })
  }

  deleteThread(threadId: number): void {
    this.bus.commit('hour', { thread: threadId, deleted: true }, () => this.db.prepare('DELETE FROM threads WHERE id = ?').run(threadId))
  }

  /** A thread linked to an hour that a pending deletion covers shows no title until the deletion has run. */
  threadsForHour(hourId: number): { id: number; title: string }[] {
    // Titles and their fences must come from one snapshot, even if cleanup finishes between reads.
    return this.db.transaction(() => {
      const threads = this.db.prepare('SELECT t.id, t.title FROM threads t JOIN thread_hours th ON th.thread_id = t.id WHERE th.hour_id = ? ORDER BY t.id').all(hourId) as { id: number; title: string }[]
      const pending = pendingTombstones(this.db)
      if (pending.length === 0) return threads
      const hoursOf = this.db.prepare('SELECT h.start_wall_ms, h.end_wall_ms, h.sources FROM hours h JOIN thread_hours th ON th.hour_id = h.id WHERE th.thread_id = ?')
      return threads.map((t) => {
        const fenced =
          fencedBy(this.db, 'thread', t.id).length > 0 ||
          (hoursOf.all(t.id) as { start_wall_ms: number; end_wall_ms: number; sources: string }[]).some(
            (h) => pendingVerdict({ ...h, sources: JSON.parse(h.sources) as HourSource[] }, pending).verdict !== null,
          )
        return fenced ? { ...t, title: '' } : t
      })
    })()
  }

  // --- pause -----------------------------------------------------------------

  /** Pauses capture for an hour, until tomorrow, until resumed, or until a given time. Nothing stamped inside is stored. */
  pause(until: PauseFor | number | null): PauseState {
    return this.privacyWrite(true, () => this.startPause(until, null))
  }

  /**
   * Pauses one app (a browser paused from the Daylens extension): nothing it shows is stored, neither its pages nor
   * its windows, and the time it is in front is a paused gap. Other apps keep recording.
   */
  pauseApp(appId: string, until: PauseFor | number | null, holder: string | null = null): PauseState {
    return this.privacyWrite(true, () => this.startPause(until, appId.toLowerCase(), holder))
  }

  private startPause(until: PauseFor | number | null, appId: string | null, holder: string | null = null): PauseState {
    const prior = this.activePauses().find((p) => p.app_id === appId && p.holder === holder)
    const since = this.now()
    const untilWallMs =
      typeof until === 'number' ? until : until === 'hour' ? since + HOUR_MS : until === 'tomorrow' ? nextLocalMidnight(since) : null
    const state = this.bus.commit(
      'pause',
      { since_wall_ms: since, until_wall_ms: untilWallMs, ...(appId === null ? {} : { app: true }) },
      () => {
        if (prior) this.writePauseEnd(prior, Math.max(prior.since_wall_ms, since))
        // A paused app's gap is written while it is in front; a pause of everything is one gap.
        const gap = appId === null
          ? this.store.writeGapNow({ reason: 'paused', scope: 'all', run: null, start: this.point(since), detail: null }, untilWallMs === null ? null : this.point(untilWallMs))
          : null
        const id = Number(this.db.prepare('INSERT INTO pauses (since_wall_ms, until_wall_ms, gap_id, app_id, holder) VALUES (?, ?, ?, ?, ?)').run(since, untilWallMs, gap, appId, holder).lastInsertRowid)
        return { id, since_wall_ms: since, until_wall_ms: untilWallMs, ended_wall_ms: null, gap_id: gap, app_id: appId, holder }
      },
      () => this.installPauses(),
    )
    this.armPauseTimer()
    return state
  }

  /**
   * Refuses everything between the last recording and `from`, whichever reader brings it later: browser history and
   * agent logs reach back to before a person agreed to be recorded, or to while someone else was signed in.
   */
  recordFrom(from: number): void {
    const since = this.store.previousCoverage()?.endWallMs ?? 0
    if (since >= from) return
    this.privacyWrite(true, () => this.bus.commit(
      'pause',
      { since_wall_ms: since, until_wall_ms: from },
      () => void this.db.prepare("INSERT INTO pauses (since_wall_ms, until_wall_ms, ended_wall_ms, holder) VALUES (?, ?, ?, 'edition')").run(since, from, from),
      () => this.installPauses(),
    ))
  }

  resume(): void {
    const p = this.paused()
    if (p) this.endPause(p, 'resumed')
  }

  /** Ends the app's pause this holder set; another holder's pause of the app stays in force. */
  resumeApp(appId: string, holder: string | null = null): void {
    const p = this.activePauses().find((x) => x.app_id === appId.toLowerCase() && x.holder === holder)
    if (p) this.endPause(p, 'resumed')
  }

  /** The active pause of everything, if any. */
  paused(): PauseState | null {
    return this.activePauses().find((p) => p.app_id === null) ?? null
  }

  /** Apps paused on their own, with when each pause ends. */
  pausedApps(): PauseState[] {
    return this.activePauses().filter((p) => p.app_id !== null)
  }

  private activePauses(): PauseState[] {
    return this.rules.pauses.filter((p) => p.ended_wall_ms === null)
  }

  private installPauses(): void {
    this.rules.loadPauses()
    this.store.flush(true)
    this.installPrivacy()
    this.capture?.interrupt()
  }

  private writePauseEnd(p: PauseState, end: number): void {
    if (p.gap_id !== null) this.store.setGapEndNow(p.gap_id, this.point(end))
    this.db.prepare('UPDATE pauses SET ended_wall_ms = ? WHERE id = ?').run(end, p.id)
  }

  private endPause(p: PauseState, reason: 'resumed' | 'expired'): void {
    const end = p.until_wall_ms !== null && reason === 'expired' ? p.until_wall_ms : Math.max(p.since_wall_ms, this.now())
    this.privacyWrite(false, () => this.bus.commit(
      'pause',
      { ended: reason, at_wall_ms: end, ...(p.app_id === null ? {} : { app: true }) },
      () => {
        this.writePauseEnd(p, end)
        if (p.app_id === null && reason === 'resumed') {
          const reviewed = this.db.prepare("UPDATE meta SET value='confirmed' WHERE key='v1_privacy_review' AND value='1'").run()
          if (reviewed.changes) this.db.prepare('UPDATE meta SET value=? WHERE key=? AND CAST(value AS INTEGER) < ?').run(String(end), HISTORY_FROM_KEY, end)
        }
      },
      () => this.installPauses(),
    ))
    this.armPauseTimer()
  }

  private expiryRetryMs = 0

  // A pause whose end cannot be written yet stays in force; the end is retried with backoff, and nothing is thrown.
  private expireDuePauses(): void {
    for (const p of this.activePauses()) {
      if (p.until_wall_ms === null || this.now() < p.until_wall_ms) continue
      try {
        this.endPause(p, 'expired')
        this.expiryRetryMs = 0
      } catch (err) {
        this.onError(`pause_expiry_${(err as { code?: string }).code ?? 'failed'}`)
        this.expiryRetryMs = Math.min(Math.max(this.expiryRetryMs * 2, 100), 30_000)
        this.armPauseTimer(this.expiryRetryMs)
        return
      }
    }
    this.armPauseTimer()
  }

  private armPauseTimer(minWaitMs = 0): void {
    if (this.pauseTimer) clearTimeout(this.pauseTimer)
    this.pauseTimer = null
    const ends = this.activePauses().flatMap((p) => (p.until_wall_ms === null ? [] : [p.until_wall_ms]))
    if (ends.length === 0) return
    // Timers run on monotonic time and drift across sleep; re-arm until the wall clock reaches the end.
    const wait = Math.max(minWaitMs, Math.min(Math.max(0, Math.min(...ends) - this.now()), 3_600_000))
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null
      if (!this.stopped) this.expireDuePauses()
    }, wait)
    this.pauseTimer.unref?.()
  }

  // --- exclusions and settings -------------------------------------------

  /** These rules live separately so changing a personal exclusion never changes a firm rule. */
  setFirmApps(apps: AppRule[], cached = false): void {
    if (!validAppRules(apps)) throw new Error('bad_firm_rules')
    const previous = this.getSetting<AppRule[]>('firm_apps') ?? []
    // A saved sign-in can predate a later sync. Only fill missing intervals on an offline start.
    const next = cached ? [...previous] : [...apps]
    const key = (app: AppRule) => `${app.from}:${app.name}`
    const seen = new Set(next.map(key))
    for (const rule of cached ? apps : previous) {
      if (!seen.has(key(rule))) next.push(cached ? rule : { ...rule, to: rule.to ?? this.now() })
    }
    if (JSON.stringify(next) === JSON.stringify(previous)) return
    this.privacyWrite(true, () => this.bus.commit('exclusion', { managed: true }, () => {
      this.putSetting('firm_apps', next)
      this.forgetExcludedLogs([...this.store.exclusions(), ...next.filter((app) => app.to === undefined).flatMap(firmRules)])
    }, () => this.installExclusions()))
  }

  addExclusion(rule: ExclusionRule): void {
    this.privacyWrite(true, () => this.bus.commit('exclusion', { match: rule.match, added: true }, () => {
      const added = this.db.prepare('INSERT OR IGNORE INTO exclusions (match, value, label, is_default) VALUES (?, ?, ?, 0)').run(rule.match, rule.value, rule.label).changes > 0
      if (!added) return
      this.db.prepare('INSERT INTO exclusion_periods (match, value, from_wall_ms) VALUES (?, ?, ?)').run(rule.match, rule.value, this.now())
      this.forgetExcludedLogs(this.store.exclusions())
    }, () => this.installExclusions()))
  }

  removeExclusion(match: ExclusionRule['match'], value: string): void {
    this.privacyWrite(true, () => this.bus.commit('exclusion', { match, removed: true }, () => {
      if (this.db.prepare('DELETE FROM exclusions WHERE match = ? AND value = ?').run(match, value).changes === 0) return
      const now = this.now()
      // A rule in force since before its periods were kept is taken to have been in force all along.
      if (this.db.prepare('UPDATE exclusion_periods SET to_wall_ms = ? WHERE match = ? AND value = ? AND to_wall_ms IS NULL').run(now, match, value).changes === 0) {
        this.db.prepare('INSERT INTO exclusion_periods (match, value, from_wall_ms, to_wall_ms) VALUES (?, ?, ?, ?)').run(match, value, Number.MIN_SAFE_INTEGER, now)
      }
    }, () => this.installExclusions()))
  }

  private installExclusions(): void {
    this.rules.loadExclusions()
    this.installPrivacy()
    this.capture?.interrupt()
  }

  private installPrivacy(): void {
    const kept = this.keptTitleApps()
    if (kept.length > 0 && this.bootPoint === null) this.readBootPoint()
    const paused = this.pausedApps().map((p) => p.app_id!)
    this.capture?.setPrivacy(new Privacy([...this.store.exclusions(), ...this.rules.managed], undefined, kept, kept.length > 0 ? this.bootPoint : null, paused))
  }

  private async readOrdering(): Promise<OrderingPoint | null> {
    try {
      return await this.orderingPoint()
    } catch {
      this.onError('activation_clock_unavailable')
      return null
    }
  }

  // Retried with backoff until the kernel names the boot; kept titles come back at once, in this session.
  private readBootPoint(): void {
    if (this.bootRead !== null || this.stopped) return
    this.bootRead = (async () => {
      for (let wait = 1000; !this.stopped; wait = Math.min(wait * 2, 60_000)) {
        // keepTitles can learn a kernel-named boot while this waits between reads.
        if (this.bootPoint?.boot_identity === 'kernel') return
        const p = await this.readOrdering()
        if (this.stopped) return
        if (p !== null) this.learnBoot(p)
        if (p?.boot_identity === 'kernel') return
        await new Promise<void>((r) => setTimeout(r, wait).unref())
      }
    })().finally(() => {
      this.bootRead = null
    })
  }

  // A clock-derived boot gives way to a kernel-named one, never the other way round.
  private learnBoot(p: OrderingPoint): void {
    if (this.bootPoint !== null && (this.bootPoint.boot_identity === 'kernel' || p.boot_identity !== 'kernel')) return
    this.bootPoint = p
    if (this.keptTitleApps().length === 0) return
    this.installPrivacy()
    this.capture?.interrupt()
  }

  /** Time nothing may be kept from, whatever the app: pauses, deleted ranges and anything older than retention. */
  withheld(): Span[] {
    return this.agentRules.withheld()
  }

  keptTitleApps(): KeptTitleApp[] {
    return (this.getSetting<KeptTitleApp[]>('kept_title_apps') ?? []).map((a) => ({ ...a, id: canonicalKeptTitleId(a.id) }))
  }

  /** Waits for the helper's ordering point, however slowly it starts; refuses only if the helper cannot supply one. */
  async keepTitles(app: AppIdentity): Promise<string> {
    if (knownBrowser(app)) throw new KeepTitlesRefused('browser')
    if (new Privacy([]).classify(app).title === 'allowed') throw new KeepTitlesRefused('already_kept')
    if (app.registered_browser) throw new KeepTitlesRefused('opens_web_links')
    if (app.engine === 'browser') throw new KeepTitlesRefused('browser_engine')
    if (app.engine === 'unknown') throw new KeepTitlesRefused('engine_unknown')
    const entry = keptTitleIdentity(app)
    if (!entry) throw new KeepTitlesRefused('unsigned')
    if (this.keptTitleApps().some((a) => a.id === entry.id && a.activation)) return entry.id
    const activation = await this.readOrdering()
    if (!activation || activation.boot_identity !== 'kernel') throw new KeepTitlesRefused('ordering_unavailable')
    if (this.stopped) throw new Error('storage stopped')
    this.learnBoot(activation)
    if (this.keptTitleApps().some((a) => a.id === entry.id && a.activation)) return entry.id
    return this.privacyWrite(true, () => this.bus.commit('kept_titles', { id: entry.id, added: true }, () => {
      const apps = this.keptTitleApps()
      this.putSetting('kept_title_apps', [...apps.filter((a) => a.id !== entry.id), { ...entry, effective_from_wall_ms: this.now(), activation }])
      return entry.id
    }, () => {
      this.installPrivacy()
      this.capture?.interrupt()
    }))
  }

  stopKeepingTitles(id: string): void {
    if (!this.keptTitleApps().some((a) => a.id === id)) return
    this.privacyWrite(true, () => this.bus.commit('kept_titles', { id, removed: true }, () => {
      this.putSetting('kept_title_apps', this.keptTitleApps().filter((a) => a.id !== id))
    }, () => {
      this.installPrivacy()
      this.capture?.interrupt()
    }))
  }

  getSetting<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    return row ? (JSON.parse(row.value) as T) : null
  }

  setSetting(key: string, value: unknown, kind: ChangeKind = 'setting'): void {
    if (key === 'kept_title_apps') throw new Error('Use keepTitles or stopKeepingTitles to change kept-title apps.')
    this.bus.commit(kind, { key }, () => this.putSetting(key, value))
  }

  private putSetting(key: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO settings (key, value, updated_wall_ms) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_wall_ms = excluded.updated_wall_ms')
      .run(key, JSON.stringify(value), this.now())
  }

  /** Keeps a folder a project of its own, whatever Daylens would join it to. */
  splitProject(folder: string, apart: boolean): void {
    const rest = (this.getSetting<string[]>('project_splits') ?? []).filter((x) => x !== folder)
    this.setSetting('project_splits', apart ? [...rest, folder] : rest)
  }

  /** Counts one project, by its folders, as part of another from now on; null makes it its own again. */
  mergeProject(from: string[], into: string[] | null): void {
    // Each merge goes whole, with the folders that have left the record since. The last one asked for wins over one the other way.
    const rest = (this.getSetting<ProjectMerge[]>('project_merges') ?? []).filter((m) => ![...from, ...(into ?? [])].some((x) => m.from.includes(x)))
    this.setSetting('project_merges', into === null ? rest : [...rest, { from, into }])
  }

  setAiChoice(choice: { provider: 'off' | string; model?: string | null }): void {
    this.setSetting('ai_choice', choice, 'ai_choice')
  }

  /** null keeps everything. Applies to capture and import at once; older rows are pruned in the background. */
  setRetentionDays(days: number | null): void {
    this.bus.commit('retention', { key: 'retention_days' }, () => this.putSetting('retention_days', days), () => {
      this.rules.retentionDays = days
    })
    this.scheduleRetention(0)
  }

  // --- usage, plan, assistant reads ----------------------------------------

  recordUsage(u: UsageEntry): number {
    return this.bus.commit('usage', { kind: u.kind }, () =>
      Number(
        this.db
          .prepare('INSERT INTO usage_ledger (at_wall_ms, kind, provider, model, input_tokens, output_tokens, cost_micro_usd, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(this.now(), u.kind, u.provider, u.model, u.input_tokens, u.output_tokens, u.cost_micro_usd, u.ref ?? null).lastInsertRowid,
      ),
    )
  }

  recordSend(s: AiSendEntry): number {
    return this.bus.commit('ai_send', { kind: s.kind }, () =>
      Number(this.db.prepare('INSERT INTO ai_sends (at_wall_ms, kind, provider, ref) VALUES (?, ?, ?, ?)').run(this.now(), s.kind, s.provider, s.ref).lastInsertRowid),
    )
  }

  settleSend(id: number, outcome: SendOutcome): void {
    this.bus.commit('ai_send', { id, outcome }, () =>
      outcome === 'unsent' ? this.db.prepare('DELETE FROM ai_sends WHERE id = ?').run(id) : this.db.prepare('UPDATE ai_sends SET state = ? WHERE id = ?').run(outcome, id),
    )
  }

  usageTotals(fromWallMs: number, toWallMs: number): { answers: number; hours: number; cost_micro_usd: number } {
    const r = this.db
      .prepare(
        `SELECT coalesce(sum(kind = 'answer'), 0) AS answers, coalesce(sum(kind = 'hour'), 0) AS hours, coalesce(sum(cost_micro_usd), 0) AS cost_micro_usd
         FROM usage_ledger WHERE at_wall_ms >= ? AND at_wall_ms < ?`,
      )
      .get(fromWallMs, toWallMs) as { answers: number; hours: number; cost_micro_usd: number }
    return r
  }

  setPlan(p: PlanEntry): void {
    this.bus.commit('plan', { plan: p.plan, status: p.status }, () =>
      this.db
        .prepare(
          `INSERT INTO plan_cache (id, plan, status, confirmed_wall_ms, expires_wall_ms, payload) VALUES (1, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET plan = excluded.plan, status = excluded.status, confirmed_wall_ms = excluded.confirmed_wall_ms,
             expires_wall_ms = excluded.expires_wall_ms, payload = excluded.payload`,
        )
        .run(p.plan, p.status, p.confirmed_wall_ms, p.expires_wall_ms ?? null, JSON.stringify(p.payload ?? {})),
    )
  }

  plan(): PlanEntry | null {
    const r = this.db.prepare('SELECT plan, status, confirmed_wall_ms, expires_wall_ms, payload FROM plan_cache WHERE id = 1').get() as (Omit<PlanEntry, 'payload'> & { payload: string }) | undefined
    return r ? { ...r, payload: JSON.parse(r.payload) as Record<string, unknown> } : null
  }

  recordAssistantRead(r: AssistantRead): number {
    return this.db.transaction(() => {
      this.refuseFenced(r.hours ?? [], r.sources ?? [], r)
      const id = Number(
        this.db
          .prepare('INSERT INTO assistant_reads (assistant, at_wall_ms, tool, from_wall_ms, to_wall_ms, query) VALUES (?, ?, ?, ?, ?, ?)')
          .run(r.assistant, this.now(), r.tool, r.from_wall_ms, r.to_wall_ms, r.query ?? null).lastInsertRowid,
      )
      const item = this.db.prepare('INSERT INTO assistant_read_items (read_id, hour_id, app_id, site) VALUES (?, ?, ?, ?)')
      for (const h of r.hours ?? []) item.run(id, h, null, null)
      for (const s of r.sources ?? []) item.run(id, null, s.app_id?.toLowerCase() ?? null, s.site?.toLowerCase().replace(/^www\./, '') ?? null)
      return id
    }).immediate()
  }

  // --- search ----------------------------------------------------------------

  /** Words match anywhere in titles, addresses, file names and hour text; the last word also matches as a prefix. */
  search(text: string, opts: { limit?: number; fromWallMs?: number; toWallMs?: number } = {}): SearchHit[] {
    const words = text.normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu) ?? []
    if (words.length === 0) return []
    const q = words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ')
    const fence = searchFence(this.rules.tombstones.filter((t) => t.state === 'pending'))
    return this.db
      .prepare(
        `SELECT d.kind, d.hour_start_wall_ms, d.app_id, d.app_name, d.title, d.url, d.hour_id, d.first_wall_ms, d.last_wall_ms
         FROM search JOIN search_docs d ON d.id = search.rowid
         WHERE search MATCH ? AND d.hour_start_wall_ms >= ? AND d.hour_start_wall_ms < ? AND ${fence.sql}
         ORDER BY search.rank LIMIT ?`,
      )
      .all(q, opts.fromWallMs ?? Number.MIN_SAFE_INTEGER, opts.toWallMs ?? Number.MAX_SAFE_INTEGER, ...fence.params, opts.limit ?? 50) as SearchHit[]
  }

  // --- retention ---------------------------------------------------------------

  private cutoff(): number | null {
    const days = this.rules.retentionDays
    return days === null ? null : this.now() - days * DAY_MS
  }

  /** One retention batch on this connection (tests and tools); scheduled retention runs in the worker instead. */
  pruneBatch(batch = PRUNE_BATCH): number {
    const removed = pruneStep(this.db, this.cutoff(), this.now() - CHANGE_LOG_KEEP_MS, batch).removed
    this.store.forgetOpenRows()
    return removed
  }

  /**
   * Retention in the deletion worker: it reads the search index in first and keeps every transaction short, so the
   * capture thread neither runs nor waits on it for long. Announces what it removed.
   */
  async prune(): Promise<PruneResult> {
    const cutoff = this.cutoff()
    // As at a deletion's fence: rows the prune trims are re-read from the database before capture extends them.
    this.store.forgetOpenRows()
    const r = await this.deletions.prune(cutoff, this.now() - CHANGE_LOG_KEEP_MS)
    this.store.forgetOpenRows()
    // The marker was written with the pruned rows; retried until a checkpoint completes, even across restarts.
    if (!r.purged) this.retentionPurge = this.checkpointWhenFree()
    // Readers holding pruned hours, intervals or search results must drop them.
    if (r.data > 0 && cutoff !== null) this.bus.commit('retention', { pruned: true, cutoff_wall_ms: cutoff }, () => {})
    return r
  }

  private scheduleRetention(delayMs: number): void {
    if (this.retentionTimer) clearTimeout(this.retentionTimer)
    this.retentionTimer = setTimeout(() => {
      this.retentionTimer = null
      this.prune()
        .catch((err: { code?: string }) => this.onError(`prune_${err?.code ?? 'failed'}`))
        .finally(() => {
          if (this.retentionTimer === null) this.scheduleRetention(DAY_MS)
        })
    }, delayMs)
    this.retentionTimer.unref?.()
  }
}
