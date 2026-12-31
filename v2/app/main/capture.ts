// Runs the capture service (capture, normalization and storage: the only writer) as an Electron utility process, sends
// it control lines as messages and reads its stdout. Restarts it if it stops on its own. Packaged builds turn off
// Electron's run-as-Node mode, so the service can't be a plain child process.
import { utilityProcess, type UtilityProcess } from 'electron'
import { EventEmitter } from 'node:events'
import { createInterface } from 'node:readline'
import { APP_CAPTURE_FLAGS } from '../../capture/appFlags.ts'
import type { Edition } from '../shared/edition.ts'

export interface CaptureOptions {
  service: string
  // Null where Daylens has no capture helper yet: capture fails at once rather than starting another platform's.
  helper: string | null
  helperArgs?: string[]
  browserHistory: boolean
  // No browser's extension can reach this Daylens.
  noExtension?: boolean
  dataDir: string
  // Enterprise: nothing from before this joins the record, whichever reader finds it.
  readonly recordFrom?: number
  readonly firmApps?: { rules: import('../shared/managedApps.ts').AppRule[]; cached: boolean }
  // The folder shared with the other Daylens on this computer: only one records at a time.
  turn?: { dir: string; me: Edition }
  // Where V1 kept its settings; a new store starts with V1's pause and exclusions from there.
  v1AppData?: string
  log: (line: string) => void
}

export interface HelperStatus {
  running: boolean
  accessibility: string | null
  titles: string | null
  windows: boolean | null
}

type Reply = { op: 'reply'; id: string; ok: boolean; result?: unknown; error?: string }

const RESTART_MS = [500, 2000, 5000, 15000, 30000]

export class Capture extends EventEmitter {
  state: 'starting' | 'running' | 'stopped' | 'failed' = 'stopped'
  error: string | null = null
  helper: HelperStatus = { running: false, accessibility: null, titles: null, windows: null }
  // Set while nothing can be written, most often for want of space. What is recorded meanwhile waits, then is lost.
  notSaving = false
  private child: UtilityProcess | null = null
  private init: UtilityProcess | null = null
  private readonly o: CaptureOptions
  private nextId = 1
  private imports = 0
  get importingHistory() { return this.imports > 0 }
  private readonly pending = new Map<string, { resolve: (r: Reply) => void; timer: ReturnType<typeof setTimeout> | undefined }>()
  private readonly deletions = new Map<string, (state: string) => void>()
  private stopping = false
  private restarting = false
  private failures = 0
  private startedAt = 0

  constructor(o: CaptureOptions) {
    super()
    this.o = o
  }

  start(reviewPrivacy = false): void {
    this.stopping = false
    const previous = this.o.v1AppData ? ['--v1-app-data', this.o.v1AppData, ...(reviewPrivacy ? ['--review-v1-privacy'] : [])] : []
    if (this.o.helper === null) {
      this.state = 'failed'
      this.error = 'no_helper'
      this.emit('state')
      // Still creates and migrates the store, which the reader waits for; run once per start, never retried.
      if (!this.init) {
        const init = utilityProcess.fork(this.o.service, ['--init-only', '--data-dir', this.o.dataDir, ...previous], {
          serviceName: 'Daylens Capture',
          stdio: ['ignore', 'ignore', 'inherit'],
        })
        this.init = init
        init.on('exit', (code) => {
          this.init = null
          if (code !== 0) this.o.log(`capture init exited code=${code}`)
          if (code === 78) this.emit('privacy_import_failed')
          else if (code !== 0 && this.o.v1AppData) this.emit('history_import_failed')
        })
      }
      return
    }
    this.state = 'starting'
    this.emit('state')
    this.startedAt = Date.now()
    const child = utilityProcess.fork(this.o.service, ['--helper', this.o.helper, ...(this.o.helperArgs ?? []).flatMap((arg) => ['--helper-arg', arg]), '--data-dir', this.o.dataDir, ...APP_CAPTURE_FLAGS.filter((f) => f !== '--browser-history' || this.o.browserHistory), ...(this.o.noExtension ? ['--no-extension'] : []), ...(this.o.recordFrom ? ['--record-from', String(this.o.recordFrom)] : []), ...(this.o.turn ? ['--turn-dir', this.o.turn.dir, '--edition', this.o.turn.me] : []), ...previous], {
      serviceName: 'Daylens Capture',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DAYLENS_FIRM_APPS: this.o.firmApps ? JSON.stringify(this.o.firmApps) : '' },
    })
    this.child = child
    createInterface({ input: child.stdout! }).on('line', (line) => this.onLine(line))
    createInterface({ input: child.stderr! }).on('line', (line) => {
      this.o.log(line)
      if (line.includes('another capture service is writing')) this.error = 'another_writer'
      if (line.includes('[capture] started')) {
        this.state = 'running'
        this.failures = 0
        this.emit('state')
      }
    })
    child.on('exit', (code) => this.onExit(child, code))
    child.on('error', (type) => {
      this.o.log(`capture process error type=${type}`)
    })
  }

  private onLine(line: string): void {
    let msg: { op?: string; id?: string; state?: string } & Record<string, unknown>
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.op === 'reply' && typeof msg.id === 'string') {
      const p = this.pending.get(msg.id)
      if (!p) return
      clearTimeout(p.timer)
      this.pending.delete(msg.id)
      p.resolve(msg as Reply)
    } else if (msg.op === 'privacy_reviewed' && !this.stopping) {
      this.restart()
    } else if (msg.op === 'history_import_partial' && typeof msg.count === 'number') {
      this.emit('history_import_partial', msg.count)
    } else if (msg.op === 'carry_failed') {
      this.emit('carry_failed')
    } else if (msg.op === 'history_import_failed') {
      this.emit('history_import_failed')
    } else if (msg.op === 'ai_unavailable') {
      this.emit('ai_unavailable', msg.provider, msg.reason, msg.revision)
    } else if (msg.op === 'ai_key_needed') {
      this.emit('ai_key_needed')
    } else if (msg.op === 'deletion' && typeof msg.id === 'string') {
      this.deletions.get(msg.id)?.(String(msg.state))
      if (msg.state !== 'done') this.deletions.delete(msg.id)
    } else if (msg.op === 'helper_status') {
      const stopped = this.helper.running && !msg.running && !this.stopping
      this.helper = { running: Boolean(msg.running), accessibility: (msg.accessibility as string) ?? null, titles: (msg.titles as string) ?? null, windows: typeof msg.windows === 'boolean' ? msg.windows : null }
      this.emit('helper')
      // Stopped by a restart Daylens asked for, it hasn't failed.
      if (stopped) this.emit('helper_stopped')
    } else if (msg.op === 'activity') {
      this.emit('activity')
    } else if (msg.op === 'capture_health') {
      const failing = (msg.store as { failingSinceWallMs?: number | null } | undefined)?.failingSinceWallMs != null
      if (failing === this.notSaving) return
      this.notSaving = failing
      this.emit('state')
    }
  }

  private onExit(child: UtilityProcess, code: number): void {
    if (this.child !== child) return
    this.child = null
    this.notSaving = false
    this.helper = { running: false, accessibility: null, titles: null, windows: null }
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.resolve({ op: 'reply', id, ok: false, error: 'capture_stopped' })
    }
    this.pending.clear()
    if (this.stopping) {
      this.state = 'stopped'
      this.emit('state')
      return
    }
    this.o.log(`capture exited code=${code}`)
    this.state = 'failed'
    this.emit('state')
    this.emit('helper')
    if (code === 78) {
      this.emit('privacy_import_failed')
      return
    }
    if (Date.now() - this.startedAt > 60_000) this.failures = 0
    const wait = RESTART_MS[Math.min(this.failures++, RESTART_MS.length - 1)]!
    setTimeout(() => {
      if (!this.stopping && !this.child) this.start()
    }, wait)
  }

  /** Sends one control op and waits for its reply. */
  request(op: Record<string, unknown>, onDeletion?: (state: string) => void, ports: Electron.MessagePortMain[] = []): Promise<Reply> {
    const child = this.child
    if (!child) return Promise.resolve({ op: 'reply', id: '', ok: false, error: this.o.helper === null ? 'no_helper' : 'capture_stopped' })
    const id = String(this.nextId++)
    if (onDeletion) this.deletions.set(id, onDeletion)
    const reply = new Promise<Reply>((resolve) => {
      // Large imports settle on the writer's reply or exit. Timing out could report a committed import as failed.
      const timer = op.op === 'history_preview' || op.op === 'history_import' ? undefined : setTimeout(() => {
        this.pending.delete(id)
        resolve({ op: 'reply', id, ok: false, error: 'timeout' })
      }, 10_000)
      this.pending.set(id, { resolve, timer })
      child.postMessage(JSON.stringify({ ...op, id }), ports)
    })
    if (op.op !== 'history_import') return reply
    this.imports++
    this.emit('importing')
    return reply.finally(() => {
      this.imports--
      this.emit('importing')
    })
  }

  restart(): void {
    // Two starts would leave two recorders, one of them out of reach.
    if (this.restarting) return
    if (!this.child) return this.start()
    const stopped = this.stop()
    this.restarting = true
    void stopped.then(() => {
      if (!this.restarting) return
      this.restarting = false
      this.start()
    }).catch((err) => {
      this.o.log(`capture did not start again: ${err}`)
      this.state = 'failed'
      this.emit('state')
    })
  }

  /** The stop op stops the service cleanly; it ends its gaps and closes the database. A store initializer ignores it and exits once the store is migrated. */
  stop(): Promise<void> {
    this.stopping = true
    // Quitting in the middle of a restart ends it.
    this.restarting = false
    const child = this.child ?? this.init
    if (!child) return Promise.resolve()
    return new Promise((resolve) => {
      const kill = setTimeout(() => {
        if (child.pid) process.kill(child.pid, 'SIGKILL')
      }, 5000)
      child.once('exit', () => {
        clearTimeout(kill)
        resolve()
      })
      child.postMessage(JSON.stringify({ op: 'stop' }))
    })
  }
}
