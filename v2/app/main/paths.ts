import { app } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { enterprise } from '../package/windowsEnterprise.ts'
import type { WorkMember } from '../shared/onboarding.ts'
import { helperPath } from './helperPath.ts'

// From source this is v2/; packaged it is the compiled copy of v2/ inside app.asar, laid out the same way.
const V2 = path.resolve(import.meta.dirname, '..', '..')
const EXT = path.extname(import.meta.filename)
const HELPERS = path.join(process.resourcesPath, '..', 'Helpers')
// On a Mac, Enterprise carries a recorder with its own name and ID, so each app has its own Accessibility access.
const OWN = existsSync(path.join(HELPERS, `${enterprise.productName}.app`))
const PRODUCT = OWN ? enterprise.productName : 'Daylens'
export const HELPER_ID = OWN ? enterprise.helperId : 'com.daylens.desktop.capture'
const HELPER_APP = path.join(HELPERS, `${PRODUCT}.app`)
export const PACKAGED_HELPER = path.join(HELPER_APP, 'Contents', 'MacOS', 'daylens-capture-macos')
export const MOVE_FIRST = /\/AppTranslocation\/|^\/Volumes\//.test(process.execPath) ? `Move ${PRODUCT} to Applications, open it from there, then connect.` : null

// Installed from the Microsoft Store: Windows, not Daylens, owns launch at login, and the install folder moves with
// every update.
export const STORE = process.windowsStore

// Packaged builds keep their data apart from runs from source, so the two never contend for one database.
const DATA_NAME = app.isPackaged ? 'Daylens V2' : 'Daylens V2 Dev'

// Undefined uses the personal path. Null keeps the work record inaccessible until verification.
let memberDir: string | null | undefined
export function selectWorkMember(member: WorkMember | null): void {
  if (!member) {
    memberDir = null
    return
  }
  const folder = createHash('sha256').update(JSON.stringify([member.orgId, member.memberId])).digest('hex')
  memberDir = path.join(app.getPath('userData'), 'members', folder)
}

// The same folder capture/store.ts's defaultDataDir picks for runs from source; repeated here so the shell never loads
// the database driver.
export function dataDir(): string {
  if (memberDir === null) throw new Error('denied')
  if (memberDir) return memberDir
  return personalData()
}

function personalData(): string {
  if (process.env.DAYLENS_V2_DATA_DIR) return process.env.DAYLENS_V2_DATA_DIR
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', DATA_NAME)
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), DATA_NAME)
  return path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'), DATA_NAME.toLowerCase().replaceAll(' ', '-'))
}

// Resolve only the two local record layouts. The renderer never chooses a source path.
export function otherHistory(source: string): string | undefined {
  if (memberDir) return source === 'personal' ? personalData() : undefined
  if (memberDir === null || !/^[a-f0-9]{64}$/.test(source)) return
  const shell = process.env.DAYLENS_SHELL_DIR
  return path.join(shell ? path.join(shell, 'Enterprise') : path.join(appData(), paths.shellName + ' Enterprise'), 'members', source)
}

// Electron's appData ignores HOME on macOS; this follows it, as dataDir() does, so a launch with another HOME keeps its
// shell folder there and reads V1's settings from there. For a person HOME is their home, and the two are the same.
export function appData(): string {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support')
  if (process.platform === 'win32') return process.env.APPDATA ?? app.getPath('appData')
  return app.getPath('appData')
}

export const paths = {
  shellName: `${DATA_NAME} Shell`,
  service: path.join(V2, 'capture', `service${EXT}`),
  mcpServer: path.join(V2, 'mcp', `main${EXT}`),
  reader: path.join(V2, 'app', 'reader', `main${EXT}`),
  preload: path.join(V2, 'app', 'preload', 'preload.cjs'),
  renderer: path.join(V2, 'app', 'renderer', 'dist', 'index.html'),
  helper: process.env.DAYLENS_HELPER ?? helperPath(process.platform, app.isPackaged, V2, process.resourcesPath, PRODUCT),
  // The GNOME Shell extension and KWin script that show the helper the window in front under Wayland.
  linuxDesktop: app.isPackaged ? path.join(process.resourcesPath, 'desktop') : path.join(V2, 'native', 'linux', 'desktop'),
  helperArgs: JSON.parse(process.env.DAYLENS_HELPER_ARGS ?? '[]') as string[],
  // What onboarding's drag tile hands to System Settings › Accessibility.
  helperDrag: process.env.DAYLENS_HELPER ?? (app.isPackaged ? HELPER_APP : path.join(V2, 'native', 'macos', '.build', 'release', 'daylens-capture-macos')),
  trayIcon: app.isPackaged ? path.join(process.resourcesPath, 'trayTemplate.png') : path.join(V2, '..', 'build', 'trayTemplate.png'),
  appIcon: app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(V2, '..', 'build', 'icon.png'),
  smallIcon: app.isPackaged ? path.join(process.resourcesPath, 'icon-small.png') : path.join(V2, '..', 'build', 'icon-small.png'),
  prefs: () => path.join(memberDir ?? app.getPath('userData'), 'shell.json'),
}
