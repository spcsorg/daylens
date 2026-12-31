// Personal Daylens and Daylens Enterprise on one computer. Only the one opened last runs, and each keeps its own record.
// They find each other through a folder of their own, which holds where each app is, which one is open and where its
// window was, and nothing from either record. That only one records is kept by the recorders (capture/turn.ts).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unwatchFile, watch, watchFile, writeFileSync, type FSWatcher } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { otherThan, type Edition } from '../shared/edition.ts'

export interface Bounds { x: number; y: number; width: number; height: number; maximized?: boolean }

interface State {
  // The one that should be running. `pid` is 0 while it is being opened by the other.
  open: Edition
  pid: number
  at: number
  // Where the window it takes over from was.
  bounds?: Bounds
  shown?: boolean
  previous?: number
  waiting?: boolean
  cancelled?: boolean
  review?: string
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
export function createHandOver({ dir, me, self, alive = isAlive, log = () => {}, loginMs = 15_000, quitMs = 10_000, openMs = 30_000 }: { dir: string | null; me: Edition; self: string; alive?: (pid: number) => boolean; log?: (line: string) => void; loginMs?: number; quitMs?: number; openMs?: number }) {
  const them = otherThan(me)
  const file = dir && path.join(dir, 'open.json')
  let bounds: Bounds | undefined
  let switched = false
  let review: string | undefined
  let previous: number | undefined
  let stopWatching: (() => void) | undefined

  function read<T>(name: string): T | null {
    try {
      return JSON.parse(readFileSync(path.join(dir!, name), 'utf8')) as T
    } catch {
      return null
    }
  }
  // Written beside and renamed, so the other never reads half of it.
  function write(name: string, value: object): boolean {
    if (!dir) return false
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const part = path.join(dir, `${name}.${process.pid}`)
      writeFileSync(part, JSON.stringify(value), { mode: 0o600 })
      renameSync(part, path.join(dir, name))
      return true
    } catch (err) {
      log(`hand-over: ${name} wasn't saved: ${err}`)
      return false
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
    /** Where the other app now is, when this one installed it and it has never been opened. */
    found: (at: string) => write(`${them}.json`, { path: at }),
    bounds: () => bounds,
    /** Whether this one is still the one that should be running. */
    mine: () => state()?.open === me,
    /** Settings this one leaves for the other to take up. */
    carry: (value: object) => write('carry.json', value),
    discardCarry() {
      if (!dir) return
      try { rmSync(path.join(dir, 'carry.json'), { force: true }) }
      catch (err) { log(`hand-over: couldn't clear the pending settings: ${err}`) }
    },
    carried<T>(): T | null {
      return dir ? read<T>('carry.json') : null
    },
    /** The person switched here from the other. */
    switched: () => switched,
    review: () => review,
    dismissReview: () => { review = undefined },

    /** Takes over from the other and waits until it has stopped. False when both open at login and the other was the one in use. */
    async arrive(atLogin: boolean): Promise<boolean> {
      if (!dir) return true
      write(`${me}.json`, { path: self })
      if (atLogin && state()?.open === them && other())
        for (const until = Date.now() + loginMs; Date.now() < until; await wait(250)) if (running(state())) return false
      const was = state()
      switched = was?.open === me && was.pid === 0 && !!was.bounds
      if (switched) bounds = was!.bounds
      const source = was?.review
      review = switched && !atLogin && was && was.at <= Date.now() + 1000 && was.at > Date.now() - 300_000 &&
        typeof source === 'string' && (me === 'enterprise' ? source === 'personal' : /^[a-f0-9]{64}$/.test(source)) ? source : undefined
      previous = me === 'enterprise' && was?.open === me && was.pid === 0 ? was.previous : undefined
      if (!write('open.json', { open: me, pid: process.pid, at: Date.now(), waiting: !!previous } satisfies State)) return !previous
      if (running(was)) for (const until = Date.now() + quitMs; alive(was!.pid) && Date.now() < until; await wait(100));
      return true
    },

    /** Personal continues recording until the person starts Enterprise, even through a long sign-in. */
    waiting: () => !!previous,
    cancel(): boolean {
      const now = state()
      return !!previous && alive(previous) && now?.open === me && now.pid === process.pid && write('open.json', { ...now, cancelled: true })
    },
    cancelled: () => !!state()?.cancelled,
    async ready(): Promise<boolean> {
      if (!previous) return true
      const now = state()
      if (now?.open !== me || now.pid !== process.pid || !write('open.json', { ...now, waiting: false })) return false
      const pid = previous
      for (const until = Date.now() + quitMs; alive(pid) && Date.now() < until; await wait(50));
      previous = undefined
      return !alive(pid) && state()?.open === me
    },

    shown(): void {
      const now = state()
      if (now?.open === me && !now.shown) write('open.json', { ...now, shown: true })
    },

    /** `asked` runs once the other has been opened. */
    watch(asked: () => void): void {
      if (!file || !dir) return
      stopWatching?.()
      let changes: FSWatcher | undefined
      let last: State | undefined
      const look = () => {
        if (stopWatching !== stop) return
        const next = state()
        if (next?.open !== them || (last?.at === next.at && last?.pid === next.pid)) return
        last = next
        asked()
      }
      const stop = () => {
        changes?.close()
        unwatchFile(file, look)
        stopWatching = undefined
      }
      stopWatching = stop
      // Watch the rename too: the first asynchronous file sample can already include the switch.
      const failed = (err: unknown) => log(`hand-over: watching the file alone: ${err}`)
      try {
        changes = watch(dir, { persistent: false }, look)
        changes.on('error', failed)
      } catch (err) {
        failed(err)
      }
      watchFile(file, { interval: 500, persistent: false }, look)
      // The other may have opened since this one arrived.
      look()
    },

    /** When personal opens Enterprise it keeps recording until Enterprise is ready. */
    async leave(from: Bounds | undefined, open: (at: string) => Promise<void>, waitMs = openMs, onWaiting?: () => void, review?: string): Promise<boolean> {
      const at = other()
      if (!at) return false
      stopWatching?.()
      if (!write('open.json', { open: them, pid: 0, at: Date.now(), bounds: from, review, previous: onWaiting ? process.pid : undefined } satisfies State)) return false
      try {
        await open(at)
      } catch (err) {
        log(`hand-over: ${err}`)
        return false
      }
      let waiting = false
      for (const until = Date.now() + waitMs; waiting || Date.now() < until; await wait(100)) {
        const now = state()
        if (now?.cancelled || (waiting && !running(now))) return false
        if (!now?.shown || !running(now)) continue
        if (!now?.waiting) return true
        if (!waiting) onWaiting?.()
        waiting = true
      }
      // Never opened, gone again, or stuck without a window: this one comes back, and one still starting then closes.
      return false
    },
  }
}
