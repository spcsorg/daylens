// Org mode in the main process: the connection to the firm, the person's presence, and the upload of what's shared.
// The record itself is the upload queue: each pass drafts the firm's blocks from it, compares them with what the firm
// already has (kept on disk, segment by segment) and sends only what changed, so time recorded while offline, a
// deletion, an exclusion or a pick all reach the firm on the next pass that gets through.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { KeyStore } from '../../../retrieval/apiKey.ts'
import type { Block, DraftLine, OrgDayHour, OrgMe, OrgProblem, OrgSpans, OrgView, OrgWeek, PreviewBlock, Timesheet, TimesheetLine, WeekEdit } from '../../shared/org.ts'
import { addDate, applyEdit, dateIn, draftBlocks, draftWeek, learnedKey, midnightIn, noEdits, withEdits, type Draft, type Learned, type Pick, type WeekEdits } from './blocks.ts'
import { OrgClient, OrgError, type Fetch } from './client.ts'
import { connect } from './connect.ts'

export interface OrgDeps {
  dir: string
  secrets: KeyStore
  fetch: Fetch
  base: string
  open(url: string): Promise<void>
  spans(from: number, to: number): Promise<OrgSpans>
  // Capture is running and not paused: the person counts as active.
  recording(): Promise<boolean>
  device: { name: string; platform: 'windows' | 'macos' | 'linux'; appVersion: string }
  onChange(): void
  log(line: string): void
  now?: () => number
}

interface Saved {
  base: string
  deviceId: string
  org: { id: string; name: string; shortName: string }
  member: { id: string; name: string; email: string }
  me: OrgMe | null
  meAt: number
  joinedMs: number
  // The last revision sent; every upload uses a higher one.
  rev: number
  // What the firm has, by segment start: a hash of its blocks and each block's span, so a vanished one can be deleted.
  sent: Record<string, { h: string; b: [number, number][] }>
  picks: Pick[]
  learned: Learned
  weeks: Record<string, WeekEdits>
  lastSentMs: number | null
  failingSinceMs: number | null
  toConfirm: number
}

export type Result<T = undefined> = { ok: true; result?: T } | { ok: false; error: OrgProblem | 'conflict' | 'invalid' }

const HEARTBEAT_MS = 60_000
const SYNC_MS = 5 * 60_000
const ME_MS = 30 * 60_000
const MAX_BATCH = 500
const BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000, 900_000]

const iso = (ms: number) => new Date(ms).toISOString()

function localMidnight(ms: number, addDays = 0): number {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + addDays).getTime()
}

export class OrgService {
  private readonly d: OrgDeps
  private readonly file: string
  private saved: Saved | null = null
  private token: string | null = null
  private client: OrgClient
  private connecting: AbortController | null = null
  private problem: OrgProblem | null = null
  private timers: ReturnType<typeof setTimeout>[] = []
  private syncTimer: ReturnType<typeof setTimeout> | null = null
  private failures = 0
  private running: Promise<void> | null = null
  // The earliest time a pass has been asked to start from since the last one began.
  private pendingFrom: number | null = null

  constructor(d: OrgDeps) {
    this.d = d
    this.file = path.join(d.dir, 'org.json')
    this.client = new OrgClient(d.base, d.fetch, () => this.token)
  }

  private now(): number {
    return (this.d.now ?? Date.now)()
  }

  start(): void {
    try {
      this.token = this.d.secrets.load()
      this.saved = this.token && existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Saved) : null
    } catch (err) {
      this.d.log(`org state unreadable: ${err instanceof Error ? err.message : 'failed'}`)
      this.saved = null
    }
    if (!this.saved || !this.token) {
      this.saved = null
      this.token = null
      return
    }
    this.client = new OrgClient(this.saved.base, this.d.fetch, () => this.token)
    this.run()
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t)
    this.timers = []
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = null
  }

  private run(): void {
    this.stop()
    this.timers.push(setInterval(() => void this.heartbeat(), HEARTBEAT_MS))
    void this.heartbeat()
    void this.sync(this.saved!.joinedMs)
  }

  view(): OrgView {
    const s = this.saved
    return {
      state: this.connecting ? 'connecting' : s ? 'connected' : 'none',
      problem: this.problem,
      org: s ? { name: s.org.name, shortName: s.org.shortName || s.org.name } : null,
      member: s ? { name: s.member.name, email: s.member.email } : null,
      sharing: s?.me?.sharing ?? null,
      projects: s?.me?.projects ?? [],
      deadline: s?.me?.timesheetDeadline ?? null,
      joined_ms: s?.joinedMs ?? null,
      last_sent_ms: s?.lastSentMs ?? null,
      failing_since_ms: s?.failingSinceMs ?? null,
      to_confirm: s?.toConfirm ?? 0,
    }
  }

  private save(): void {
    if (!this.saved) return
    mkdirSync(this.d.dir, { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.saved), { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  private changed(): void {
    this.d.onChange()
  }

  // --- connecting -----------------------------------------------------------------------------------------------

  async connect(): Promise<Result> {
    if (this.connecting) return { ok: false, error: 'failed' }
    const abort = new AbortController()
    this.connecting = abort
    this.problem = null
    this.changed()
    const client = new OrgClient(this.d.base, this.d.fetch, () => null)
    try {
      const c = await connect({ client, open: this.d.open, ...this.d.device, signal: abort.signal })
      this.d.secrets.save(c.token)
      this.token = c.token
      this.client = new OrgClient(this.d.base, this.d.fetch, () => this.token)
      const joinedMs = localMidnight(this.now())
      this.saved = { base: this.d.base, deviceId: c.deviceId, org: c.org, member: c.member, me: null, meAt: 0, joinedMs, rev: 0, sent: {}, picks: [], learned: {}, weeks: {}, lastSentMs: null, failingSinceMs: null, toConfirm: 0 }
      this.save()
      this.connecting = null
      await this.refreshMe().catch(() => undefined)
      this.run()
      return { ok: true }
    } catch (err) {
      this.problem = err instanceof OrgError ? err.problem : 'failed'
      this.d.log(`org connect failed: ${this.problem}`)
      return { ok: false, error: this.problem }
    } finally {
      this.connecting = null
      this.changed()
    }
  }

  cancelConnect(): void {
    this.connecting?.abort()
  }

  /** Signs this computer out. The firm keeps what it was sent; nothing more is sent. */
  async signOut(): Promise<Result> {
    if (!this.saved) return { ok: true }
    const told = await this.client.signOut().then(
      () => true,
      (err: unknown) => err instanceof OrgError && err.problem === 'signed_out',
    )
    this.disconnect(null)
    return told ? { ok: true } : { ok: false, error: 'offline' }
  }

  private disconnect(problem: OrgProblem | null): void {
    this.stop()
    this.d.secrets.clear()
    rmSync(this.file, { force: true })
    this.token = null
    this.saved = null
    this.problem = problem
    this.changed()
  }

  /** A call refused because the firm signed this computer out or deactivated the person ends org mode here. */
  private refused(err: unknown): boolean {
    if (err instanceof OrgError && (err.problem === 'signed_out' || err.problem === 'deactivated' || err.problem === 'not_in_org')) {
      this.disconnect(err.problem)
      return true
    }
    return false
  }

  private async refreshMe(): Promise<void> {
    if (!this.saved) return
    const me = await this.client.me()
    if (!this.saved) return
    const before = this.saved.me
    this.saved.me = me
    this.saved.meAt = this.now()
    this.save()
    this.changed()
    // What the firm may see changed: everything already sent is drafted again under the new rule.
    if (before && before.sharing.titles !== me.sharing.titles) this.pendingFrom = this.saved.joinedMs
  }

  // --- presence -------------------------------------------------------------------------------------------------

  private async heartbeat(): Promise<void> {
    if (!this.saved || !(await this.d.recording().catch(() => false))) return
    try {
      await this.client.heartbeat({ appVersion: this.d.device.appVersion, platform: this.d.device.platform, at: iso(this.now()) })
    } catch (err) {
      this.refused(err)
    }
  }

  // --- upload ---------------------------------------------------------------------------------------------------

  /** The record changed in a way that can reach back in time (a deletion, an exclusion, retention): check it all. */
  recordChanged(): void {
    if (this.saved) void this.sync(this.saved.joinedMs)
  }

  async sendNow(): Promise<Result> {
    if (!this.saved) return { ok: false, error: 'signed_out' }
    this.failures = 0
    await this.sync(this.saved.joinedMs)
    void this.heartbeat()
    if (!this.saved) return { ok: false, error: this.problem ?? 'signed_out' }
    return this.saved.failingSinceMs === null ? { ok: true } : { ok: false, error: this.problem ?? 'offline' }
  }

  /** A pass from `from` (by default the last eight days) to now. Passes never overlap; one asked for during another runs right after it. */
  sync(from?: number): Promise<void> {
    const s = this.saved
    if (!s) return Promise.resolve()
    const start = Math.max(s.joinedMs, from ?? localMidnight(this.now(), -8))
    this.pendingFrom = Math.min(this.pendingFrom ?? start, start)
    this.running ??= this.drain().finally(() => {
      this.running = null
    })
    return this.running
  }

  private async drain(): Promise<void> {
    while (this.pendingFrom !== null && this.saved) {
      const from = this.pendingFrom
      this.pendingFrom = null
      await this.pass(from)
    }
  }

  private async pass(from: number): Promise<void> {
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = null
    let ok = true
    try {
      if (this.saved && this.now() - this.saved.meAt > ME_MS) await this.refreshMe()
      await this.upload(from)
      if (this.saved) {
        this.saved.failingSinceMs = null
        this.saved.lastSentMs = this.now()
        this.problem = null
        this.failures = 0
      }
    } catch (err) {
      ok = false
      if (this.refused(err)) return
      if (!this.saved) return
      this.problem = err instanceof OrgError ? err.problem : 'failed'
      this.saved.failingSinceMs ??= this.now()
      this.d.log(`org upload failed: ${this.problem}`)
      this.failures++
      if (err instanceof OrgError && err.retryAfter) this.schedule(err.retryAfter * 1000)
    } finally {
      if (this.saved) {
        this.save()
        this.changed()
        if (!this.syncTimer) this.schedule(ok ? SYNC_MS : BACKOFF_MS[Math.min(this.failures - 1, BACKOFF_MS.length - 1)]!)
      }
    }
  }

  private schedule(ms: number): void {
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null
      void this.sync()
    }, ms)
  }

  private async drafts(from: number, to: number): Promise<{ drafts: Map<number, Draft[]>; cutoff: number | null }> {
    const s = this.saved!
    const me = s.me!
    const input = await this.d.spans(from, to)
    const drafts = draftBlocks(input, { projects: me.projects, picks: s.picks, learned: s.learned, timeZone: me.org.policy.timeZone, titles: me.sharing.titles, from, to })
    return { drafts, cutoff: input.cutoff_ms }
  }

  private async upload(from: number): Promise<void> {
    const s = this.saved
    if (!s?.me) {
      await this.refreshMe()
      if (!this.saved?.me) return
    }
    const now = this.now()
    const weekStart = this.weekStartMs(now)
    const thisWeek: Draft[] = []
    // A week at a time from local midnight, so no segment is split between two reads.
    for (let a = localMidnight(from); a < now; a = localMidnight(a, 7)) {
      const b = Math.min(localMidnight(a, 7), now)
      const { drafts, cutoff } = await this.drafts(a, b)
      if (!this.saved) return
      for (const [, list] of drafts) for (const d of list) if (d.start >= weekStart) thisWeek.push(d)
      const keys = new Set([...drafts.keys(), ...Object.keys(this.saved.sent).map(Number).filter((k) => k >= a && k < b)])
      const changes: { seg: number; blocks: Draft[]; h: string }[] = []
      for (const seg of [...keys].sort((x, y) => x - y)) {
        // Past retention here the record is gone, but the firm keeps what it was sent.
        if (cutoff !== null && seg < cutoff) continue
        const list = drafts.get(seg) ?? []
        const h = createHash('sha256').update(JSON.stringify(list)).digest('base64url').slice(0, 22)
        if (this.saved.sent[seg]?.h !== h) changes.push({ seg, blocks: list, h })
      }
      await this.send(changes)
    }
    if (this.saved) this.saved.toConfirm = draftWeek(thisWeek, { timeZone: this.saved.me!.org.policy.timeZone, projects: this.saved.me!.projects }).stretches.length
  }

  // A segment's blocks always travel in one call, so the firm never holds half of an old and half of a new version.
  private async send(changes: { seg: number; blocks: Draft[]; h: string }[]): Promise<void> {
    let batch: typeof changes = []
    let size = 0
    const flush = async () => {
      if (batch.length === 0 || !this.saved) return
      const s = this.saved
      s.rev += 1
      this.save()
      const rev = s.rev
      const blocks: Block[] = []
      for (const c of batch) {
        c.blocks.forEach((d, i) => blocks.push(this.block(c.seg, i, d, rev)))
        for (let i = c.blocks.length; i < (s.sent[c.seg]?.b.length ?? 0); i++) {
          const [st, en] = s.sent[c.seg]!.b[i]!
          blocks.push({ id: this.id(c.seg, i), revision: rev, start: iso(st), end: iso(en), kind: 'work', label: null, summary: null, app: null, title: null, siteDomain: null, projectId: null, confidence: 0, evidence: [], deleted: true })
        }
      }
      await this.client.blocks(blocks)
      for (const c of batch) {
        if (c.blocks.length === 0) delete s.sent[c.seg]
        else s.sent[c.seg] = { h: c.h, b: c.blocks.map((d) => [d.start, d.end]) }
      }
      this.save()
      batch = []
      size = 0
    }
    for (const c of changes) {
      const n = Math.max(c.blocks.length, this.saved?.sent[c.seg]?.b.length ?? 0)
      if (size + n > MAX_BATCH) await flush()
      batch.push(c)
      size += n
    }
    await flush()
  }

  private id(seg: number, i: number): string {
    return `${this.saved!.deviceId}:${seg}:${i}`
  }

  private block(seg: number, i: number, d: Draft, rev: number): Block {
    return { id: this.id(seg, i), revision: rev, start: iso(d.start), end: iso(d.end), kind: 'work', label: d.label, summary: d.summary, app: d.app, title: d.title, siteDomain: d.site, projectId: d.project, confidence: d.confidence, evidence: d.evidence, deleted: false }
  }

  // --- the person's views ---------------------------------------------------------------------------------------

  private tz(): string {
    return this.saved?.me?.org.policy.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  }

  private weekStartMs(now: number): number {
    const tz = this.tz()
    const today = dateIn(tz, now)
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay()
    return midnightIn(tz, addDate(today, -((dow + 6) % 7)))
  }

  private async ensureMe(): Promise<OrgMe | null> {
    if (!this.saved) return null
    if (!this.saved.me) await this.refreshMe().catch((err) => void this.refused(err))
    return this.saved?.me ?? null
  }

  async week(start: string): Promise<Result<OrgWeek>> {
    const me = await this.ensureMe()
    if (!me || !this.saved) return { ok: false, error: this.problem ?? 'offline' }
    const tz = me.org.policy.timeZone
    const from = Math.max(midnightIn(tz, start), this.saved.joinedMs)
    const to = Math.min(midnightIn(tz, addDate(start, 7)), this.now())
    const list = to > from ? [...(await this.drafts(from, to)).drafts.values()].flat() : []
    const drafted = draftWeek(list, { timeZone: tz, projects: me.projects })
    let timesheet: Timesheet | null = null
    let timesheetError: OrgProblem | null = null
    try {
      timesheet = await this.client.timesheet(start)
    } catch (err) {
      if (this.refused(err)) return { ok: false, error: this.problem! }
      timesheetError = err instanceof OrgError ? err.problem : 'failed'
    }
    const locked = timesheet?.status === 'submitted' || timesheet?.status === 'approved'
    const lines = locked ? fromServer(timesheet!.lines) : withEdits(drafted.lines, this.saved.weeks[start] ?? noEdits())
    const all = Array.from({ length: 7 }, (_, i) => addDate(start, i))
    const working = new Set(me.org.policy.workingDays.map((d) => d % 7))
    const used = new Set([...lines.flatMap((l) => Object.keys(l.hours)), ...Object.keys(drafted.needs)])
    const days = all.filter((d) => working.has(new Date(`${d}T00:00:00Z`).getUTCDay()) || used.has(d))
    return { ok: true, result: { start, days, timesheet, timesheet_error: timesheetError, lines, needs: locked ? {} : drafted.needs, stretches: locked ? [] : drafted.stretches } }
  }

  async day(date: string): Promise<Result<OrgDayHour[]>> {
    const me = await this.ensureMe()
    if (!me || !this.saved) return { ok: true, result: [] }
    const [y, m, d] = date.split('-').map(Number) as [number, number, number]
    const from = Math.max(new Date(y, m - 1, d).getTime(), this.saved.joinedMs)
    const to = Math.min(new Date(y, m - 1, d + 1).getTime(), this.now())
    if (to <= from) return { ok: true, result: [] }
    const byHour = new Map<number, Map<string | null, number>>()
    for (const x of [...(await this.drafts(from, to)).drafts.values()].flat()) {
      const h = new Date(x.start)
      h.setMinutes(0, 0, 0)
      const m = byHour.get(h.getTime()) ?? new Map<string | null, number>()
      m.set(x.project, (m.get(x.project) ?? 0) + x.end - x.start)
      byHour.set(h.getTime(), m)
    }
    return { ok: true, result: [...byHour].map(([start_ms, m]) => ({ start_ms, project_id: [...m].sort((a, b) => b[1] - a[1])[0]![0] })) }
  }

  async preview(date: string): Promise<Result<PreviewBlock[]>> {
    const me = await this.ensureMe()
    if (!me || !this.saved) return { ok: true, result: [] }
    const tz = me.org.policy.timeZone
    const from = Math.max(midnightIn(tz, date), this.saved.joinedMs)
    const to = Math.min(midnightIn(tz, addDate(date, 1)), this.now())
    if (to <= from) return { ok: true, result: [] }
    const list = [...(await this.drafts(from, to)).drafts.values()].flat().sort((a, b) => a.start - b.start)
    return { ok: true, result: list.map((x) => ({ start_ms: x.start, end_ms: x.end, label: x.label, app: x.app, title: x.title, project_id: x.project })) }
  }

  /** The person's pick for a stretch: it wins from now on, and its window titles go to that project next time. */
  async pick(from: number, to: number, project: string): Promise<Result> {
    if (!this.saved) return { ok: false, error: 'signed_out' }
    const input = await this.d.spans(from, to)
    if (!this.saved) return { ok: false, error: 'signed_out' }
    this.saved.picks.push({ from, to, project })
    for (const x of input.spans) if (x.title) this.saved.learned[learnedKey(x.app_id, x.title)] = project
    this.save()
    void this.sync(from)
    return { ok: true }
  }

  editWeek(start: string, edit: WeekEdit): Result {
    if (!this.saved) return { ok: false, error: 'signed_out' }
    this.saved.weeks[start] = applyEdit(this.saved.weeks[start] ?? noEdits(), edit)
    this.save()
    return { ok: true }
  }

  async submit(start: string, version: number): Promise<Result> {
    const week = await this.week(start)
    if (!week.ok) return week
    const lines: TimesheetLine[] = week.result!.lines.flatMap((l) => Object.entries(l.hours).filter(([, h]) => h > 0).map(([date, hours]) => ({ date, projectId: l.projectId, hours, description: l.description })))
    if (lines.some((l) => l.hours > 24)) return { ok: false, error: 'invalid' }
    return this.write(() => this.client.saveTimesheet(start, { version, lines, submit: true }))
  }

  takeBack(start: string, version: number): Promise<Result> {
    return this.write(() => this.client.takeBack(start, version))
  }

  private async write(call: () => Promise<unknown>): Promise<Result> {
    if (!this.saved) return { ok: false, error: 'signed_out' }
    try {
      await call()
      return { ok: true }
    } catch (err) {
      if (this.refused(err)) return { ok: false, error: this.problem! }
      if (err instanceof OrgError && err.status === 409) {
        await this.refreshMe().catch(() => undefined)
        return { ok: false, error: 'conflict' }
      }
      if (err instanceof OrgError && err.status === 422) return { ok: false, error: 'invalid' }
      return { ok: false, error: err instanceof OrgError ? err.problem : 'failed' }
    }
  }
}

function fromServer(lines: readonly TimesheetLine[]): DraftLine[] {
  const out = new Map<string, DraftLine>()
  for (const l of lines) {
    const line = out.get(l.projectId) ?? { projectId: l.projectId, description: l.description, hours: {} }
    line.hours[l.date] = (line.hours[l.date] ?? 0) + l.hours
    out.set(l.projectId, line)
  }
  return [...out.values()]
}

