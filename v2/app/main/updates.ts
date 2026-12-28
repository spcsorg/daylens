// Updates from the releases of spcsorg/daylens. Downloads run in the background and install when Daylens quits, or at
// once from the menu bar. On macOS only a Developer ID–signed build updates itself: Squirrel.Mac installs a download only
// when it carries the running app's signature, which an ad-hoc build can never match. On Windows the installer updates,
// checked against the release's SHA-512; the Store updates its own package. Daylens Enterprise asks the firm's dashboard
// instead, which answers only its own people.
import { execFile } from 'node:child_process'
import path from 'node:path'
import { app, autoUpdater as nativeUpdater, BrowserWindow, dialog } from 'electron'
import type { UpdateInfo } from 'electron-updater'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import type { WorkRelease } from '../shared/workRelease.ts'
import { STORE } from './paths.ts'

const FIRST_CHECK_MS = 10_000
const RECHECK_MS = 4 * 60 * 60 * 1000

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
      const { version, url, sha512, size } = await latest() ?? { version: app.getVersion(), url: '', sha512: '', size: 0 }
      return { version, files: [{ url, sha512, size }], path: url, sha512, releaseDate: '' }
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

export function updatePrompt(restart: () => void): (version: string) => void {
  let offered: string | null = null
  let waiting = false
  async function show(window: BrowserWindow) {
    try {
      const result = await dialog.showMessageBox(window, {
        type: 'info', message: 'A Daylens update is ready.',
        buttons: ['Restart to Update', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
      })
      if (result.response === 0) restart()
    } catch {
      offered = null
    } finally {
      waiting = false
    }
  }
  return (version) => {
    if (version === offered) return
    offered = version
    if (waiting) return
    waiting = true
    const window = BrowserWindow.getFocusedWindow()
    if (window) void show(window)
    else app.once('browser-window-focus', (_event, focused) => void show(focused))
  }
}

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

export function startUpdates(o: { log: (line: string) => void; onReady: (version: string) => void; onFailed: (at: typeof stage) => void; latest?: () => Promise<WorkUpdate | null> }): void {
  if (app.getName().endsWith('TEST') || !app.isPackaged || STORE || (process.platform !== 'darwin' && process.platform !== 'win32')) return
  setTimeout(async () => {
    if (process.platform === 'darwin' && !(await developerIdSigned())) return o.log('updates off: this build is not Developer ID signed')
    const u = await updater()
    u.logger = null
    if (o.latest) {
      // Installers here have no block map to download only the difference from.
      u.disableDifferentialDownload = true
      u.setFeedURL({ provider: 'custom', updateProvider: workFeed((await import('electron-updater')).default.Provider, o.latest) })
    }
    u.on('update-available', () => { stage = 'download' })
    u.on('error', (err: Error) => {
      o.log(`update failed ${err.message}`)
      o.onFailed(stage)
    })
    watchDownloads(u, process.platform === 'darwin' ? nativeUpdater : null, o.onReady)
    // A failed check is logged by the error handler above.
    const check = () => {
      stage = 'check'
      void u.checkForUpdates().catch(() => {})
    }
    check()
    setInterval(check, RECHECK_MS).unref()
  }, FIRST_CHECK_MS).unref()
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
