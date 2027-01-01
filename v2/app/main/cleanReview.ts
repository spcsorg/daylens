import { createHash } from 'node:crypto'
import { dayEnd, localDate } from '../../web/lib/domain/time.ts'
import { tasks, workApps } from '../shared/cleanWork.ts'
import type { WorkReview } from '../shared/firm.ts'
import { JOIN_GAP_MS } from './cleanBlocks.ts'
import type { Observation } from './cleanHours.ts'
import { chooseProject, type CandidateClient } from './cleanProject.ts'

export type Decision = { startMs: number; endMs: number; key: string; projectId: string; at: number }
type Lesson = { pattern: string; projectId: string; after: number; startMs: number }
export type ReviewContext = {
  deviceId: string
  decisions: Decision[]
  lessons: Lesson[]
  references?: Map<string, Map<string, Set<string>>>
  show?: (item: WorkReview) => void
  verified?: (lesson: Lesson) => void
}

const words = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const mentions = (text: string, term: string) => !!words(term) && (' ' + text + ' ').includes(' ' + words(term) + ' ')

// A project word can narrow the local picker. It can never identify a client for upload.
function suggestion(rows: Observation[], clients: readonly CandidateClient[]) {
  const texts = rows.map(w => words(w.title!))
  if (clients.some(c => [c.name, ...c.aliases].some(name => texts.some(t => mentions(t, name))))) return
  const matches = clients.flatMap(c => c.projects.filter(p => p.assigned &&
    [p.name, ...p.signals].some(term => words(term).length >= 3 && texts.every(t => mentions(t, term)))))
  return matches.length === 1 ? matches[0]!.id : undefined
}

function reference(rows: Observation[], client?: CandidateClient) {
  const prefixes = client && [client.name, ...client.aliases].map(words).filter(Boolean)
  const titles = rows.map(w => {
    const title = words(w.title!)
    const prefix = prefixes?.find(name => title.startsWith(name + ' '))
    return JSON.stringify([w.app_id, w.site, w.url, prefix ? title.slice(prefix.length + 1) : title])
  })
  return JSON.stringify(titles.filter((s, i) => s !== titles[i - 1]))
}

type Piece = { w: Observation; tied: boolean; clientId: string | null; projectId: string | null; task: string; app: string }

// Called only on the public slices of one laptop day. Cuts, unknown apps and edits are hard boundaries.
export function reviewWork(input: Observation[], clients: readonly CandidateClient[], zone: string, context?: ReviewContext) {
  let run: Piece[] = []
  const cache = new Map<string, ReturnType<typeof chooseProject>>()
  let midnight = -Infinity
  function finish() {
    if (!run.length) return
    const first = run[0]!
    const { clientId, task } = first
    const startMs = first.w.startMs
    const endMs = run.at(-1)!.w.endMs
    const activeMs = run.reduce((n, x) => n + x.w.endMs - x.w.startMs, 0)
    if (activeMs < 60000 || endMs > midnight) return
    const client = clients.find(c => c.id === clientId)
    const assigned = client?.projects.filter(p => p.assigned).map(p => p.id) ?? []
    const projects = new Set(run.flatMap(x => x.projectId ? [x.projectId] : []))
    if (projects.size) {
      // Only fill a hole between agreeing anchors in the very same named task.
      if (task === 'Client work' || projects.size !== 1 || !first.projectId ||
          first.projectId !== run.at(-1)!.projectId || !assigned.includes(first.projectId)) return
      if (run.some(x => x.tied)) return
      if (context?.references && client && run.every(x => x.projectId && !x.w.learned)) {
        // Keep only this week's named public examples in memory while drawing the local picker.
        const ref = reference(run.map(x => x.w), client)
        const seen = context.references.get(ref) ?? new Map<string, Set<string>>()
        const dates = seen.get(first.projectId) ?? new Set<string>()
        dates.add(localDate(startMs, zone))
        seen.set(first.projectId, dates)
        context.references.set(ref, seen)
      }
      for (const x of run) if (!x.projectId) x.w.learned = first.projectId
      return
    }
    if (!context) return
    const rows = run.map(x => x.w)
    const apps = [...new Set(run.map(x => x.app))]
    const suggested = !client && apps.length >= 2 ? suggestion(rows, clients) : undefined
    if (!client && !suggested) return
    const options = suggested ? [suggested] : assigned
    if (!options.length) return
    const hash = (data: unknown) => createHash('sha256').update(context.deviceId).update(JSON.stringify(data)).digest('hex')
    const sequence = rows.map(w => JSON.stringify([w.app_id, w.site, w.url, w.title]))
    const pattern = hash([clientId, task, sequence.filter((s, i) => s !== sequence[i - 1])])
    const key = hash([pattern, rows.map(w => [w.startMs, w.endMs]), sequence])
    const saved = context.decisions.find(d => d.key === key && options.includes(d.projectId))
    if (saved) {
      const owner = clients.find(c => c.projects.some(p => p.id === saved.projectId && p.assigned))!
      for (const w of rows) w.edit = { clientId: owner.id, projectId: saved.projectId }
      if (client && task !== 'Client work') context.verified?.({
        pattern, projectId: saved.projectId, startMs, after: Math.max(endMs, saved.at),
      })
    } else if (client && task !== 'Client work') {
      const earlier = context.lessons.filter(l => l.pattern === pattern && l.after <= startMs)
      const project = earlier[0]?.projectId
      if (project && options.includes(project) && new Set(earlier.map(l => l.startMs)).size >= 2 &&
          earlier.every(l => l.projectId === project)) {
        for (const w of rows) w.learned = project
        return
      }
    }
    if (!context.show) return
    const seen = suggested && context.references?.get(reference(rows))
    const earlierDays = seen && seen.size === 1 && suggested
      ? [...(seen.get(suggested) ?? [])].filter(d => d < localDate(startMs, zone)).length : 0
    context.show({ key, startMs, endMs, activeMs, task, apps, clientId, options, earlierDays, projectId: saved?.projectId })
  }

  for (const w of [...input].sort((a, b) => a.startMs - b.startMs)) {
    const app = workApps.get(w.app_id.toLowerCase().split(/[\\/]/).at(-1)!)
    if (w.private || w.edit || !w.title || !app) {
      finish()
      run = []
      continue
    }
    const title = w.title.normalize('NFKC').replace(/_/g, ' ')
    const task = tasks.find(([match]) => match.test(title))?.[1] ?? (/\bclient work\b/i.test(title) ? 'Client work' : '')
    const choice = cache.get(w.title) ?? chooseProject(w.title, clients, [])
    cache.set(w.title, choice)
    const clientId = choice.clientId ?? choice.suggestions[0]?.clientId ?? null
    const last = run.at(-1)
    if (last && (w.startMs >= midnight || w.startMs < last.w.endMs || w.startMs - last.w.endMs > JOIN_GAP_MS ||
        clientId !== last.clientId || task !== last.task)) {
      finish()
      run = []
    }
    if (w.startMs >= midnight) midnight = dayEnd(localDate(w.startMs, zone), zone)
    if (task) run.push({ w, task, app, clientId, tied: !!choice.suggestions.length, projectId: w.learned ?? choice.projectId })
  }
  finish()
}
