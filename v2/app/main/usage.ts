// What personal Daylens shares while "Share crash reports and usage" is on: fixed names, the version and the system. No
// ID ties one event to the next, so the milestones already counted are remembered here, on this computer.
import { crashReporter, type Failure } from '../shared/crashReports.ts'
import { productEvents, type Project } from '../shared/productEvents.ts'
import type { Prefs } from './prefs.ts'

const MILESTONES = ['installed', 'setup_finished', 'first_hour_recorded', 'first_day_recorded', 'first_chat_answered'] as const
type Milestone = typeof MILESTONES[number]
interface Waiting {
  event: Milestone | 'active_day' | 'updated'
  at: number
  from?: string
}
export interface UsageLog {
  version: string
  // The last day counted as active.
  day?: string
  done: Milestone[]
  waiting: Waiting[]
  // The failures whose reports arrived on `day`, kept so a restart doesn't report them again.
  failed?: { day: string; keys: string[] }
}
export interface UsageDestination {
  analytics?: Project
  sentryDsn?: string
}

const RETRY_MS = 15 * 60_000
const CRASHES: Failure[] = ['MainException', 'RendererExit', 'PreloadFailed', 'GpuExit', 'ReaderExit', 'CaptureExit', 'UtilityExit']

export function shareUsage(o: {
  version: string
  os: string
  // Read once, when there is first something to send.
  destination: () => UsageDestination | undefined
  prefs: () => Prefs
  save: (next: Partial<Prefs>) => void
  firstDay: () => Promise<string | null>
}) {
  let destination: UsageDestination | undefined
  let reporter: ReturnType<typeof crashReporter>
  let sending = false
  let nextTick = 0
  const tried = new Set<string>()

  const on = () => o.prefs().sharing === true
  const to = () => (destination ??= o.destination() ?? {})
  const send = (event: Waiting['event'] | 'crashed' | 'update_failed', from?: string, at?: number) =>
    productEvents('personal', to().analytics, { version: o.version, os: o.os, from, at })(event)

  function change(next: Partial<UsageLog>): void {
    try {
      o.save({ usage: { ...o.prefs().usage!, ...next } })
    } catch {
      // Counting must never interrupt recording, on a full disk or otherwise.
    }
  }

  // One at a time, in order; what doesn't arrive waits for the next try.
  async function flush(): Promise<void> {
    if (sending) return
    sending = true
    try {
      while (on()) {
        const first = o.prefs().usage!.waiting[0]
        if (!first) return
        // A build that has nowhere to send drops it.
        if (to().analytics && !(await send(first.event, first.from, first.at))) {
          nextTick = Math.min(nextTick, Date.now() + RETRY_MS)
          return
        }
        change({ waiting: o.prefs().usage!.waiting.filter((w) => w !== first) })
      }
    } finally {
      sending = false
    }
  }

  function wait(w: Waiting): void {
    if (on()) change({ waiting: [...o.prefs().usage!.waiting, w] })
  }

  function reached(milestone: Milestone): void {
    const { usage } = o.prefs()
    if (!usage || usage.done.includes(milestone)) return
    change({ done: [...usage.done, milestone] })
    wait({ event: milestone, at: Date.now() })
    void flush()
  }

  return {
    reached,

    /** Whether its first hour is still to come. Someone past a first day before this was counted had it long ago. */
    awaitsFirstHour(): boolean {
      const done = o.prefs().usage?.done
      return !!done && on() && !done.includes('first_hour_recorded') && !done.includes('first_day_recorded')
    },

    share(sharing: boolean): void {
      const { usage, onboarded } = o.prefs()
      // Someone who already had Daylens isn't a new install.
      const log = usage ?? { done: onboarded ? [...MILESTONES] : [], waiting: [] }
      o.save({ sharing, usage: { ...log, version: o.version, waiting: sharing ? log.waiting : [] } })
      nextTick = 0
      reached('installed')
    },

    // On every batch recorded, so all but the first of a day stop at the comparison.
    recorded(now = Date.now()): void {
      if (now < nextTick) return
      const date = new Date(now)
      nextTick = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime()
      const { usage } = o.prefs()
      if (!usage || !on()) return
      const today = date.toLocaleDateString('en-CA')
      if (usage.version !== o.version) {
        change({ version: o.version })
        wait({ event: 'updated', from: usage.version, at: now })
      }
      if (usage.day !== today) {
        change({ day: today })
        wait({ event: 'active_day', at: now })
      }
      if (!usage.done.includes('first_day_recorded')) void o.firstDay().then((first) => { if (first && first < today) reached('first_day_recorded') }, () => {})
      void flush()
    },

    async report(failure: Failure, reason?: string): Promise<void> {
      // Once a day for each: a recorder that can't start fails every 30 seconds.
      const { usage } = o.prefs()
      if (!usage || !on()) return
      const day = new Date().toLocaleDateString('en-CA')
      const key = [failure, reason].join()
      const arrived = () => {
        const { failed } = o.prefs().usage!
        return failed?.day === day ? failed.keys ?? [] : []
      }
      if (tried.has(day + key) || arrived().includes(key)) return
      tried.add(day + key)
      reporter ??= crashReporter(to().sentryDsn, o.version, o.os, (sent) => {
        if (CRASHES.includes(sent)) void send('crashed')
        if (sent === 'UpdateFailed') void send('update_failed')
      })
      if (await reporter?.(failure, reason) && on()) change({ failed: { day, keys: [...arrived(), key] } })
    },
  }
}
