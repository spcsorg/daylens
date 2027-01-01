import { joinBlocks, type WorkWindow, type ActivePart } from './cleanBlocks.ts'
import { isPrivateWindow } from './cleanPrivacy.ts'
import { chooseProject, type CandidateClient, type Choice, type ProjectCorrection } from './cleanProject.ts'
import { descriptions, tasks, workApps } from '../shared/cleanWork.ts'

export type Observation = Parameters<typeof isPrivateWindow>[0] & {
  startMs: number
  endMs: number
  edit?: { clientId: string | null; projectId: string | null }
  learned?: string
}

export function cleanHours(observations: readonly Observation[], clients: readonly CandidateClient[],
  corrections: readonly ProjectCorrection[], timezone: string) {
  const windows: WorkWindow[] = []
  const choices = new Map<number, Choice & { corrected?: boolean }>()
  const ordered = observations.filter(w => Number.isSafeInteger(w.startMs) && Number.isSafeInteger(w.endMs) &&
    w.startMs >= 0 && w.endMs < Date.UTC(9999, 0, 1) && w.endMs > w.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  const withheld = ordered.filter(isPrivateWindow)
  const matches = new Map<string, Choice>()
  let segment = 0
  let cut = 0
  for (const w of ordered) {
    while (withheld[cut] && withheld[cut]!.endMs <= w.startMs) cut++
    if ((withheld[cut]?.startMs ?? Infinity) < w.endMs) {
      segment++
      continue
    }
    const appKey = w.app_id.toLowerCase().split(/[\\/]/).at(-1)!
    const appName = workApps.get(appKey)
    if (!appName || !w.title) {
      segment++
      continue
    }
    let choice: Choice & { corrected?: boolean } = w.edit
      ? { ...w.edit, confidence: 'high', corrected: true, suggestions: [] }
      : matches.get(w.title) ?? chooseProject(w.title, clients, corrections)
    if (!w.edit) matches.set(w.title, choice)
    const clientId = choice.clientId ?? choice.suggestions[0]?.clientId
    const client = clients.find(c => c.id === clientId)
    if (!client || !clientId) {
      segment++
      continue
    }
    if (!w.edit && w.learned && client.projects.some(p => p.id === w.learned)) {
      choice = { clientId, projectId: w.learned, confidence: 'high', suggestions: [] }
    }
    const title = w.title.normalize('NFKC').replace(/_/g, ' ')
    const task = tasks.find(([pattern]) => pattern.test(title))?.[1]
    if (!task && !w.edit && !choice.projectId && !choice.suggestions.length && !/\bclient work\b/i.test(title)) {
      segment++
      continue
    }
    const prior = choices.get(segment)
    if (!prior || prior.clientId !== choice.clientId || prior.projectId !== choice.projectId ||
        prior.corrected !== choice.corrected || prior.confidence !== choice.confidence ||
        JSON.stringify(prior.suggestions) !== JSON.stringify(choice.suggestions)) {
      choices.set(++segment, choice)
    }
    windows.push({ startMs: w.startMs, endMs: w.endMs, clientId, projectId: choice.projectId,
      task: task ?? 'Client work', appKey, appName, segment })
  }
  const segments: { id: number; parts: ActivePart[] }[] = []
  return joinBlocks(windows, timezone, (id, parts) => segments.push({ id, parts })).map(({ task, ...block }, i) => {
    const { id, parts } = segments[i]!
    const choice = choices.get(id)!
    const client = clients.find(c => c.id === block.clientId)!
    const project = client.projects.find(p => p.id === block.projectId)
    const suggestions = project ? [] : choice.suggestions.length ? choice.suggestions :
      client.projects.filter(p => p.assigned).slice(0, 2).map(p => ({ clientId: client.id, projectId: p.id }))
    const { clientId, projectId, ...timing } = block
    return {
      ...timing, parts, title: task, summary: descriptions.get(task)!, corrected: !!choice.corrected,
      client: { id: clientId, name: client.name },
      project: project && projectId ? { id: projectId, name: project.name, clientId } : null,
      confidence: project ? choice.confidence : 'low' as const, suggestions,
    }
  })
}
