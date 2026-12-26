// Updates from the releases of spcsorg/daylens. Downloads run in the background and install when Daylens quits, or at
// once from the menu bar. On macOS only a Developer ID–signed build updates itself: Squirrel.Mac installs a download only
// when it carries the running app's signature, which an ad-hoc build can never match. On Windows the installer updates,
// checked against the release's SHA-512; the Store updates its own package.
import { execFile } from 'node:child_process'
import path from 'node:path'
import { app, autoUpdater as nativeUpdater, BrowserWindow, dialog } from 'electron'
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

export function startUpdates(o: { log: (line: string) => void; onReady: (version: string) => void; onFailed: (at: typeof stage) => void }): void {
  if (!app.isPackaged || STORE || (process.platform !== 'darwin' && process.platform !== 'win32')) return
  setTimeout(async () => {
    if (process.platform === 'darwin' && !(await developerIdSigned())) return o.log('updates off: this build is not Developer ID signed')
    const u = await updater()
    u.logger = null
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
