// Launch at login. Only macOS says that an app was opened at login, so on Windows Daylens's startup entry says it.
import { app } from 'electron'

const AT_LOGIN = '--at-login'
const WINDOWS = process.platform === 'win32'

// 'approval': macOS has Daylens as a login item but switched off in System Settings, where only the person can allow it.
export function opensAtLogin(): boolean | 'approval' {
  const s = app.getLoginItemSettings()
  // On Windows openAtLogin misses an entry turned off in Task Manager, and one an earlier version wrote without AT_LOGIN.
  if (WINDOWS) return s.executableWillLaunchAtLogin
  return s.status === 'requires-approval' ? 'approval' : s.openAtLogin
}

export function setOpensAtLogin(on: boolean): void {
  if (app.getName().endsWith('TEST')) return
  app.setLoginItemSettings({ openAtLogin: on, ...(WINDOWS && { args: [AT_LOGIN] }) })
}

export function openedAtLogin(): boolean {
  return WINDOWS ? process.argv.includes(AT_LOGIN) : app.getLoginItemSettings().wasOpenedAtLogin
}
