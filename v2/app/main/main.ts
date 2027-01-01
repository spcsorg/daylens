// Daylens V2 shell. Owns the window, the menu bar item and launch at login, starts the capture service and the reader
// in their own processes, and routes the interface's actions. It never opens the database.
// First, so the environment and the clock are settled before any other module reads them.
import { TEST_BUILD, testOffsetMs } from './testEnv.ts'
import { BrowserWindow, Menu, MessageChannelMain, Notification, Tray, app, dialog, ipcMain, nativeImage, nativeTheme, net, powerMonitor, protocol, safeStorage, screen, session, shell, utilityProcess, type UtilityProcess } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { registerMacBrowserHosts } from '../../capture/browserHosts.ts'
import { keyStore } from '../../retrieval/apiKey.ts'
import { resumeClis, stopClis } from '../../retrieval/cliProcess.ts'
import { enterprise as windowsEnterprise } from '../package/windowsEnterprise.ts'
import { crashReporter, type Failure } from '../shared/crashReports.ts'
import type { WorkAction, WorkMember } from '../shared/onboarding.ts'
import type { AssistantRequest } from '../shared/assistants.ts'
import type { TimesheetUnsent } from '../shared/desktopSync.ts'
import { REVIEW_EXCLUSIONS } from '../shared/settings.ts'
import type { UpdateView } from '../shared/update.ts'
import type { Action, ActionResult, DayView, InstallFailure, InstallStep, Place, Query, RecordingView, ShellState } from '../shared/types.ts'
import { describeRequest, runsWithoutAsking } from '../../storage/assistantRequests.ts'
import { AssistantRequests } from './assistantRequests.ts'
import { Capture } from './capture.ts'
import { chrome, paintChrome } from './chrome.ts'
import { aiConnection, aiUnavailable, checkAgain, keyNeeded, startAi } from './ipc/ai.ts'
import { stopServer } from './subscriptions.ts'
import { act } from './ipc/index.ts'
import { cancelWorkClaude } from './ipc/onboarding.ts'
import { savingWeek } from './ipc/firm.ts'
import { clearPages } from './ipc/pages.ts'
import type { Ctx } from './ipc/context.ts'
import { createHandOver } from './handOver.ts'
import { createEnterpriseInstall, type InstallOptions } from './installEnterprise.ts'
import { FIRST_VERSION, INSTALL_SOURCE, MAC_REQUIREMENT, RELEASE_PINS } from '../shared/enterpriseRelease.ts'
import type { Exclusion } from '../shared/settings.ts'
import { openedAtLogin, opensAtLogin, setOpensAtLogin } from './loginItem.ts'
import { isDaylens } from './ownApp.ts'
import { closeGuide } from './macAccess.ts'
import { appData, dataDir, otherHistory, MOVE_FIRST, PACKAGED_HELPER, paths, selectWorkMember, STORE } from './paths.ts'
import { pauseReminders } from './pauseReminder.ts'
import { loadPrefs, writePrefs, type Prefs } from './prefs.ts'
import { createTray } from './tray.ts'
import { installUpdate, startUpdates } from './updates.ts'
import { shareUsage, type UsageDestination } from './usage.ts'
import { DashboardConfigurationError } from './localDashboard.ts'
import { enterpriseEdition, mode, openWorkEmail, workError } from './workAccount.ts'
import { WorkEmailError } from './workEmail.ts'
import { daysOf, timesheetReminder } from './timesheetReminder.ts'
import { addonOn, waylandDesktop } from './waylandWindows.ts'
import { startWorkSync } from './workSync.ts'
import { answerOver } from '../shared/chatPort.ts'
import { hostedFor, pickedAi, type Firm, type Hosted } from '../shared/firm.ts'
import { keepAside, windowAt } from './windowAt.ts'
import { windowPlace } from './windowPlace.ts'
import { OFFSET_ARG } from '../shared/clock.ts'

// A hand-written assistant config that starts the MCP server without ELECTRON_RUN_AS_NODE lands here; it must never open the window.
if (process.argv.some((a) => a.endsWith('mcp/main.js'))) {
  process.stderr.write('Daylens\u2019s MCP server runs with ELECTRON_RUN_AS_NODE=1\n')
  app.exit(1)
}

const BENCH = mode === 'bench'
const at = windowAt(process.env.DAYLENS_WINDOW_AT)
// No Dock icon and no menu bar of its own, so a test run never comes to the front.
if (at && process.platform === 'darwin') app.setActivationPolicy('accessory')
const work: ShellState['workAccount'] = mode === 'work' || mode === 'work-test' ? { member: null } : undefined
let auth: ReturnType<typeof openWorkEmail> | undefined
let authorizing = false
let browserAttempt: AbortController | undefined
// No work is recorded, read or sent before this: at once in personal Daylens, and on Start Daylens in Enterprise.
let started = false
// Counts sign-in attempts, so a check of the saved sign-in from before one says nothing about who signed in after it.
let signIns = 0
let resumeTimer: ReturnType<typeof setTimeout> | undefined
// The saved sign-in was checked with the server, or couldn't be for want of a network.
let checked = false
let verified = false
const log = (line: string) => process.stderr.write(`${line}\n`)

// macOS also names the key that encrypts the saved sign-in after the app.
const ownApp = process.platform !== 'linux' && app.isPackaged && !STORE && !TEST_BUILD && !!work
app.setName(ownApp ? windowsEnterprise.productName : 'Daylens')
if (process.platform === 'win32' && app.isPackaged && !STORE) app.setAppUserModelId(ownApp ? windowsEnterprise.appId : 'com.daylens.desktop')
const shellName = BENCH ? 'Daylens V2 Dev Shell Bench' : work ? `${paths.shellName} Enterprise` : paths.shellName
const shellDir = process.env.DAYLENS_SHELL_DIR
app.setPath('userData', shellDir ? (work ? path.join(shellDir, 'Enterprise') : shellDir) : path.join(appData(), shellName))
if (work) selectWorkMember(null)

if (!BENCH && !app.requestSingleInstanceLock()) app.exit(0)

protocol.registerSchemesAsPrivileged([{ scheme: 'daylens-icon', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }])

// Only installed apps share a computer: a test says where its two meet.
const installed = app.isPackaged && !TEST_BUILD && !STORE && !BENCH && process.platform !== 'linux'
const turnDir = process.env.DAYLENS_SWITCH_DIR ?? (installed ? path.join(appData(), 'Daylens Open') : null)
const switchDir = MOVE_FIRST ? null : turnDir
const edition = work ? 'enterprise' : 'personal'
const handOver = createHandOver({
  dir: switchDir,
  me: edition,
  self: process.platform === 'darwin' ? path.resolve(process.execPath, '..', '..', '..') : process.execPath,
  log,
})
// A test build can name its own source and key; a release build drops the variable (testEnv.ts).
const testInstall = (!app.isPackaged || TEST_BUILD ? JSON.parse(process.env.DAYLENS_TEST_INSTALL ?? '{}') : {}) as Partial<InstallOptions>
const enterprise = !work && switchDir && !STORE && (process.platform === 'darwin' || process.platform === 'win32')
  ? createEnterpriseInstall({
    platform: process.platform,
    source: INSTALL_SOURCE,
    pins: RELEASE_PINS,
    floor: FIRST_VERSION,
    folders: process.platform === 'darwin' ? ['/Applications', path.join(os.homedir(), 'Applications')] : [path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'daylens-enterprise')],
    requirement: MAC_REQUIREMENT,
    notarized: true,
    fetch: ((url: string, init?: RequestInit) => net.fetch(url, init)) as typeof fetch,
    log,
    ...testInstall,
  })
  : null
let installState: { step?: InstallStep; failed?: InstallFailure } = {}
// No window or record of this one before the other has stopped.
let arrived = false

let prefs: Prefs = work ? { onboarded: false, appearance: 'system' } : loadPrefs()
function savePrefs(next: Partial<Prefs>): void {
  prefs = { ...prefs, ...next }
  writePrefs(prefs)
  if (!next.onboarded) return
  void auth?.track('welcome_completed')
  usage?.reached('setup_finished')
  paint()
}

// Only a release build on a person's computer has anywhere to send: a run from source or a test build needs
// DAYLENS_TEST_USAGE, and CI starts release builds too.
function usageDestination(): UsageDestination | undefined {
  try {
    if (!app.isPackaged || TEST_BUILD) return JSON.parse(process.env.DAYLENS_TEST_USAGE ?? 'null') ?? undefined
    return process.env.CI ? undefined : JSON.parse(readFileSync(path.join(path.dirname(paths.renderer), 'usage.json'), 'utf8'))
  } catch {
    return undefined
  }
}
const usage = mode === 'personal' ? shareUsage({
  version: app.getVersion(),
  os: process.platform,
  destination: usageDestination,
  prefs: () => prefs,
  save: savePrefs,
  firstDay: async () => (await query<RecordingView>({ q: 'recording' })).first_day,
}) : undefined
let reportWork: ReturnType<typeof crashReporter>
const reportUpdate = (reason: string) => void (work ? reportWork : usage?.report)?.('UpdateFailed', reason)
// Being offline is no fault of Daylens.
const reportOnline = (failure: 'UpdateFailed' | 'AiFailed', reason: string) => {
  if (!net.isOnline()) return
  if (failure === 'UpdateFailed') reportUpdate(reason)
  else void usage?.report(failure, reason)
}

let win: BrowserWindow | null = null
let dimmed = false
const paint = () => win && paintChrome(win, enterpriseEdition, prefs.onboarded, dimmed)
nativeTheme.on('updated', paint)
let loadedWindow: BrowserWindow | null = null
// Held for the life of the app: a tray nothing references is collected and leaves the menu bar.
let tray: Tray | null = null
let reader: UtilityProcess | null = null
let hosted: Hosted = null
let sync: ReturnType<typeof startWorkSync> | undefined
let quitting = false
let update: UpdateView | undefined
let updates: ReturnType<typeof startUpdates> = null
let browserHostError: string | null = null

async function setupBrowserHosts(): Promise<ActionResult> {
  // A browser starts one app for the extension, and on a Mac that is personal Daylens.
  if (process.platform !== 'darwin' || !app.isPackaged || work) return { ok: true }
  if (TEST_BUILD && (!process.env.DAYLENS_V2_DATA_DIR || !process.env.DAYLENS_SHELL_DIR || process.env.DAYLENS_V2_HISTORY_HOME !== os.homedir() || !process.env.DAYLENS_V2_BROWSER_SOCKET)) return { ok: true }
  if (MOVE_FIRST) browserHostError = MOVE_FIRST
  else {
    try {
      const failed = await registerMacBrowserHosts(os.homedir(), PACKAGED_HELPER)
      browserHostError = failed.length ? `Couldn’t set up the extension for ${failed.join(', ')}. Try again.` : null
    } catch {
      browserHostError = 'Couldn’t set up the browser extension. Try again.'
    }
  }
  pushShell()
  return browserHostError ? { ok: false, error: browserHostError } : { ok: true }
}
// Installed over V1 as the same app, the first run keeps V1's pause and exclusions. Runs from source and test builds
// start clean.
const capture = new Capture({
  service: paths.service,
  helper: paths.helper,
  helperArgs: paths.helperArgs,
  // Enterprise on Windows gets pages only from the extension (docs/privacy-and-security.md).
  browserHistory: !(work && process.platform === 'win32'),
  noExtension: !!work && process.platform === 'darwin',
  // A work record has no path until the server has verified the member.
  get dataDir() { return dataDir() },
  get recordFrom() { return prefs.recordFrom },
  get firmApps() { return work?.member ? { rules: work.member.appRules ?? [], cached: !verified } : undefined },
  ...(turnDir && { turn: { dir: turnDir, me: edition } }),
  v1AppData: !work && app.isPackaged && !TEST_BUILD ? appData() : undefined,
  log,
})

// The shell's own channel to the reader, for the menu bar item and app icons.
let mainPort: Electron.MessagePortMain | null = null
let nextQuery = 1
const queries = new Map<number, (r: { ok: boolean; result?: unknown }) => void>()
function query<T>(q: Query): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!mainPort) return reject(new Error('reader_unavailable'))
    const id = nextQuery++
    queries.set(id, (r) => (r.ok ? resolve(r.result as T) : reject(new Error('query_failed'))))
    mainPort.postMessage({ id, query: q })
  })
}

function configureReader(): void {
  if (!reader) return
  const { message, ports } = aiConnection()
  reader.postMessage({ type: 'ai', ...message }, ports)
}

function configureHours(): void {
  if (capture.state !== 'running') return
  const { message, ports } = aiConnection()
  void capture.request({ op: 'ai', ...message }, undefined, ports)
}

/** Sync waits for the first check of a saved sign-in, which it would otherwise repeat; offline, it starts and retries by itself. */
function startSync(): void {
  if (!work?.member || !auth || !reader || sync || !checked || work.sync?.state === 'denied') return
  const child = reader
  let lastOutcome: string | undefined
  sync = startWorkSync({
    ...auth.sync(work.member, (member) => {
      if (work.member && member.role !== work.member.role) {
        work.member = member
        pushShell()
      }
    }, (unsent) => void remindTimesheet(unsent)),
    appVersion: app.getVersion(),
    lastSyncMs: work.sync?.lastSyncMs,
    async read(message, signal) {
      if (message.type === 'sync' && message.config && work.member && (message.config.appRules || work.member.appRules)) {
        const rules = message.config.appRules ?? []
        const reply = await capture.request({ op: 'firm_apps', rules })
        signal.throwIfAborted()
        if (!reply.ok) throw new Error('firm_rules_failed')
        work.member.appRules = rules.filter((rule) => rule.to === undefined)
      }
      child.postMessage(message)
      const [response] = await once(child, 'message', { signal })
      return response
    },
    status(value) {
      if (value.state !== 'syncing' && value.state !== lastOutcome) {
        lastOutcome = value.state
        void auth?.track(value.state === 'synced' ? 'sync_succeeded' : 'sync_failed')
      }
      work.sync = value
      pushShell()
      if (value.state === 'denied') recheckWork()
    },
  })
}

function startReader(): void {
  if (quitting) return
  reader = utilityProcess.fork(paths.reader, [], { serviceName: 'Daylens Reader', stdio: 'inherit' })
  const toFirm = work && new MessageChannelMain()
  if (toFirm) answerOver(toFirm.port2, firmChat)
  reader.postMessage({ type: 'init', dataDir: dataDir(), analytics: auth?.analytics, firmAi: prefs.firmAi, hosted }, toFirm ? [toFirm.port1] : [])
  configureReader()
  const { port1, port2 } = new MessageChannelMain()
  reader.postMessage({ type: 'port' }, [port1])
  startSync()
  mainPort = port2
  port2.on('message', ({ data }) => {
    if (typeof data?.id === 'number') {
      queries.get(data.id)?.(data)
      queries.delete(data.id)
    } else if (data?.e === 'ai_unavailable') {
      aiUnavailable(data.provider, data.reason, data.revision)
      reportOnline('AiFailed', data.reason)
    } else if (data?.e === 'chat_done') {
      const { state } = data.exchange
      if (state === 'answered') usage?.reached('first_chat_answered')
      else if (['unreachable', 'not_isolated', 'failed'].includes(state)) reportOnline('AiFailed', state)
    } else if (data?.e === 'ai_key_needed') {
      keyNeeded()
    } else if (data?.e === 'changed') {
      const kinds = data.kinds as string[]
      if (kinds.some((k) => k === 'assistant_request' || k === 'connected' || k === 'reset')) void requests.refresh()
      if (kinds.includes('pause') || kinds.includes('reset')) void refreshPause()
      if (kinds.some((k) => ['correction', 'deletion', 'retention', 'hour', 'reset'].includes(k))) sync?.refresh()
    }
  })
  port2.start()
  void refreshPause()
  const currentReader = reader
  reader.on('exit', (code) => {
    if (reader && reader !== currentReader) return
    sync?.stop()
    sync = undefined
    if (quitting) return
    log(`reader exited code=${code}`)
    mainPort = null
    setTimeout(() => {
      startReader()
      if (loadedWindow) connectWindow(loadedWindow)
    }, 500)
  })
}

function connectWindow(w: BrowserWindow): void {
  if (!reader) return
  const { port1, port2 } = new MessageChannelMain()
  reader.postMessage({ type: 'port' }, [port1])
  w.webContents.postMessage('reader-port', null, [port2])
}

function shellState(): ShellState {
  return {
    ...(work && { workAccount: work, saw_firm: prefs.sawFirm ?? false }),
    platform: process.platform,
    appProtection: process.platform === 'darwin' && Number.parseInt(process.getSystemVersion()) >= 27,
    login_item: STORE ? null : opensAtLogin(),
    appearance: prefs.appearance,
    onboarded: prefs.onboarded,
    ...(usage && { sharing: prefs.sharing ?? null }),
    helper: capture.helper,
    capture: capture.state,
    capture_error: capture.error,
    ...(capture.notSaving && { not_saving: true }),
    browser_host_error: browserHostError,
    wayland_addon: waylandAddon(),
    bench: BENCH,
    version: app.getVersion(),
    ...(update && { update }),
    other_app: !!handOver.other(),
    review_history: !!handOver.review() && started && (!work || verified),
    connecting: !!work?.member && !!prefs.onboarded && !started,
    ...(enterprise && { enterprise_install: { offered: (testInstall.pins ?? RELEASE_PINS).length > 0 || !!enterprise.installed(), ...installState } }),
    ...(handOver.switched() && prefs.place && { place: prefs.place }),
  }
}

function waylandAddon(): ShellState['wayland_addon'] {
  const desktop = process.platform === 'linux' ? waylandDesktop() : null
  return desktop && { desktop, on: addonOn(desktop) }
}

function pushShell(): void {
  win?.webContents.send('shell', shellState())
}

function rememberWindow(): void {
  // Minimised, Windows no longer says whether it was maximised.
  if (BENCH || !started || !win || win.isMinimized()) return
  try {
    savePrefs({ window: { ...win.getNormalBounds(), maximized: win.isMaximized() } })
  } catch (err) {
    log(`Saving the window’s place failed: ${err}`)
  }
}

function createWindow(): BrowserWindow {
  // Where the other Daylens on this computer was, or this one.
  const last = handOver.bounds() ?? prefs.window
  const { maximized, ...place } = windowPlace((last ? screen.getDisplayMatching(last) : screen.getPrimaryDisplay()).workArea, screen.getAllDisplays().map((d) => d.workArea), last)
  const w = new BrowserWindow({
    ...place,
    show: false,
    title: app.name,
    ...(at !== 'hidden' && at),
    ...chrome(enterpriseEdition, prefs.onboarded),
    webPreferences: { preload: paths.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: !at, additionalArguments: testOffsetMs ? [`${OFFSET_ARG}${testOffsetMs}`] : [] },
  })
  keepAside(w, at, (where) => {
    log(`DAYLENS_WINDOW_AT: the window opened at ${where}, not ${process.env.DAYLENS_WINDOW_AT}`)
    app.exit(65)
  })
  w.once('ready-to-show', () => {
    if (maximized) w.maximize()
    if (!BENCH || process.env.DAYLENS_BENCH_SHOW === '1') w.show()
    handOver.shown()
  })
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Every load (a reload too) gets a fresh port to the reader.
  w.webContents.on('did-finish-load', () => {
    loadedWindow = w
    dimmed = false
    paint()
    connectWindow(w)
    pushShell()
  })
  // Login Items can change in System Settings while Daylens is in the background.
  w.on('focus', () => {
    closeGuide()
    pushShell()
    checkAgain()
  })
  // Windows can shut down without closing it first.
  w.on('resized', rememberWindow)
  w.on('moved', rememberWindow)
  w.on('maximize', rememberWindow)
  w.on('unmaximize', rememberWindow)
  w.on('close', (e) => {
    rememberWindow()
    if (quitting || BENCH) return
    e.preventDefault()
    if (work && !started) void quit()
    else w.hide()
  })
  w.on('closed', () => {
    if (loadedWindow === w) loadedWindow = null
    if (win === w) win = null
  })
  void w.loadFile(paths.renderer)
  return w
}

// A window still loading gets the message once it has loaded; the preload holds it until the page listens.
function showAndNavigate(to: 'today' | 'search' | 'search-toggle' | 'settings' | `my-week:${string}`): void {
  if (quitting || !arrived) return
  if (!win) win = createWindow()
  win.show()
  win.focus()
  if (work && !started) return
  const w = win
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', () => w.webContents.send('navigate', to))
  else w.webContents.send('navigate', to)
}

function showToday(): void {
  showAndNavigate('today')
}

// 'search-toggle' is Cmd+K pressed in the menu bar; a click on Search… only ever opens it.
function showSearch(to: 'search' | 'search-toggle' = 'search'): void {
  showAndNavigate(to)
}

// Search has no sidebar item, so the menu bar lists it with its shortcut, as Mac apps list their commands. On macOS this
// item owns Cmd+K (the window leaves it alone, see screens/search/shortcut.ts), so one key press does one thing.
function setAppMenu(): void {
  if (process.platform !== 'darwin') return
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: 'appMenu',
        submenu: [{ role: 'about' }, { type: 'separator' }, { label: 'Settings…', accelerator: 'Command+,', click: () => showAndNavigate('settings') }, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }],
      },
      { label: 'File', submenu: [{ role: 'close' }] },
      {
        label: 'Edit',
        submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' }, { label: 'Search…', accelerator: 'Command+K', click: (_item, _win, e) => showSearch(e.triggeredByAccelerator ? 'search-toggle' : 'search') }],
      },
      // Reload and the developer tools are for runs from source only.
      app.isPackaged ? { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] } : { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  )
}

// A browser known only from its history has no recorded path yet. On Windows its identifier is its path; on macOS
// Spotlight finds its bundle by identifier.
function bundlePath(id: string): Promise<string | null> {
  if (process.platform === 'win32') return Promise.resolve(existsSync(id) ? id : null)
  if (process.platform !== 'darwin' || !/^[A-Za-z0-9.-]+$/.test(id)) return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile('mdfind', [`kMDItemCFBundleIdentifier == '${id}'`], { timeout: 5000 }, (err, out) => resolve(err ? null : (out.split('\n').find((p) => p.endsWith('.app')) ?? null)))
  })
}

const iconCache = new Map<string, Buffer>()
async function appIcon(id: string): Promise<Buffer | null> {
  const hit = iconCache.get(id)
  if (hit) return hit
  const recorded = await query<string | null>({ q: 'app_path', id }).catch(() => null)
  if (isDaylens(id, recorded, process.execPath)) {
    const png = nativeImage.createFromPath(paths.smallIcon).resize({ width: 96, height: 96, quality: 'best' }).toPNG()
    iconCache.set(id, png)
    return png
  }
  // A test build draws every other app with its fallback icon, whatever this computer has installed.
  if (TEST_BUILD) return null
  // An app no longer on this Mac gets no icon: getFileIcon would draw a generic document.
  const appPath = recorded && existsSync(recorded) ? recorded : await bundlePath(id)
  if (!appPath) return null
  try {
    // Quick Look draws an app bundle's own icon; getFileIcon gives a generic one for bundles on macOS.
    let img = process.platform === 'darwin' ? await nativeImage.createThumbnailFromPath(appPath, { width: 96, height: 96 }).catch(() => null) : null
    if (!img || img.isEmpty()) img = await app.getFileIcon(appPath, { size: 'normal' })
    const png = img.toPNG()
    iconCache.set(id, png)
    return png
  } catch {
    return null
  }
}

/** What a daylens-icon address stands for: daylens-icon://app/<id> or daylens-icon://site/<site>. */
async function iconAt(url: URL): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  const name = decodeURIComponent(url.pathname.slice(1))
  if (url.host === 'site') {
    const image = await query<Uint8Array<ArrayBuffer> | null>({ q: 'site_icon', site: name }).catch(() => null)
    return image && { type: image[0] === 0x89 ? 'image/png' : 'image/svg+xml', bytes: image }
  }
  const png = await appIcon(name)
  return png && { type: 'image/png', bytes: new Uint8Array(png) }
}

function hourLabel(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric' }).replace(':00', '')
}

function clockLabel(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

const currentPause = async () => (await query<RecordingView>({ q: 'recording' })).pause

const refreshPause = pauseReminders(currentPause, (since, hours) => {
  if (!Notification.isSupported()) return
  const n = new Notification({
    title: 'Daylens is still paused',
    body: `Paused for ${hours} hours. Nothing is being recorded.`,
    actions: process.platform === 'linux' ? [] : [{ type: 'button', text: 'Resume' }, { type: 'button', text: 'Keep paused' }],
  })
  n.on('click', showToday)
  n.on('action', async ({ actionIndex }) => {
    if (actionIndex !== 0) return
    try {
      if ((await currentPause())?.since_ms !== since) return
      if ((await act(ctx, { a: 'resume' })).ok) return
    } catch (err) {
      log(`Resume failed: ${err}`)
    }
    void dialog.showMessageBox({ type: 'error', message: 'Daylens couldn’t resume recording.', detail: 'Try again from Settings › Recording & privacy.' })
  })
  n.on('failed', (_, error) => log(`Pause reminder failed: ${error}`))
  n.show()
  return () => n.close()
}, log)

// Held so a click from the notification centre still reaches it after garbage collection.
let timesheetNote: Notification | undefined

/** Once a week, when they are at the computer, and only for a week with work in it. */
async function remindTimesheet(unsent: TimesheetUnsent | null): Promise<void> {
  try {
    const shown = prefs.timesheetReminders ?? []
    const reminder = timesheetReminder(unsent, new Date().toLocaleDateString('en-CA'), shown)
    if (!unsent || !reminder || !Notification.isSupported() || powerMonitor.getSystemIdleTime() > 60) return
    const days = daysOf(unsent.weekStart)
    const recorded = await Promise.all([...new Set(days.map((day) => day.slice(0, 7)))].map((month) => query<string[]>({ q: 'recorded_days', month })))
    if (quitting || !recorded.flat().some((day) => days.includes(day)) || prefs.timesheetReminders?.includes(reminder.key)) return
    savePrefs({ timesheetReminders: [...shown, reminder.key].slice(-6) })
    const n = timesheetNote = new Notification({ title: reminder.title, body: reminder.body })
    n.on('click', () => showAndNavigate(`my-week:${unsent.weekStart}`))
    n.on('failed', (_, error) => log(`Timesheet reminder failed: ${error}`))
    n.show()
  } catch (err) {
    log(`Timesheet reminder failed: ${err}`)
  }
}

const requests = new AssistantRequests({
  pending: () => query<AssistantRequest[]>({ q: 'assistant_requests' }),
  control: (op) => capture.request(op),
  act: (a) => act(ctx, a),
  paused: async () => (await currentPause()) !== null,
  notify: (r) => {
    if (!Notification.isSupported()) return
    const n = new Notification({ title: `${r.assistant} asks Daylens`, body: `${describeRequest(r.change)}. Open Daylens to answer.` })
    n.on('click', showToday)
    n.show()
  },
  log,
})

/** Checks the saved sign-in. The app may already be open on it, and closes again if the firm has ended it. */
async function resumeWork(delay = 5_000): Promise<void> {
  if (!work || !auth || verified || quitting) return
  const asked = signIns
  let member: WorkMember | null = null
  let failed: string | undefined
  try {
    member = await auth.resume()
  } catch (err) {
    failed = workError(err)
  }
  if (asked !== signIns || quitting) return
  const open = work.member
  if (failed === 'network' || (open && failed === 'storage')) resumeTimer = setTimeout(() => void resumeWork(Math.min(delay * 3, 120_000)), delay)
  else if (open && !member) return endWork(failed)
  if (open) {
    checked = true
    if (member) {
      verified = true
      work.member = member
      pushShell()
    }
    return startSync()
  }
  if (failed) work.error = failed
  if (member) signedIn(member)
  else if (win) pushShell()
  else win = createWindow()
}

/** The server refused this person while Daylens was open, which may mean the firm removed them. */
function recheckWork(): void {
  clearTimeout(resumeTimer)
  verified = false
  followFirm(null)
  void resumeWork()
}

const ENDED = '--work-ended='

/** Back to the sign-in page, which says why. The sign-in itself is already gone from this computer. */
async function endWork(reason = ''): Promise<void> {
  if (!work) return
  quitting = true
  sync?.stop()
  stopServer()
  win?.hide()
  tray?.destroy()
  work.member = null
  await Promise.allSettled([stopServices()])
  reopen(reason)
}

function reopen(reason = ''): void {
  const args = process.argv.slice(1).filter((a) => !a.startsWith(ENDED))
  if (app.isPackaged && !TEST_BUILD) app.relaunch({ args: reason ? [...args, ENDED + reason] : args })
  app.exit(0)
}

async function workAction(action: WorkAction): Promise<ActionResult> {
  if (action.a === 'work_cancel_browser' && browserAttempt) {
    browserAttempt.abort()
    return { ok: true }
  }
  if (!work || authorizing || quitting || action.a === 'work_cancel_browser') return { ok: false, error: 'denied' }
  if (!auth) return { ok: false, error: 'configuration' }
  if (action.a === 'work_start') {
    if (!work.member) return { ok: false, error: 'denied' }
    try {
      // Chosen in personal Daylens before the move. The excluded apps and sites are taken up by the recorder.
      const carried = handOver.carried<{ appearance?: unknown; openAtLogin?: unknown }>()
      const appearance = carried?.appearance === 'light' || carried?.appearance === 'dark' ? carried.appearance : undefined
      if (appearance) nativeTheme.themeSource = appearance
      if (carried?.openAtLogin === true) setOpensAtLogin(true)
      savePrefs({ sawFirm: true, ...(!started && { recordFrom: Date.now() }), ...(appearance && { appearance }) })
    } catch {
      return { ok: false, error: 'save_failed' }
    }
    if (!started && !await beginWork()) return { ok: false, error: 'save_failed' }
    pushShell()
    return { ok: true }
  }
  authorizing = true
  try {
    if (action.a === 'work_sign_out') {
      if (!work.member) return { ok: false, error: 'denied' }
      sync?.stop()
      // signOut clears the local vault synchronously before attempting remote revocation.
      const revoked = auth.signOut()
      quitting = true
      stopServer()
      // Closing the last window can quit Electron before the capture service has stopped.
      win?.hide()
      tray?.destroy()
      work.member = null
      const stopped = await Promise.allSettled([revoked, stopServices()])
      if (stopped.some((r) => r.status === 'rejected')) {
        await dialog.showMessageBox({ type: 'error', message: 'Daylens couldn’t finish signing out. Reopen Daylens and try again.' })
      } else if (update?.state === 'ready') {
        // It installs as Daylens ends, which a plain restart would get in the way of.
        await installUpdate(() => reopen())
        return { ok: true }
      }
      reopen()
    } else {
      if (work.member) return { ok: false, error: 'denied' }
      if (action.a === 'work_send' || action.a === 'work_browser') {
        signIns++
        clearTimeout(resumeTimer)
        delete work.error
        if (action.a === 'work_browser') {
          browserAttempt = new AbortController()
          const signal = AbortSignal.any([browserAttempt.signal, AbortSignal.timeout(5 * 60_000)])
          try {
            const member = await auth.browser((url) => shell.openExternal(url), signal)
            void auth.track('signed_in')
            if (!quitting) signedIn(member, Date.now())
            return { ok: true }
          } catch (err) {
            if (browserAttempt.signal.aborted) return { ok: false, error: 'cancelled' }
            throw err
          } finally {
            browserAttempt = undefined
            if (!quitting) {
              if (win?.isMinimized()) win.restore()
              win?.show()
              win?.focus()
            }
          }
        }
        void auth.track('code_requested')
        await auth.send(action.email)
        void auth.track('code_sent')
      } else {
        const member = await auth.verify(action.code)
        void auth.track('code_verified')
        void auth.track('signed_in')
        if (!quitting) signedIn(member, Date.now())
      }
    }
    return { ok: true }
  } catch (err) {
    if (action.a !== 'work_sign_out') void auth.track('sign_in_failed')
    return { ok: false, error: workError(err) }
  } finally {
    authorizing = false
  }
}

let askFirm: ReturnType<NonNullable<typeof auth>['firm']> | undefined

async function firmAction(path: string, body?: object): Promise<ActionResult> {
  if (!work?.member || !auth) return { ok: false, error: 'denied' }
  askFirm ??= auth.firm(work.member)
  try {
    const result = await askFirm.page(path, body)
    if (!path) followFirm(result as Firm)
    return { ok: true, result }
  } catch (err) {
    const error = workError(err)
    if (!path && error === 'missing') followFirm(null)
    if (error === 'denied' && verified) recheckWork()
    return { ok: false, error, ...(err instanceof WorkEmailError && err.message !== error && { message: err.message }) }
  }
}

/** Chat uses the AI the firm picked, from the next question on. It is kept, so Chat also works before the firm answers. */
function followFirm(firm: Firm | null): void {
  const firmAi = pickedAi(firm) ?? undefined
  const next = hostedFor(firm)
  if (firmAi === prefs.firmAi && next === hosted) return
  hosted = next
  if (firmAi !== prefs.firmAi) savePrefs({ firmAi })
  reader?.postMessage({ type: 'firm_ai', ai: firmAi, hosted })
}

/** One of Chat's calls to the firm's server. */
async function firmChat(body: string, signal: AbortSignal): Promise<Response> {
  if (!work?.member || !auth) return Response.json({ error: 'denied' }, { status: 401 })
  askFirm ??= auth.firm(work.member)
  try {
    const off = () => Response.json({ error: 'off' }, { status: 403 })
    const model = hosted
    if (!model || quitting || signal.aborted || JSON.parse(body)?.model !== model) return off()
    // Check with no conversation attached, including before sending results of a lookup.
    const latest = await askFirm.page('') as Firm
    if (quitting || signal.aborted || hosted !== model || !work.member) return off()
    followFirm(latest)
    if (hosted !== model) return off()
    return await askFirm.chat(body, signal)
  } catch (err) {
    if (workError(err) !== 'denied') throw err
    if (verified) recheckWork()
    return Response.json({ error: 'denied' }, { status: 401 })
  }
}

const ctx: Ctx = {
  work: workAction,
  firm: firmAction,
  weekDraft(weekStart, draft) {
    if (!work?.member || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return { ok: false, error: 'denied' }
    try {
      const file = keyStore(path.join(dataDir(), 'draft-' + weekStart), safeStorage)
      if (draft === undefined) return { ok: true, result: JSON.parse(file.load() ?? 'null') }
      if (draft === null) file.clear()
      else file.save(JSON.stringify(draft))
      return { ok: true }
    } catch {
      return { ok: false, error: 'storage' }
    }
  },
  retryBrowserHosts: setupBrowserHosts,
  capture,
  win: () => win,
  query,
  icon: iconAt,
  savePrefs,
  share: usage?.share,
  pushShell,
  sync: async () => await sync?.refresh() ?? false,
  quit: () => void quit(),
  switchApp,
  transferHistory,
  installEnterprise,
  cancelEnterpriseInstall,
  dim(on) {
    dimmed = on
    paint()
  },
  checkUpdate: () => updates?.check(),
  restartToUpdate: () => void restartToUpdate(),
  requests,
}

/** Asks the reader to end, so it stops the AI commands it started: ended by a signal, it would leave them running. */
async function stopReader(): Promise<void> {
  const child = reader
  reader = null
  if (!child?.pid) return void child?.kill()
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.postMessage({ type: 'quit' })
  await Promise.race([exited, wait(2000)])
  child.kill()
}

function stopServices() {
  cancelWorkClaude()
  return Promise.all([capture.stop(), stopReader(), stopClis()])
}

async function prepareToQuit(): Promise<void> {
  rememberWindow()
  quitting = true
  stopServer()
  clearPages()
  clearTimeout(resumeTimer)
  sync?.stop()
  if (app.isReady()) session.defaultSession.flushStorageData()
  await stopServices()
}

function canQuit(): boolean {
  if (quitting) return false
  return !savingWeek() || dialog.showMessageBoxSync({
    type: 'warning',
    message: 'Your firm hasn’t confirmed your timesheet yet.',
    detail: 'If you quit now, you could lose unsaved changes. Check My timesheet when you reopen Daylens.',
    buttons: ['Keep open', 'Quit anyway'],
    defaultId: 0, cancelId: 0,
  }) === 1
}

async function quit(): Promise<void> {
  if (!canQuit()) return
  await prepareToQuit()
  // Someone who came from personal Daylens and quits at sign-in goes back to it, so that something records again.
  const back = work && handOver.switched() && !started && handOver.mine() && !handOver.cancel() ? handOver.other() : null
  if (back) await openOther(back).catch((err) => log(`hand-over: ${err}`))
  exit()
}

function exit(): void {
  // Everything is saved. On a busy Mac app.exit() waits, sometimes for good, for Chromium's lowest-priority startup work.
  if (process.platform === 'darwin' && !BENCH) process.kill(process.pid, 'SIGKILL')
  app.exit(0)
}

const openOther = (to: string) => new Promise<void>((resolve, reject) => {
  if (to.endsWith('.app')) return void execFile('/usr/bin/open', [to], (err) => (err ? reject(err) : resolve()))
  spawn(to, { detached: true, stdio: 'ignore' }).once('error', reject).once('spawn', resolve).unref()
})

let switching = false
let transferToken: string | undefined
let transferring = false
async function transferHistory(action: Extract<Action, { a: 'transfer_history' }>): Promise<ActionResult> {
  const source = handOver.review()
  const selected = source && otherHistory(source)
  if (!selected || !started || (work && (!verified || !work.member || work.sync?.state === 'denied'))) return { ok: false, error: 'denied' }
  if (transferring || switching) return { ok: false, error: 'busy' }
  transferring = true
  try {
    if (action.step === 'preview') {
      const r = await capture.request({ op: 'history_preview', selected, transfer: true })
      transferToken = r.ok ? (r.result as { token: string }).token : undefined
      return r.ok ? { ok: true, result: r.result } : { ok: false, error: r.error ?? 'failed' }
    }
    const cancel = action.step === 'cancel'
    if (!cancel && (action.step !== 'import' || !transferToken || action.token !== transferToken)) return { ok: false, error: 'expired_history' }
    if (transferToken) {
      const r = await capture.request({ op: cancel ? 'history_cancel' : 'history_import', token: transferToken })
      transferToken = undefined
      if (!r.ok) return { ok: false, error: r.error ?? 'failed' }
      if (!cancel) sync?.refresh()
    }
    handOver.dismissReview()
    pushShell()
    return { ok: true }
  } finally {
    transferring = false
  }
}

async function switchApp(place: Place, review = false, waitMs?: number): Promise<ActionResult> {
  if (transferring || (review && (!started || (work && (!verified || !work.member || work.sync?.state === 'denied'))))) return { ok: false, error: 'denied' }
  const source = review ? work ? path.basename(dataDir()) : 'personal' : undefined
  if (quitting || switching || !handOver.other()) return { ok: false, error: 'missing' }
  if (handOver.waiting()) {
    await quit()
    return { ok: true }
  }
  if (started) savePrefs({ place })
  const from = win ? { ...win.getNormalBounds(), maximized: win.isMaximized() } : undefined
  switching = true
  if (!work) {
    const settings = await query<{ exclusions: Exclusion[] }>({ q: 'privacy' }).catch(() => null)
    const excluded = settings?.exclusions.map(({ match, value, label }) => ({ match, value, label }))
    if (!excluded || !handOver.carry({ appearance: prefs.appearance, openAtLogin: opensAtLogin() === true, excluded })) {
      switching = false
      if (waitMs) { installState = { failed: 'failed' }; pushShell() }
      return { ok: false, error: 'failed' }
    }
    const moved = await handOver.leave(from, openOther, waitMs, () => win?.hide(), source)
    if (quitting) return { ok: false, error: 'busy' }
    if (moved) {
      await prepareToQuit()
      exit()
    } else {
      switching = false
      installState = {}
      handOver.discardCarry()
      const cancelled = handOver.cancelled()
      await handOver.arrive(false)
      handOver.watch(() => void quit())
      if (win) { win.show(); win.focus() }
      else showToday()
      pushShell()
      if (waitMs && !cancelled) await dialog.showMessageBox({ type: 'error', message: 'Daylens Enterprise didn’t open.', detail: 'Try opening it from your applications.' })
      return cancelled ? { ok: true } : { ok: false, error: 'missing' }
    }
    return { ok: true }
  }
  await prepareToQuit()
  if (await handOver.leave(from, openOther, waitMs, undefined, source)) exit()
  else {
    // The other never came, so this one opens again.
    reopen()
  }
  return { ok: true }
}

async function installEnterprise(place: Place): Promise<ActionResult> {
  if (!enterprise || quitting || installState.step) return { ok: false, error: 'busy' }
  const show = (next: typeof installState) => {
    installState = next
    pushShell()
  }
  const fail = (why: InstallFailure): ActionResult => {
    show({ failed: why })
    return { ok: false, error: why }
  }
  show({ step: { step: 'download', percent: 0 } })
  const result = await enterprise.install((step) => show({ step }))
  if ('failed' in result) {
    if (result.failed !== 'cancelled') return fail(result.failed)
    show({})
    return { ok: false, error: 'cancelled' }
  }
  if (!handOver.found(result.app)) return fail('failed')
  // A new app's first launch is checked by the system and can take a while.
  return switchApp(place, true, 120_000)
}

function cancelEnterpriseInstall(): void {
  if (installState.step) return enterprise?.cancel()
  installState = {}
  pushShell()
}

async function restartToUpdate(): Promise<void> {
  if (update?.state !== 'ready') return
  if (capture.importingHistory) {
    void dialog.showMessageBox({ type: 'info', message: 'Daylens is still bringing over your earlier history.', detail: 'Restart to update once it has finished.' })
    return
  }
  if (!canQuit()) return
  await prepareToQuit()
  await installUpdate((err) => {
    log(`update install failed ${err.message}`)
    reportUpdate('install')
    quitting = false
    updates?.installFailed()
    resumeClis()
    if (started) startRecording()
    if (loadedWindow && !loadedWindow.isDestroyed()) connectWindow(loadedWindow)
    void dialog.showMessageBox({ type: 'error', message: 'Daylens couldn’t install the update.', detail: 'Daylens will try again later.' })
  })
}

function watchFailures(report?: (failure: Failure, reason?: string) => Promise<unknown>) {
  if (!report) return
  // This monitor leaves Node's normal exception handling intact. A dying process may not finish its request.
  process.on('uncaughtExceptionMonitor', () => { void report('MainException') })
  ipcMain.on('renderer-error', (event) => {
    if (!quitting && event.sender === win?.webContents && event.senderFrame === event.sender.mainFrame) void report('RendererException')
  })
  app.on('render-process-gone', (_event, _contents, { reason }) => {
    if (!quitting) void report('RendererExit', reason)
  })
  app.on('child-process-gone', (_event, { type, name, reason }) => {
    if (quitting) return
    const source = type === 'GPU' ? 'GpuExit' : name === 'Daylens Capture' ? 'CaptureExit' : name === 'Daylens Reader' ? 'ReaderExit' : 'UtilityExit'
    void report(source, reason)
  })
  app.on('web-contents-created', (_event, contents) => {
    contents.on('preload-error', () => { void report('PreloadFailed') })
  })
  capture.on('helper_stopped', () => {
    if (!quitting) void report('HelperStopped')
  })
}

app.on('second-instance', () => showToday())
app.on('activate', () => showToday())
app.on('before-quit', (e) => {
  if (quitting) return
  e.preventDefault()
  void quit()
})

app.whenReady().then(async () => {
  if (!await handOver.arrive(app.isPackaged && openedAtLogin())) return app.exit(0)
  if (quitting) return
  arrived = true
  handOver.watch(() => void quit())
  // Chromium can download a dictionary even when spelling is disabled in every window.
  session.defaultSession.setSpellCheckerLanguages([])
  nativeTheme.themeSource = prefs.appearance
  clearPages()
  protocol.handle('daylens-icon', async (req) => {
    if (work && !work.member) return new Response(null, { status: 404 })
    const url = new URL(req.url)
    const icon = await iconAt(url)
    // A site's is never cached: a deleted site's icon must not outlive it, and one found later must show.
    return icon ? new Response(icon.bytes, { headers: { 'content-type': icon.type, 'access-control-allow-origin': '*', 'cache-control': work || url.host === 'site' ? 'no-store' : 'max-age=86400' } }) : new Response(null, { status: 404 })
  })
  ipcMain.handle('action', (_event, a: Action) => {
    if (quitting || typeof a?.a !== 'string' || (work && !started && !a.a.startsWith('work_') && a.a !== 'switch_app')) return { ok: false, error: 'denied' }
    // A firm's people sign in to the AI it picked, and set up no other.
    const signsIn = (a.a === 'ai_login' || a.a === 'ai_login_cancel') && !!prefs.firmAi && a.provider === prefs.firmAi
    if (work && ((a.a.startsWith('ai_') && !signsIn) || ['assistant_apps', 'assistant_connect', 'assistant_test', 'assistant_copy_setup'].includes(a.a))) return { ok: false, error: 'denied' }
    return act(ctx, a).catch((err: unknown): ActionResult => ({ ok: false, error: err instanceof Error ? err.message : 'failed' }))
  })
  ipcMain.handle('shell', () => shellState())
  setAppMenu()
  const interactive = !(app.isPackaged && openedAtLogin())
  if (work) {
    try {
      auth = openWorkEmail()
    } catch (error) {
      work.error = error instanceof DashboardConfigurationError ? 'local-dashboard' : 'configuration'
      if (!win) win = createWindow()
      else pushShell()
      return
    }
    reportWork = crashReporter(auth.sentryDsn, app.getVersion())
    watchFailures(reportWork)
    // Their day is on this computer, so it opens and records at once, and the server is asked behind it.
    const known = auth.saved()
    if (known) {
      signedIn(known, undefined, true)
      hadBefore()
    } else void countInstall()
    if (!known) work.error = ['removed', 'denied'].find((reason) => process.argv.includes(ENDED + reason))
    if (interactive && !win) win = createWindow()
    void resumeWork()
  } else {
    watchFailures(usage?.report)
    startServices()
    if (interactive && !win) win = createWindow()
  }
})

async function beginWork(): Promise<boolean> {
  if (handOver.waiting() && !await handOver.ready()) return false
  if (quitting) return false
  if (!started) startServices()
  return true
}

function startRecording(): void {
  capture.start()
  // In a firm's Daylens no AI writes the hours.
  startAi(work ? 'none' : prefs.aiProvider, () => {
    configureReader()
    configureHours()
  })
  startReader()
}

/** `saved`: the server hasn't been asked yet whether this is still so. */
function signedIn(member: WorkMember, from?: number, saved = false): void {
  if (!work || work.member) return
  checked = verified = !saved
  hosted = null
  askFirm = undefined
  selectWorkMember(member)
  work.member = member
  delete work.error
  prefs = loadPrefs()
  const agreed = prefs.sawFirm || prefs.onboarded
  if (from && agreed) {
    try {
      savePrefs({ recordFrom: from })
    } catch (err) {
      log(`Saving the start of recording failed: ${err}`) // It still holds for this run.
    }
  }
  nativeTheme.themeSource = prefs.appearance
  paint()
  watchUpdates()
  // Pressing Start Daylens holds even if the app closed before setup was finished.
  if (agreed) void beginWork().then((ok) => {
    if (!ok && !quitting) void dialog.showMessageBox({ type: 'error', message: 'Daylens couldn’t start recording.', detail: 'Open Daylens Enterprise again to try again.' })
  })
  if (prefs.onboarded) return
  if (win) pushShell()
  else win = createWindow()
}

const FIRST_HOUR = 60 * 60_000
let nextHourCheck = 0
/** Counts the moment an hour of someone's work is first here: the first sign that Daylens works for them. */
async function watchFirstHour(): Promise<void> {
  if (Date.now() < nextHourCheck || (work ? !auth?.analytics || prefs.firstHour : !usage?.awaitsFirstHour())) return
  nextHourCheck = Date.now() + 5 * 60_000
  const day = await query<DayView>({ q: 'day', date: new Date().toLocaleDateString('en-CA') }).catch(() => null)
  if (!day || day.total_ms < FIRST_HOUR) return
  if (!work) usage?.reached('first_hour_recorded')
  // Offline, it is tried again.
  else if (await auth?.track('first_hour_recorded')) savePrefs({ firstHour: true })
}

const installCounted = () => path.join(app.getPath('userData'), 'installed')

function rememberInstall(): void {
  try {
    writeFileSync(installCounted(), '')
  } catch (err) {
    log(`Remembering the install failed: ${err}`)
  }
}

/** Once on this computer, before anyone has signed in. */
async function countInstall(): Promise<void> {
  if (auth?.analytics && !existsSync(installCounted()) && await auth.track('installed')) rememberInstall()
}

/** Someone signed in since before installs were counted isn't a new one, and had their first hour long ago. */
function hadBefore(): void {
  if (existsSync(installCounted())) return
  rememberInstall()
  savePrefs({ firstHour: true })
}

function watchUpdates(): void {
  updates = startUpdates({
    log,
    onView: (view) => {
      if (quitting) return
      update = view
      pushShell()
    },
    onFailed: (stage) => reportOnline('UpdateFailed', stage),
    ...(work && { latest: async () => work.member && auth && work.sync?.state !== 'denied' ? auth.latest(work.member) : null }),
  })
  if (updates) update = { state: 'idle' }
}

function startServices(): void {
  started = true
  capture.on('state', () => {
    pushShell()
    configureHours()
  })
  capture.on('ai_unavailable', (provider, reason, revision) => {
    aiUnavailable(provider, reason, revision)
    reportOnline('AiFailed', reason)
  })
  capture.on('carry_failed', () => void dialog.showMessageBox({ type: 'warning', message: 'Daylens is paused.', detail: 'Your excluded apps and sites couldn’t be brought over from personal Daylens. Add them under Never record in Settings, then resume.' }))
  capture.on('privacy_import_failed', async () => {
    const { response } = await dialog.showMessageBox({
      type: 'warning', message: 'Recording is off.', detail: REVIEW_EXCLUSIONS,
      buttons: ['Review exclusions', 'Keep off'], defaultId: 1, cancelId: 1,
    })
    if (response !== 0 || quitting || capture.state !== 'failed') return
    capture.start(true)
    showAndNavigate('settings')
  })
  capture.once('history_import_partial', (count: number) => {
    void dialog.showMessageBox({ type: 'warning', message: 'Some earlier activity couldn’t be restored.', detail: `Damaged records: ${count}. Your old files are still there.` })
  })
  capture.once('history_import_failed', () => {
    void dialog.showMessageBox({ type: 'error', message: 'Daylens couldn’t bring over your earlier history.', detail: 'Your old files are still there. Daylens will try again next time you open it.' })
  })
  capture.on('ai_key_needed', keyNeeded)
  capture.on('helper', pushShell)
  capture.on('activity', () => {
    reader?.postMessage({ type: 'activity' })
    usage?.recorded()
    void watchFirstHour()
  })
  // First, so nothing below can hold up recording.
  startRecording()
  powerMonitor.on('resume', refreshPause)
  if (work) powerMonitor.on('resume', () => sync?.refresh())
  // Requests filed while Daylens was closed: those still in time run or show, the rest expire.
  void requests.refresh()
  // A signed-out document may already have finished loading while resources are still in flight.
  if (loadedWindow) connectWindow(loadedWindow)
  void setupBrowserHosts()
  if (!BENCH) {
    tray = createTray({
      now: async () => {
        const day = await query<DayView>({ q: 'day', date: new Date().toLocaleDateString('en-CA') })
        const h = day.hours.at(-1)
        const paused = await currentPause()
        const names = h ? h.title ?? h.facts.apps.slice(0, 3).map((x) => x.name).join(' · ') : ''
        const title = h ? `${hourLabel(h.start_ms)}${names ? ` · ${names}` : ''}` : 'Daylens'
        const summary = paused ? (paused.until_ms ? `Paused until ${clockLabel(paused.until_ms)}` : 'Paused until you resume') : ''
        const asking = (await query<AssistantRequest[]>({ q: 'assistant_requests' }).catch(() => [])).filter((r) => r.state === 'pending' && !runsWithoutAsking(r.change)).length
        return { title, summary, paused, asking }
      },
      pause: async (until) => (await act(ctx, { a: 'pause', until })).ok,
      resume: async () => (await act(ctx, { a: 'resume' })).ok,
      deleteLastTenMinutes: async () => (await act(ctx, { a: 'delete', what: { kind: 'last', ms: 10 * 60_000 } })).ok,
      openToday: showToday,
      openSearch: () => showSearch(),
      update: () => update?.state === 'ready',
      restartToUpdate: () => void restartToUpdate(),
      quit: () => void quit(),
    })
    // The tray end-to-end test opens this menu; a release build never exposes it.
    if (TEST_BUILD || !app.isPackaged) (globalThis as { daylensTray?: Tray }).daylensTray = tray
    if (mode === 'personal') watchUpdates()
  }
}
