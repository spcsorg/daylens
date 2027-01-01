import { dayEnd, localDate } from '../../web/lib/domain/time.ts'

export const JOIN_GAP_MS = 120_000

export type WorkWindow = {
  startMs: number
  endMs: number
  clientId: string
  projectId: string | null
  task: string
  appKey: string
  appName: string
  segment: number
}

type Block = Pick<WorkWindow, 'startMs' | 'endMs' | 'clientId' | 'projectId' | 'task'> & {
  durationSeconds: number
  apps: { key: string; name: string; seconds: number }[]
}

type AppTime = { key: string; name: string; ms: number }

function appSeconds(times: Map<string, AppTime>, durationSeconds: number) {
  const apps = [...times.values()].sort((a, b) => b.ms % 1000 - a.ms % 1000)
  const remainder = durationSeconds - apps.reduce((sum, app) => sum + Math.floor(app.ms / 1000), 0)
  return apps.map(({ key, name, ms }, i) => ({
    key, name, seconds: Math.floor(ms / 1000) + (i < remainder ? 1 : 0),
  })).sort((a, b) => b.seconds - a.seconds)
}

export type ActivePart = { startMs: number; endMs: number; app: string }

export function joinBlocks(windows: readonly WorkWindow[], timezone: string,
  onSegment?: (segment: number, parts: ActivePart[]) => void): Block[] {
  const blocks: Block[] = []
  const times = new Map<string, AppTime>()
  let parts: ActivePart[] = []
  let first: WorkWindow | undefined
  let startMs = 0
  let endMs = -Infinity
  let activeMs = 0
  let midnight = -Infinity

  function finish() {
    if (first && activeMs >= 60_000) {
      const { clientId, projectId, task } = first
      const durationSeconds = Math.floor(activeMs / 1000)
      onSegment?.(first.segment, parts)
      blocks.push({ startMs, endMs, clientId, projectId, task, durationSeconds, apps: appSeconds(times, durationSeconds) })
    }
    parts = []
    times.clear()
    activeMs = 0
  }

  const ordered = windows
    .filter(w => Number.isFinite(w.startMs) && Number.isFinite(w.endMs) && w.endMs > w.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  for (const window of ordered) {
    let from = Math.max(window.startMs, endMs)
    while (from < window.endMs) {
      if (!first || from >= midnight || from - endMs > JOIN_GAP_MS || first.segment !== window.segment ||
          first.clientId !== window.clientId || first.projectId !== window.projectId || first.task !== window.task) {
        finish()
        first = window
        startMs = from
        if (from >= midnight) midnight = dayEnd(localDate(from, timezone), timezone)
      }
      endMs = Math.min(window.endMs, midnight)
      const ms = endMs - from
      activeMs += ms
      const last = parts.at(-1)
      if (last && last.app === window.appName && last.endMs === from) last.endMs = endMs
      else parts.push({ startMs: from, endMs, app: window.appName })
      const app = times.get(window.appKey)
      if (app) app.ms += ms
      else times.set(window.appKey, { key: window.appKey, name: window.appName, ms })
      from = endMs
    }
  }
  finish()
  return blocks
}
