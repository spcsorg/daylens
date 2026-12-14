import type { PauseInfo } from '../shared/types.ts'

const HOUR = 3_600_000
const INTERVAL = 2 * HOUR

export function pauseReminders(
  read: () => Promise<PauseInfo | null>,
  notify: (since: number, hours: number) => (() => void) | undefined,
  log: (message: string) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let since: number | undefined
  let due = 0
  let dismiss: (() => void) | undefined

  return async function refresh(): Promise<void> {
    let pause: PauseInfo | null
    try {
      pause = await read()
    } catch (err) {
      log(`Couldn’t check the pause: ${err}`)
      clearTimeout(timer)
      timer = setTimeout(refresh, 60_000)
      return
    }
    clearTimeout(timer)
    const now = Date.now()
    if (pause?.since_ms !== since || now >= due) {
      dismiss?.()
      dismiss = undefined
    }
    const wasDue = pause && pause.since_ms === since && now >= due
    since = pause?.since_ms
    if (!pause || (pause.until_ms !== null && pause.until_ms <= now)) return

    // On launch, skip missed reminders. Always count from the saved start, even after sleep.
    const elapsed = Math.max(0, now - pause.since_ms)
    due = pause.since_ms + (Math.floor(elapsed / INTERVAL) + 1) * INTERVAL
    if (pause.until_ms === null || due < pause.until_ms) timer = setTimeout(refresh, due - now)
    if (wasDue) dismiss = notify(pause.since_ms, Math.floor(elapsed / HOUR))
  }
}
