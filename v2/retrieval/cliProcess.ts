import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'

export function stopCli(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    return
  }
  if (child.exitCode !== null || child.signalCode !== null) return
  const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
  const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  killer.once('error', () => child.kill())
  killer.once('exit', (code) => { if (code) child.kill() })
}
