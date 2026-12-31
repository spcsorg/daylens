// Updates from the releases of spcsorg/daylens. Downloads run in the background and install when Daylens quits, or at
// once from the window or the menu bar. On macOS only a Developer ID–signed build updates itself: Squirrel.Mac installs
// a download only when it carries the running app's signature, which an ad-hoc build can never match. On Windows the installer updates,
// checked against the release's SHA-512; the Store updates its own package. Daylens Enterprise asks the firm's dashboard
// instead, which answers only its own people.
import { execFile } from 'node:child_process'
import path from 'node:path'
import { app, autoUpdater as nativeUpdater, net, powerMonitor } from 'electron'
import type { UpdateInfo } from 'electron-updater'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import type { UpdateView } from '../shared/update.ts'
import { noteLines, type WorkRelease } from '../shared/workRelease.ts'
import { STORE } from './paths.ts'
import { resumeDownload } from './resumeDownload.ts'

const FIRST_CHECK_MS = 10_000
const RECHECK_MS = 4 * 60 * 60 * 1000
// After a failure, before going back to every four hours.
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000]

export function developerIdSigned(): Promise<boolean> {
  const bundle = path.resolve(process.execPath, '..', '..', '..')
  return new Promise((resolve) => {
    execFile('/usr/bin/codesign', ['-dv', '--verbose=2', bundle], (err, _out, details) => {
      resolve(!err && /^Authority=Developer ID Application: /m.test(details) && /^TeamIdentifier=[A-Z0-9]{10}$/m.test(details))
    })
  })
}

export type WorkUpdate = WorkRelease & { url: string }

/** Tells the updater what the dashboard answered. No answer newer than this version means no update. */
export function workFeed(Provider: typeof import('electron-updater').Provider, latest: () => Promise<WorkUpdate | null>) {
  return class extends Provider<UpdateInfo> {
    constructor(_options: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
      super(runtime)
    }
    async getLatestVersion(): Promise<UpdateInfo> {
      const { version, url, sha512, size, notes } = await latest() ?? { version: app.getVersion(), url: '', sha512: '', size: 0 }
      return { version, files: [{ url, sha512, size }], path: url, sha512, releaseDate: '', releaseNotes: notes?.join('\n') }
    }
    resolveFiles(info: UpdateInfo) {
      return info.files.map((file) => ({ url: new URL(file.url), info: file }))
    }
  }
}

// electron-updater loads a lot of code; it stays out of launch.
async function updater() {
  return (await import('electron-updater')).default.autoUpdater
}

let stage: 'check' | 'download' | 'install' = 'check'

export function watchDownloads(downloads: NodeJS.EventEmitter, native: NodeJS.EventEmitter | null, ready: (version: string) => void): void {
  let staged: string | undefined
  downloads.on('update-downloaded', ({ version }: { version: string }) => {
    if (native) staged = version
    else ready(version)
  })
  native?.on('error', () => { staged = undefined })
  native?.on('update-downloaded', () => {
    if (staged) ready(staged)
    staged = undefined
  })
}

export interface FollowOptions {
  log: (line: string) => void
  onView: (view: UpdateView) => void
  // Called once tries have kept failing: one lost connection is no fault of Daylens.
  onFailed: (at: typeof stage) => void
  native?: NodeJS.EventEmitter | null
}

type Updater = NodeJS.EventEmitter & { checkForUpdates(): Promise<{ downloadPromise?: Promise<unknown> | null } | null | void> }

/** Keeps to one check or download at a time, says how it is going, and tries again by itself when it fails. */
export function followUpdates(u: Updater, o: FollowOptions): { check: () => void; again: () => void; installFailed: () => void } {
  let view: UpdateView = { state: 'idle' }
  let found: Pick<UpdateView, 'version' | 'notes'> = {}
  let failures = 0
  let next: ReturnType<typeof setTimeout> | undefined
  const show = (now: UpdateView) => o.onView((view = now))
  let busy = false
  const plan = (ms: number) => {
    busy = false
    clearTimeout(next)
    next = setTimeout(() => {
      busy = false
      check()
    }, ms)
    next.unref()
  }
  function check() {
    // Looking again would take away the one that is ready. A newer one is found after the restart.
    if (busy || view.state === 'ready') return
    // Nothing heard at all, it asks again at the usual time.
    plan(RECHECK_MS)
    busy = true
    stage = 'check'
    show({ state: 'checking' })
    // The error handler below hears why, for the check and for the download it starts.
    void u.checkForUpdates().then((found) => found?.downloadPromise).catch(() => {})
  }
  u.on('update-available', (info: { version: string; releaseNotes?: unknown }) => {
    stage = 'download'
    found = { version: info.version, notes: noteLines(info.releaseNotes) }
    show({ state: 'downloading', percent: 0, ...found })
  })
  u.on('download-progress', ({ percent }: { percent: number }) => {
    const whole = Math.floor(percent)
    if (whole !== view.percent) show({ state: 'downloading', percent: whole, ...found })
  })
  u.on('update-not-available', () => {
    failures = 0
    show({ state: 'current' })
    plan(RECHECK_MS)
  })
  u.on('error', (err: Error & { code?: string }) => {
    // Restarting into it failed; installUpdate says so.
    // One failure can be heard twice, from the system and from the download.
    if (stage === 'install' || !busy) return
    o.log(`update failed ${err.message}`)
    // A version named on GitHub before its files are there is not out yet.
    if (err.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') {
      show({ state: 'current' })
      return plan(RECHECK_MS)
    }
    failures++
    if (failures === RETRY_MS.length) o.onFailed(stage)
    show({ state: 'failed', failed: err.code === 'ENOSPC' ? 'space' : stage, ...found })
    plan(RETRY_MS[failures - 1] ?? RECHECK_MS)
  })
  watchDownloads(u, o.native ?? null, (version) => {
    failures = 0
    busy = false
    clearTimeout(next)
    show({ state: 'ready', version, notes: found.version === version ? found.notes : [] })
  })
  return {
    check,
    // After sleep, or once the internet is back: not before the last try has failed.
    again: () => { if (view.state === 'failed') check() },
    installFailed: () => {
      show({ state: 'failed', failed: 'install' })
      plan(RECHECK_MS)
    },
  }
}

export function startUpdates(o: Omit<FollowOptions, 'native'> & { latest?: () => Promise<WorkUpdate | null> }): { check: () => void; installFailed: () => void } | null {
  if (!app.isPackaged || STORE || (process.platform !== 'darwin' && process.platform !== 'win32')) return null
  let updates: ReturnType<typeof followUpdates> | undefined
  setTimeout(async () => {
    if (process.platform === 'darwin' && !(await developerIdSigned())) return o.log('updates off: this build is not Developer ID signed')
    const u = await updater()
    u.logger = null
    carryOn(u)
    if (o.latest) {
      // Installers here have no block map to download only the difference from.
      u.disableDifferentialDownload = true
      u.setFeedURL({ provider: 'custom', updateProvider: workFeed((await import('electron-updater')).default.Provider, o.latest) })
    }
    const following = (updates = followUpdates(u, { ...o, native: process.platform === 'darwin' ? nativeUpdater : null }))
    // Waking, Windows and macOS take a moment to find the network.
    powerMonitor.on('resume', () => void setTimeout(following.again, FIRST_CHECK_MS).unref())
    following.check()
  }, FIRST_CHECK_MS).unref()
  return { check: () => updates?.check(), installFailed: () => updates?.installFailed() }
}

type Download = (url: URL, to: string, options: { sha512?: string | null; onProgress?: (p: object) => void }) => Promise<string>

/** The updater's own download starts from nothing after every lost connection; this one goes on from where it was. */
function carryOn(u: object): void {
  const executor = (u as { httpExecutor: { download: Download } }).httpExecutor
  const whole = executor.download.bind(executor)
  executor.download = async (url, to, options) => {
    if (!options.sha512) return whole(url, to, options)
    // Beside the folder the updater empties when a download fails, on the same disk.
    const folder = path.join(path.dirname(to), '..', 'parts')
    await resumeDownload({
      url: url.href, sha512: options.sha512, to, folder, fetch: ((at: string, init?: RequestInit) => net.fetch(at, init)) as typeof fetch,
      onProgress: (got, total) => total && options.onProgress?.({ percent: (got / total) * 100, transferred: got, total, delta: 0, bytesPerSecond: 0 }),
    })
    return to
  }
}

/** Quits into the downloaded update; Daylens ends here unless the install fails. */
export async function installUpdate(onFailed: (err: Error) => void): Promise<void> {
  stage = 'install'
  let failed = false
  let u: Awaited<ReturnType<typeof updater>> | undefined
  const fail = (err: Error) => {
    if (failed) return
    failed = true
    clearTimeout(timer)
    u?.removeListener('error', fail)
    onFailed(err)
  }
  const timer = setTimeout(() => fail(new Error('restart timed out')), 10_000)
  timer.unref()
  try {
    u = await updater()
    if (failed) return
    u.once('error', fail)
    u.quitAndInstall(true, true)
  } catch (err) {
    fail(err as Error)
  }
}
