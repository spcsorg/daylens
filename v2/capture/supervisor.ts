// Runs the native helper, watches its heartbeat, restarts it, and records every gap with its reason.
// Logs carry codes and counts only, never observation content.

import { spawn, type ChildProcess } from 'node:child_process'
import type { GapPoint, GapReason, GapScope, Normalizer } from './normalize.ts'
import { MAX_LINE_BYTES, parseLine, type ChannelState, type Line, type LineOf, type PermissionState, type RejectReason } from './protocol.ts'
import type { PreviousCoverage, Store } from './store.ts'

export interface SupervisorOptions {
  helperPath: string
  helperArgs?: string[]
  env?: NodeJS.ProcessEnv
  heartbeatMs?: number
  hangAfterMs?: number
  tickMs?: number
  backoffInitialMs?: number
  backoffMaxMs?: number
  stableMs?: number
  crashLoopCount?: number
  unavailableRetryMs?: number
  shutdownGraceMs?: number
  now?: () => number
  hrtimeMs?: () => number
  log?: (msg: string) => void
}

type Required<T> = { [K in keyof T]-?: T[K] }

const DEFAULTS = {
  helperArgs: [] as string[],
  env: process.env,
  heartbeatMs: 15_000,
  hangAfterMs: 45_000,
  tickMs: 5_000,
  backoffInitialMs: 500,
  backoffMaxMs: 30_000,
  stableMs: 60_000,
  crashLoopCount: 5,
  unavailableRetryMs: 300_000,
  shutdownGraceMs: 1_500,
  now: Date.now,
  hrtimeMs: () => Number(process.hrtime.bigint() / 1_000_000n),
  log: (msg: string) => process.stderr.write(`[capture] ${msg}\n`),
}

const SAFE_STDERR = /^[a-z_]+=[A-Za-z0-9_.:-]{0,64}( [a-z_]+=[A-Za-z0-9_.:-]{0,64})*$/

export interface SupervisorStats {
  lines: number
  rejected: Record<RejectReason, number>
  restarts: number
  hangs: number
  crashes: number
  linesLost: number
  lateTicks: number
  heartbeats: number
  heartbeatMaxGapMs: number
}

// Dropped writes may include rows the normalizer is still extending, from the first overflow or any later one.
// Before the recovery snapshot, open rows are forgotten so the snapshot inserts fresh ones instead of extending lost ids.
export function wireStorageRecovery(store: Store, normalizer: Normalizer, at: () => GapPoint, requestSnapshot: () => void): void {
  store.onOverflow = () => normalizer.interrupt(at())
  store.onRecovered = () => {
    normalizer.interrupt(at())
    requestSnapshot()
  }
}

export interface Downtime {
  startWallMs: number
  startMonoUs: number | null
  startBoot: string | null
  detail: Record<string, string | boolean>
}

// How long the service was down. Exact only when both readings share a boot the OS named; otherwise the
// largest bound that can be proven, marked uncertain. Never zero.
export function measureDowntime(
  prev: PreviousCoverage,
  hello: { wallMs: number; monoUs: number; boot: string; bootIdentity: 'kernel' | 'clock' },
): Downtime {
  const wallDelta = hello.wallMs - prev.endWallMs
  const newUptimeMs = Math.round(hello.monoUs / 1000)
  const bounded = (boundMs: number, measured: string, extra: Record<string, string | boolean> = {}): Downtime => ({
    startWallMs: hello.wallMs - Math.max(1, Math.round(boundMs)),
    startMonoUs: null,
    startBoot: null,
    detail: { measured, uncertain: true, ...extra },
  })
  if (prev.monoUs === null || prev.boot === null) {
    // The last service never got a helper reading (it died before the first hello): no evidence of a reboot,
    // so the restart interval by wall time is all that is known.
    return bounded(wallDelta, 'wall_restart_interval')
  }
  // Exact only when the OS named both boots: a clock-derived name can match across a reboot plus a clock correction.
  const bothKernel = prev.bootIdentity === 'kernel' && hello.bootIdentity === 'kernel'
  if (bothKernel && prev.boot === hello.boot && hello.monoUs >= prev.monoUs) {
    return {
      startWallMs: hello.wallMs - Math.round((hello.monoUs - prev.monoUs) / 1000),
      startMonoUs: prev.monoUs,
      startBoot: prev.boot,
      detail: { measured: 'monotonic' },
    }
  }
  if (!bothKernel) {
    // A clock-derived boot name cannot say whether a reboot happened. Bounds: the wall time that passed, and, if the
    // uptime went down, the new boot's uptime. A larger uptime proves nothing.
    const uptimeFell = newUptimeMs < prev.monoUs / 1000
    return bounded(Math.max(wallDelta, uptimeFell ? newUptimeMs : 0), 'uncertain_boot')
  }
  if (prev.monoUs !== null && prev.boot === hello.boot) {
    // Same boot name but the monotonic clock went backwards: something is off, so only the wall interval is known.
    return bounded(wallDelta, 'uncertain_monotonic')
  }
  // The OS says this is a new boot: at least its uptime, or the wall interval if that is larger.
  if (wallDelta >= newUptimeMs) return { startWallMs: prev.endWallMs, startMonoUs: null, startBoot: null, detail: { measured: 'wall' } }
  return bounded(newUptimeMs, 'lower_bound_new_boot', { wall_clock_moved_back: wallDelta <= 0 })
}

export interface HelperStatus {
  running: boolean
  accessibility: PermissionState | null
  titles: ChannelState | null
  // Whether the helper can see the window in front; false in a Wayland session. Known from the first heartbeat.
  windows: boolean | null
}

export class Supervisor {
  // The app shows permission and recording state from this; called on each hello, heartbeat and helper exit.
  onStatus: (status: HelperStatus) => void = () => {}
  private readonly o: Required<SupervisorOptions>
  private readonly store: Store
  private readonly normalizer: Normalizer
  private child: ChildProcess | null = null
  private run: string | null = null
  private lastSeq = -1
  private lastLine: GapPoint | null = null
  private lastHeartbeat: { point: GapPoint; mono_us: number; awake_us: number | null; boot: string } | null = null
  private linesSinceHello = 0
  private stderrBuf = ''
  private lastAliveTouch = 0
  private heartbeatHr = 0
  private bootIdentity: 'kernel' | 'clock' | null = null
  private downGap: { id: number; prev: PreviousCoverage } | null = null
  private allGap: { id: number; reason: GapReason } | null = null
  // Closed at hello but not yet confirmed by a heartbeat; a crash before then continues the same gap.
  private recovering: { id: number; reason: GapReason } | null = null
  private titlesGap: number | null = null
  // Open from the first dropped focus request until the next focus line, which the helper sends after the drop.
  private focusLossGap: { id: number; count: number } | null = null
  private registrationGaps = new Map<'focus' | 'session' | 'power', number>()
  // A display or lock state the helper has not been able to read for longer than its reconcile interval, by scope.
  private unknownGaps = new Map<'session' | 'power', number>()
  private reconcileMs = 0
  private rejectGap: { id: number; count: number; startWall: number } | null = null
  private awakeSilenceMs = 0
  private lastTick: { wall: number; hr: number } | null = null
  private ticker: ReturnType<typeof setInterval> | null = null
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private backoffMs: number
  private fastFailures = 0
  private spawnedAtHr = 0
  private killedForHang = false
  private stopping = false
  private stdoutBuf = ''
  private discardingLongLine = false
  readonly stats: SupervisorStats = {
    lines: 0,
    rejected: { too_long: 0, not_json: 0, unsupported_version: 0, malformed: 0 },
    restarts: 0,
    hangs: 0,
    crashes: 0,
    linesLost: 0,
    lateTicks: 0,
    heartbeats: 0,
    heartbeatMaxGapMs: 0,
  }

  constructor(store: Store, normalizer: Normalizer, opts: SupervisorOptions) {
    this.o = { ...DEFAULTS, ...opts } as Required<SupervisorOptions>
    this.store = store
    this.normalizer = normalizer
    this.backoffMs = this.o.backoffInitialMs
    wireStorageRecovery(store, normalizer, () => this.lastLine ?? this.servicePoint(), () => this.send({ op: 'snapshot' }))
  }

  start(): void {
    const now = this.o.now()
    const prev = this.store.previousCoverage()
    if (prev) this.store.closeDanglingGaps({ wall_ms: prev.endWallMs, mono_us: null, boot: null })
    this.openAllGap(
      prev ? 'service_down' : 'service_starting',
      prev ? { wall_ms: prev.endWallMs, mono_us: prev.monoUs, boot: prev.boot } : this.servicePoint(),
      prev ? { clean_stop: prev.clean } : null,
    )
    // Refined at the first hello: on the same boot, monotonic time measures the downtime even if the wall clock moved.
    if (prev && this.allGap) this.downGap = { id: this.allGap.id, prev }
    this.store.markServiceStarted(now)
    this.store.flush()
    this.lastTick = { wall: now, hr: this.o.hrtimeMs() }
    this.ticker = setInterval(() => this.tick(), this.o.tickMs)
    this.spawnHelper()
  }

  async stop(): Promise<void> {
    this.stopping = true
    if (this.ticker) clearInterval(this.ticker)
    if (this.restartTimer) clearTimeout(this.restartTimer)
    const child = this.child
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      this.send({ op: 'shutdown' })
      const timer = setTimeout(() => child.kill('SIGKILL'), this.o.shutdownGraceMs)
      await exited
      clearTimeout(timer)
    }
    const end = this.servicePoint()
    this.store.writeCheckpoint({ ...this.checkpointNow(end.wall_ms), clean: true })
    this.normalizer.interrupt(end)
    if (this.titlesGap !== null) this.store.closeGap(this.titlesGap, end)
    this.closeRegistrationGaps(end)
    this.closeFocusLossGap(end)
    if (this.allGap) this.store.closeGap(this.allGap.id, end)
    if (this.run) this.store.endRun(this.run, end.wall_ms, 'service_stopped')
    this.store.markServiceStopped(end.wall_ms)
    this.store.flush()
    const r = this.stats.rejected
    this.o.log(
      `stats lines=${this.stats.lines} heartbeats=${this.stats.heartbeats} heartbeat_max_gap_ms=${this.stats.heartbeatMaxGapMs} late_ticks=${this.stats.lateTicks} ` +
        `hangs=${this.stats.hangs} crashes=${this.stats.crashes} restarts=${this.stats.restarts} lines_lost=${this.stats.linesLost} ` +
        `rejected=${r.too_long + r.not_json + r.unsupported_version + r.malformed}`,
    )
  }

  helperPid(): number | null {
    return this.child?.pid ?? null
  }

  // --- process lifecycle --------------------------------------------------

  private spawnHelper(): void {
    if (this.stopping) return
    this.run = null
    this.lastSeq = -1
    this.lastHeartbeat = null
    this.awakeSilenceMs = 0
    this.killedForHang = false
    this.stdoutBuf = ''
    this.discardingLongLine = false
    this.spawnedAtHr = this.o.hrtimeMs()
    let child: ChildProcess
    try {
      child = spawn(this.o.helperPath, this.o.helperArgs, { stdio: ['pipe', 'pipe', 'pipe'], env: this.o.env, windowsHide: true })
    } catch (err) {
      this.onSpawnError(err)
      return
    }
    this.child = child
    this.stderrBuf = ''
    // A failed kill also raises 'error'; only a child that never got a pid failed to spawn.
    child.on('error', (err) => {
      if (child.pid === undefined && this.child === child) this.onSpawnError(err)
    })
    child.stdin?.on('error', () => {})
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (this.child === child) this.onStdout(chunk)
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      if (this.child === child) this.onStderr(chunk)
    })
    // 'close' fires after stdout has drained, so no line from this child can arrive after its gap opens.
    child.on('close', (code, signal) => this.onExit(child, code, signal))
  }

  private onStderr(chunk: string): void {
    let buf = this.stderrBuf + chunk
    let nl = buf.indexOf('\n')
    while (nl !== -1) {
      const t = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (t) this.o.log(SAFE_STDERR.test(t) ? `helper ${t}` : 'helper stderr line redacted')
      nl = buf.indexOf('\n')
    }
    this.stderrBuf = buf.length > 1024 ? '' : buf
  }

  private onSpawnError(err: unknown): void {
    const code = (err as { code?: unknown })?.code
    this.o.log(`helper spawn failed code=${typeof code === 'string' ? code : 'unknown'}`)
    this.child = null
    this.ensureAllGap('helper_unavailable', this.lastLine ?? this.servicePoint(), { spawn_error: typeof code === 'string' ? code : 'unknown' })
    this.scheduleRestart(this.o.unavailableRetryMs)
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.child !== child) return
    this.child = null
    this.onStatus({ running: false, accessibility: null, titles: null, windows: null })
    // A half-written last line is lost with the process; it is not a protocol error.
    this.stdoutBuf = ''
    if (this.stopping) return
    const upMs = this.o.hrtimeMs() - this.spawnedAtHr
    const at = this.lastLine ?? this.servicePoint()
    if (this.run) this.store.endRun(this.run, at.wall_ms, this.killedForHang ? 'hung' : 'crashed')
    if (this.killedForHang) {
      this.o.log('helper killed after hang')
    } else {
      this.stats.crashes++
      this.o.log(`helper exited code=${code ?? 'none'} signal=${signal ?? 'none'}`)
      this.normalizer.interrupt(at)
      this.ensureAllGap('helper_crashed', at, { exit_code: code, signal })
    }
    this.fastFailures = upMs < this.o.stableMs ? this.fastFailures + 1 : 0
    if (upMs >= this.o.stableMs) this.backoffMs = this.o.backoffInitialMs
    if (this.fastFailures >= this.o.crashLoopCount) {
      if (this.allGap) {
        this.store.updateGap(this.allGap.id, { reason: 'helper_unavailable', detail: { fast_failures: this.fastFailures } })
        this.allGap.reason = 'helper_unavailable'
      }
      this.scheduleRestart(this.o.unavailableRetryMs)
      return
    }
    this.scheduleRestart(this.backoffMs)
    this.backoffMs = Math.min(this.backoffMs * 2, this.o.backoffMaxMs)
  }

  private scheduleRestart(delayMs: number): void {
    if (this.stopping || this.restartTimer) return
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      this.stats.restarts++
      this.spawnHelper()
    }, delayMs)
  }

  // --- watchdog -----------------------------------------------------------

  // Silence counts only time this service itself was awake and on schedule, so a
  // sleeping machine or a suspended service is never mistaken for a hung helper.
  private tick(): void {
    const wall = this.o.now()
    const hr = this.o.hrtimeMs()
    const last = this.lastTick ?? { wall, hr }
    this.lastTick = { wall, hr }
    const dWall = wall - last.wall
    const dHr = hr - last.hr
    const late = dWall > this.o.tickMs * 2 || dHr > this.o.tickMs * 2 || dWall < 0
    if (wall - this.lastAliveTouch >= 60_000) {
      this.lastAliveTouch = wall
      this.store.writeCheckpoint({ ...this.checkpointNow(wall), clean: false })
    }
    if (late) {
      this.stats.lateTicks++
      return
    }
    if (!this.child) return
    this.awakeSilenceMs += dHr
    if (this.awakeSilenceMs >= this.o.hangAfterMs) this.onHang()
  }

  private onHang(): void {
    const child = this.child
    if (!child) return
    this.stats.hangs++
    this.o.log(`helper hung silence_ms=${Math.round(this.awakeSilenceMs)}`)
    const at = this.lastHeartbeat?.point ?? this.lastLine ?? this.servicePoint()
    this.normalizer.interrupt(at)
    this.ensureAllGap('helper_hung', at, { awake_silence_ms: Math.round(this.awakeSilenceMs) })
    this.killedForHang = true
    this.awakeSilenceMs = 0
    child.kill('SIGKILL')
  }

  // --- line handling ------------------------------------------------------

  private onStdout(chunk: string): void {
    let buf = this.stdoutBuf + chunk
    let nl = buf.indexOf('\n')
    while (nl !== -1) {
      const raw = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (this.discardingLongLine) this.discardingLongLine = false
      else if (raw.trim()) this.onRawLine(raw)
      nl = buf.indexOf('\n')
    }
    if (buf.length > MAX_LINE_BYTES) {
      if (!this.discardingLongLine) this.reject('too_long')
      this.discardingLongLine = true
      buf = ''
    }
    this.stdoutBuf = buf
  }

  private onRawLine(raw: string): void {
    const r = parseLine(raw)
    if (!r.ok) {
      this.reject(r.reason)
      return
    }
    this.onLine(r.line)
  }

  private reject(reason: RejectReason): void {
    this.stats.rejected[reason]++
    this.o.log(`line rejected reason=${reason}`)
    const now = this.o.now()
    if (this.rejectGap && now - this.rejectGap.startWall < 60_000) {
      this.rejectGap.count++
      this.store.updateGap(this.rejectGap.id, { detail: { count: this.rejectGap.count } })
      this.store.setGapEnd(this.rejectGap.id, { wall_ms: now, mono_us: null, boot: null })
      return
    }
    const id = this.store.openGap({ reason: 'protocol_rejected', scope: 'all', run: this.run, start: { wall_ms: now, mono_us: null, boot: null }, detail: { count: 1 } })
    this.store.closeGap(id, { wall_ms: now, mono_us: null, boot: null })
    this.rejectGap = { id, count: 1, startWall: now }
  }

  private onLine(line: Line): void {
    this.stats.lines++
    const point: GapPoint = { wall_ms: line.t.wall_ms, mono_us: line.t.mono_us, boot: line.boot }

    if (this.run === null) {
      if (line.kind !== 'hello' || line.seq !== 0) {
        this.reject('malformed')
        return
      }
      this.onHello(line)
    } else if (line.run !== this.run) {
      this.reject('malformed')
      return
    } else if (line.seq !== this.lastSeq + 1) {
      const missing = line.seq - this.lastSeq - 1
      if (missing <= 0) {
        this.reject('malformed')
        return
      }
      this.stats.linesLost += missing
      this.o.log(`lines lost count=${missing}`)
      const from = this.lastLine ?? point
      this.normalizer.interrupt(from)
      const id = this.store.openGap({ reason: 'lines_lost', scope: 'all', run: this.run, start: from, detail: { missing } })
      this.store.closeGap(id, point)
      this.send({ op: 'snapshot' })
    }
    this.lastSeq = line.seq
    this.lastLine = point
    this.linesSinceHello++

    switch (line.kind) {
      case 'hello':
        this.normalizer.handle(line)
        return
      case 'heartbeat':
        return this.onHeartbeat(line, point)
      case 'power':
        if (this.normalizer.handle(line) || line.obs.state === 'resume') this.send({ op: 'snapshot' })
        this.checkUnknownState(point)
        return
      case 'session':
        if (this.normalizer.handle(line) || (line.obs.state === 'unlocked' && !line.obs.snapshot)) this.send({ op: 'snapshot' })
        this.checkUnknownState(point)
        return
      case 'input':
        if (this.normalizer.handle(line)) this.send({ op: 'snapshot' })
        return
      case 'loss': {
        const o = line.obs
        this.o.log(`helper dropped focus work count=${o.count}`)
        // Which app was in front is unknown from the first drop until a focus line arrives, not only at the dropped instants.
        if (this.focusLossGap) {
          this.focusLossGap.count += o.count
          this.store.updateGap(this.focusLossGap.id, { detail: { count: this.focusLossGap.count } })
        } else {
          const id = this.store.openGap({ reason: 'events_dropped', scope: 'focus', run: this.run, start: { wall_ms: o.from_wall_ms, mono_us: null, boot: line.boot }, detail: { count: o.count } })
          this.focusLossGap = { id, count: o.count }
        }
        this.normalizer.interrupt({ wall_ms: o.from_wall_ms, mono_us: null, boot: line.boot })
        this.send({ op: 'snapshot' })
        return
      }
      case 'bye':
        this.o.log(`helper bye reason=${/^[a-z_]{1,32}$/.test(line.obs.reason) ? line.obs.reason : 'other'}`)
        return
      case 'focus':
        if (this.focusLossGap) {
          this.store.closeGap(this.focusLossGap.id, point)
          this.focusLossGap = null
        }
        this.normalizer.handle(line)
        return
      default:
        this.normalizer.handle(line)
    }
  }

  private closeFocusLossGap(at: GapPoint): void {
    if (!this.focusLossGap) return
    this.store.closeGap(this.focusLossGap.id, at)
    this.focusLossGap = null
  }

  private onHello(line: LineOf<'hello'>): void {
    this.run = line.run
    this.o.log(`helper hello pid=${line.obs.pid} accessibility=${line.obs.permissions.accessibility}`)
    this.store.startRun(line)
    this.onStatus({ running: true, accessibility: line.obs.permissions.accessibility, titles: null, windows: null })
    this.awakeSilenceMs = 0
    this.linesSinceHello = 0
    const point: GapPoint = { wall_ms: line.t.wall_ms, mono_us: line.t.mono_us, boot: line.boot }
    const down = this.downGap
    this.downGap = null
    this.bootIdentity = line.obs.boot_identity
    this.reconcileMs = line.obs.config.reconcile_s * 1000
    if (line.obs.boot_identity === 'clock') this.o.log('boot identity degraded source=clock')
    if (down) this.refineDowntime(down, line)
    if (this.allGap) {
      this.store.closeGap(this.allGap.id, point)
      this.recovering = this.allGap
      this.allGap = null
    }
    if (this.titlesGap !== null) {
      this.store.closeGap(this.titlesGap, point)
      this.titlesGap = null
    }
    this.lastHeartbeat = { point, mono_us: line.t.mono_us, awake_us: line.obs.awake_us, boot: line.boot }
    this.heartbeatHr = this.o.hrtimeMs()
  }

  private onHeartbeat(line: LineOf<'heartbeat'>, point: GapPoint): void {
    this.awakeSilenceMs = 0
    this.recovering = null
    const prev = this.lastHeartbeat
    let resync = false
    // Awake time stops while the machine sleeps (dark wakes included), so a long awake gap between
    // heartbeats means the helper itself stalled, whether or not a sleep notice arrived.
    if (prev && prev.awake_us !== null && prev.boot === line.boot) {
      const awakeGapMs = Math.round((line.obs.awake_us - prev.awake_us) / 1000)
      this.stats.heartbeatMaxGapMs = Math.max(this.stats.heartbeatMaxGapMs, awakeGapMs)
      // Monotonic time runs on while the machine sleeps; awake time does not. More than a heartbeat apart, the machine
      // slept in between, whether or not a sleep notice arrived.
      const asleepMs = Math.round((line.t.mono_us - prev.mono_us) / 1000) - awakeGapMs
      const stalled = awakeGapMs > this.o.heartbeatMs * 2.5
      // A sleep the helper reported has its own wake and return; only time asleep beyond the sleeps it reported is a
      // wake nobody has come back from.
      const unreportedMs = asleepMs - this.normalizer.reportedAsleepUs(line.boot, prev.mono_us, line.t.mono_us) / 1000
      const slept = unreportedMs > this.o.heartbeatMs
      if (stalled) {
        this.o.log(`helper stalled between heartbeats awake_ms=${awakeGapMs}`)
        const id = this.store.openGap({ reason: 'helper_stalled', scope: 'all', run: this.run, start: prev.point, detail: { awake_silence_ms: awakeGapMs } })
        this.store.closeGap(id, point)
      } else if (slept) this.o.log(`machine slept between heartbeats asleep_ms=${asleepMs} unreported_ms=${Math.round(unreportedMs)}`)
      resync = stalled || slept
      if (resync) {
        // No row is carried across the gap by the heartbeat that ends it.
        this.normalizer.interrupt(prev.point)
        // A sleep, stalled around or not, is a wake the person has not yet come back from.
        if (slept) this.normalizer.wokeUnreported(line)
      }
    }
    // A helper reports input only when idle starts or ends, or after a wake it was told of; a wake inferred here, or one
    // whose return it took too early, would wait for input forever. A snapshot's input line carries when the last input
    // was, which the normalizer compares with the wake.
    if (this.normalizer.waitingForPerson() || resync) this.send({ op: 'snapshot' })
    this.stats.heartbeats++
    this.lastHeartbeat = { point, mono_us: line.t.mono_us, awake_us: line.obs.awake_us, boot: line.boot }
    this.store.recordHeartbeat(line)
    this.heartbeatHr = this.o.hrtimeMs()
    this.store.writeCheckpoint({ wall_ms: line.t.wall_ms, mono_us: line.t.mono_us, boot: line.boot, boot_identity: this.bootIdentity, clean: false })
    this.onRegistrations(line, point)
    this.normalizer.onRegistrations(line.obs.registrations.session, line)
    this.checkUnknownState(point)
    this.normalizer.onTitleChannel(line.obs.titles, line.t.wall_ms)
    this.onStatus({ running: true, accessibility: line.obs.permissions.accessibility, titles: line.obs.titles, windows: line.obs.registrations.focus })
    // The main loop is alive but the title worker is stuck in one call: only a restart frees it.
    if (line.obs.stall_ms >= this.o.hangAfterMs && this.child) {
      this.stats.hangs++
      this.o.log(`title worker stuck stall_ms=${line.obs.stall_ms}; restarting helper`)
      this.normalizer.interrupt(point)
      this.ensureAllGap('helper_hung', point, { channel: 'titles', stall_ms: line.obs.stall_ms }, false)
      this.killedForHang = true
      this.child.kill('SIGKILL')
      return
    }
    if (this.normalizer.sighted(line.t.wall_ms)) this.send({ op: 'snapshot' })
    const titlesDown = line.obs.titles !== 'ok'
    if (titlesDown && this.titlesGap === null) {
      this.titlesGap = this.store.openGap({ reason: 'titles_unavailable', scope: 'titles', run: this.run, start: point, detail: { state: line.obs.titles } })
    } else if (!titlesDown && this.titlesGap !== null) {
      this.store.closeGap(this.titlesGap, point)
      this.titlesGap = null
      // The helper skips repeats of the last title it sent; after a stall that title may be stale, so ask for a forced re-read.
      this.send({ op: 'snapshot' })
    }
  }

  // How long the service was down, from the stored checkpoint.
  private refineDowntime(down: { id: number; prev: PreviousCoverage }, line: LineOf<'hello'>): void {
    const m = measureDowntime(down.prev, { wallMs: line.t.wall_ms, monoUs: line.t.mono_us, boot: line.boot, bootIdentity: line.obs.boot_identity })
    this.store.setGapStart(down.id, { wall_ms: m.startWallMs, mono_us: m.startMonoUs, boot: m.startBoot })
    this.store.updateGap(down.id, { detail: { clean_stop: down.prev.clean, ...m.detail } })
  }

  // The helper's monotonic clock, carried forward by this process's own elapsed time since the last heartbeat.
  private checkpointNow(wallMs: number): Omit<import('./store.ts').Checkpoint, 'clean'> {
    const hb = this.lastHeartbeat
    if (!hb) return { wall_ms: wallMs, mono_us: null, boot: null, boot_identity: null }
    return { wall_ms: wallMs, mono_us: hb.mono_us + Math.round((this.o.hrtimeMs() - this.heartbeatHr) * 1000), boot: hb.boot, boot_identity: this.bootIdentity }
  }

  // An event source the helper could not subscribe to is a gap in that source until it is in place.
  private onRegistrations(line: LineOf<'heartbeat'>, point: GapPoint): void {
    for (const source of ['focus', 'session', 'power'] as const) {
      const ok = line.obs.registrations[source]
      const open = this.registrationGaps.get(source)
      if (!ok && open === undefined) {
        this.o.log(`helper ${source} events unavailable`)
        this.registrationGaps.set(source, this.store.openGap({ reason: 'events_unavailable', scope: source as GapScope, run: this.run, start: point, detail: null }))
      } else if (ok && open !== undefined) {
        this.store.closeGap(open, point)
        this.registrationGaps.delete(source)
      }
    }
  }

  /**
   * Nothing is recorded while the helper cannot tell whether the display is on or the screen locked; it reads both
   * again on every reconcile. Not knowing for longer than that interval is a gap, so the app can say why.
   */
  private checkUnknownState(point: GapPoint): void {
    for (const [what, scope] of [['display', 'power'], ['lock', 'session']] as const) {
      const since = this.normalizer.unknownSince(what)
      const open = this.unknownGaps.get(scope)
      // Measured on the monotonic clock, which a wall clock set back does not shorten.
      const forMs = since === undefined ? 0 : since.boot !== point.boot || point.mono_us === null ? Infinity : (point.mono_us - since.mono_us) / 1000
      if (since !== undefined && open === undefined && !this.registrationGaps.has(scope) && forMs > this.reconcileMs) {
        this.o.log(`helper ${what} state unknown since_ms=${Number.isFinite(forMs) ? Math.round(forMs) : point.wall_ms - since.wall_ms}`)
        this.unknownGaps.set(scope, this.store.openGap({ reason: 'events_unavailable', scope, run: this.run, start: since, detail: { state: 'unknown' } }))
      } else if (since === undefined && open !== undefined) {
        this.store.closeGap(open, point)
        this.unknownGaps.delete(scope)
      }
    }
  }

  private closeRegistrationGaps(at: GapPoint): void {
    for (const id of this.registrationGaps.values()) this.store.closeGap(id, at)
    this.registrationGaps.clear()
    for (const id of this.unknownGaps.values()) this.store.closeGap(id, at)
    this.unknownGaps.clear()
  }

  // --- helpers ------------------------------------------------------------

  private servicePoint(): GapPoint {
    return { wall_ms: this.o.now(), mono_us: null, boot: null }
  }

  private openAllGap(reason: GapReason, start: GapPoint, detail: Record<string, number | boolean | string | null> | null): void {
    const id = this.store.openGap({ reason, scope: 'all', run: this.run, start, detail })
    this.allGap = { id, reason }
  }

  // One all-scope gap at a time; a second failure before recovery extends the first.
  private ensureAllGap(reason: GapReason, start: GapPoint, detail: Record<string, number | boolean | string | null>, closeTitles = true): void {
    // A titles gap that led to this restart stays open until the new helper is up, so it is bounded by recovery.
    if (closeTitles && this.titlesGap !== null) {
      this.store.closeGap(this.titlesGap, start)
      this.titlesGap = null
    }
    this.closeRegistrationGaps(start)
    this.closeFocusLossGap(start)
    // A helper that dies right after hello, before sending anything else, continues the same outage.
    if (!this.allGap && this.recovering && this.linesSinceHello <= 1) {
      this.store.reopenGap(this.recovering.id)
      this.allGap = this.recovering
    }
    this.recovering = null
    if (this.allGap) {
      this.store.updateGap(this.allGap.id, { detail: { ...detail, also: reason } })
      return
    }
    this.openAllGap(reason, start, detail)
  }

  /** Asks the helper to re-send current state, for storage changes that break row continuity (pause, deletion, exclusion). */
  requestSnapshot(): void {
    this.send({ op: 'snapshot' })
  }

  /** Where capture currently is, for gaps and interruptions caused outside the helper. */
  currentPoint(): GapPoint {
    return this.lastLine ?? this.servicePoint()
  }

  private send(msg: { op: 'shutdown' | 'snapshot' }): void {
    const stdin = this.child?.stdin
    if (stdin && stdin.writable) stdin.write(JSON.stringify(msg) + '\n')
  }
}
