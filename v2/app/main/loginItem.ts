// Launch at login. Only macOS says that an app was opened at login, so on Windows Daylens's startup entry says it.
import { app } from 'electron'

const AT_LOGIN = '--at-login'
const WINDOWS = process.platform === 'win32'

export function opensAtLogin(): boolean {
  const s = app.getLoginItemSettings()
  // On Windows openAtLogin misses an entry turned off in Task Manager, and one an earlier version wrote without AT_LOGIN.
  return WINDOWS ? s.executableWillLaunchAtLogin : s.openAtLogin
}

export function setOpensAtLogin(on: boolean): void {
  app.setLoginItemSettings({ openAtLogin: on, ...(WINDOWS && { args: [AT_LOGIN] }) })
}

export function openedAtLogin(): boolean {
  return WINDOWS ? process.argv.includes(AT_LOGIN) : app.getLoginItemSettings().wasOpenedAtLogin
}
