import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const running = new Set<ChildProcess>()
let stopping = false

export function resumeClis(): void {
  stopping = false
}

/** Remembers a command until it has ended: it leads a process group of its own, so it would outlive Daylens. */
export function track<T extends ChildProcess>(child: T): T {
  if (child.pid) {
    running.add(child)
    child.once('close', () => running.delete(child))
    if (stopping) stopCli(child)
  }
  return child
}

/** For a process about to end: stops every command it started, and any it starts from now on, and waits until they are gone, for a second at most so quitting never hangs. */
export async function stopClis(): Promise<void> {
  stopping = true
  const late = Date.now() + 1000
  while (running.size && Date.now() < late) {
    const gone = [...running].map((child) => new Promise((resolve) => child.once('close', resolve)))
    for (const child of running) stopCli(child)
    await Promise.race([Promise.all(gone), wait(late - Date.now())])
  }
}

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
