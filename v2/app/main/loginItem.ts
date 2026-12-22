// Launch at login. Only macOS says that an app was opened at login, so on Windows Daylens's startup entry says it.
import { app } from 'electron'

const AT_LOGIN = '--at-login'
const WINDOWS = process.platform === 'win32'
const ENTRY = WINDOWS ? { args: [AT_LOGIN] } : {}

export function opensAtLogin(): boolean {
  const s = app.getLoginItemSettings(ENTRY)
  // The entry stays when it is turned off in Task Manager or Windows Settings; the second value says it won't run.
  return s.openAtLogin && (!WINDOWS || s.executableWillLaunchAtLogin)
}

export function setOpensAtLogin(on: boolean): void {
  app.setLoginItemSettings({ openAtLogin: on, ...ENTRY })
}

export function openedAtLogin(): boolean {
  return WINDOWS ? process.argv.includes(AT_LOGIN) : app.getLoginItemSettings().wasOpenedAtLogin
}
