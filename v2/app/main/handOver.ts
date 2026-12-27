// Personal Daylens and Daylens Enterprise on one computer. Only the one opened last runs, so only it records, and each
// keeps its own record. They find each other through a folder of their own, which holds where each app is, which one is
// open and where its window was, and nothing from either record.
import { existsSync, mkdirSync, readFileSync, renameSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

export type Edition = 'personal' | 'enterprise'
export interface Bounds { x: number; y: number; width: number; height: number; maximized?: boolean }

interface State {
  // The one that should be running. `pid` is 0 while it is being opened by the other.
  open: Edition
  pid: number
  at: number
  // The last one to have recorded.
  recorded?: Edition
  // Where the window it takes over from was.
  bounds?: Bounds
  shown?: boolean
}

const FILES: Record<Edition, RegExp> = { personal: /^Daylens(\.app|\.exe)?$/, enterprise: /^Daylens Enterprise(\.app|\.exe)?$/ }

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** `dir` null: this Daylens never shares the computer, as when it runs from source. */
export function createHandOver({ dir, me, self, alive = isAlive, log = () => {}, loginMs = 15_000, quitMs = 10_000, openMs = 15_000 }: { dir: string | null; me: Edition; self: string; alive?: (pid: number) => boolean; log?: (line: string) => void; loginMs?: number; quitMs?: number; openMs?: number }) {
  const them: Edition = me === 'personal' ? 'enterprise' : 'personal'
  const file = dir && path.join(dir, 'open.json')
  let came = false
  let bounds: Bounds | undefined
  let switched = false

  function read<T>(name: string): T | null {
    try {
      return JSON.parse(readFileSync(path.join(dir!, name), 'utf8')) as T
    } catch {
      return null
    }
  }
  // Written beside and renamed, so the other never reads half of it.
  function write(name: string, value: object): void {
    if (!dir) return
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const part = path.join(dir, `${name}.${process.pid}`)
      writeFileSync(part, JSON.stringify(value), { mode: 0o600 })
      renameSync(part, path.join(dir, name))
    } catch (err) {
      log(`hand-over: ${name} wasn't saved: ${err}`)
    }
  }
  const state = () => (dir ? read<State>('open.json') : null)
  // A process number from before this computer started says nothing about what runs now.
  const running = (s: State | null) => s?.open === them && s.pid > 0 && s.at > Date.now() - os.uptime() * 1000 && alive(s.pid)

  /** Where the other app is, once it has been opened here and while it is still there. */
  function other(): string | null {
    const at = dir ? read<{ path?: unknown }>(`${them}.json`)?.path : null
    return typeof at === 'string' && path.isAbsolute(at) && FILES[them].test(path.basename(at)) && existsSync(at) ? at : null
  }

  return {
    other,
    /** The other was the last to record, so what happened until now belongs to its record and not to this one. */
    came: () => came,
    bounds: () => bounds,
    /** The person switched here from the other. */
    switched: () => switched,

    /** Takes over from the other and waits until it has stopped. False when both open at login and the other was the one in use. */
    async arrive(atLogin: boolean): Promise<boolean> {
      if (!dir) return true
      write(`${me}.json`, { path: self })
      if (atLogin && state()?.open === them && other())
        for (const until = Date.now() + loginMs; Date.now() < until; await wait(250)) if (running(state())) return false
      const was = state()
      came = was?.recorded === them
      switched = was?.open === me && was.pid === 0 && !!was.bounds
      if (switched) bounds = was!.bounds
      write('open.json', { open: me, pid: process.pid, at: Date.now(), recorded: was?.recorded } satisfies State)
      if (running(was)) for (const until = Date.now() + quitMs; alive(was!.pid) && Date.now() < until; await wait(100));
      return true
    },

    /** This one is about to record. */
    recording(): void {
      const now = state()
      if (now?.open === me) write('open.json', { ...now, recorded: me })
    },

    shown(): void {
      const now = state()
      if (now?.open === me && !now.shown) write('open.json', { ...now, shown: true })
    },

    /** `asked` runs once the other has been opened. */
    watch(asked: () => void): void {
      if (file) watchFile(file, { interval: 500 }, () => state()?.open === them && asked())
    },

    /** Opens the other, once this one has stopped recording. False when it never came. */
    async leave(from: Bounds | undefined, open: (at: string) => Promise<void>): Promise<boolean> {
      const at = other()
      if (!at) return false
      if (file) unwatchFile(file)
      write('open.json', { open: them, pid: 0, at: Date.now(), recorded: state()?.recorded, bounds: from } satisfies State)
      try {
        await open(at)
      } catch (err) {
        log(`hand-over: ${err}`)
        return false
      }
      for (const until = Date.now() + openMs; Date.now() < until; await wait(100)) {
        const now = state()
        if (now?.open === them && now.shown) return true
      }
      // Open but slow to show its window, it still has the computer.
      return running(state())
    },
  }
}
