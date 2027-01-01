import { joinBlocks, type WorkWindow } from './cleanBlocks.ts'
import { isPrivateWindow } from './cleanPrivacy.ts'
import { chooseProject, type CandidateClient, type ProjectCorrection } from './cleanProject.ts'

type Observation = Parameters<typeof isPrivateWindow>[0] & { startMs: number; endMs: number }

const apps = new Map([
  ['excel.exe', 'Excel'], ['com.microsoft.excel', 'Excel'],
  ['outlook.exe', 'Outlook'], ['com.microsoft.outlook', 'Outlook'], ['olk.exe', 'Outlook'],
  ['msedge.exe', 'Edge'], ['com.microsoft.edgemac', 'Edge'],
  ['chrome.exe', 'Chrome'], ['com.google.chrome', 'Chrome'],
  ['ms-teams.exe', 'Teams'], ['com.microsoft.teams2', 'Teams'], ['teams.exe', 'Teams'],
  ['winword.exe', 'Word'], ['com.microsoft.word', 'Word'],
])

const tasks = [
  [/\bvat return\b/i, 'VAT return', 'Worked on the VAT return'],
  [/\bvat\b/i, 'VAT records', 'Worked on VAT records'],
  [/\baudit plan(?:ning)?\b/i, 'Audit planning', 'Worked on the audit plan'],
  [/\bannual accounts\b/i, 'Annual accounts', 'Worked on the annual accounts'],
  [/\bpayroll\b/i, 'Payroll', 'Worked on payroll'],
  [/\b(?:supplier )?ledger\b/i, 'Ledger entries', 'Worked on the ledger'],
  [/\b(?:workforce|staff) planning\b/i, 'Staff planning', 'Worked on the staffing plan'],
  [/\b(?:operations|delivery) schedule\b/i, 'Operations schedule', 'Worked on scheduling'],
  [/\binvoices?\b/i, 'Invoices', 'Worked on invoices'],
] as const

export function cleanHours(observations: readonly Observation[], clients: readonly CandidateClient[],
  corrections: readonly ProjectCorrection[], timezone: string) {
  const windows: WorkWindow[] = []
  const choices = new Map<number, ReturnType<typeof chooseProject>>()
  const ordered = [...observations].sort((a, b) => a.startMs - b.startMs)
  const withheld = ordered.filter(isPrivateWindow)
  let segment = 0
  let cut = 0
  for (const w of ordered) {
    while (withheld[cut] && withheld[cut]!.endMs <= w.startMs) cut++
    const appKey = w.app_id.toLowerCase()
    const appName = apps.get(appKey)
    if (!appName || !w.title || (withheld[cut]?.startMs ?? Infinity) < w.endMs) {
      segment++
      continue
    }
    const choice = chooseProject(w.title, clients, corrections)
    const clientId = choice.clientId ?? choice.suggestions[0]?.clientId
    if (!clientId) {
      segment++
      continue
    }
    const task = tasks.find(([pattern]) => pattern.test(w.title!))?.[1]
    if (!task && !choice.projectId && !choice.suggestions.length && !/\bclient work\b/i.test(w.title)) {
      segment++
      continue
    }
    const prior = choices.get(segment)
    if (!prior || prior.clientId !== choice.clientId || prior.projectId !== choice.projectId ||
        prior.confidence !== choice.confidence || JSON.stringify(prior.suggestions) !== JSON.stringify(choice.suggestions)) {
      choices.set(++segment, choice)
    }
    windows.push({ startMs: w.startMs, endMs: w.endMs, clientId, projectId: choice.projectId,
      task: task ?? (appName === 'Excel' ? 'Client spreadsheet' : 'Client work'), appKey, appName, segment })
  }
  const segments: number[] = []
  return joinBlocks(windows, timezone, id => segments.push(id)).map(({ task, ...block }, i) => {
    const choice = choices.get(segments[i]!)!
    const activity = tasks.find(([, title]) => task === title)?.[2] ??
      (task === 'Client spreadsheet' ? 'Worked on a spreadsheet' : 'Worked on client records')
    const client = clients.find(c => c.id === block.clientId)!
    const project = client.projects.find(p => p.id === block.projectId)
    const suggestions = project ? [] : choice.suggestions.length ? choice.suggestions :
      client.projects.filter(p => p.assigned).slice(0, 2).map(p => ({ clientId: client.id, projectId: p.id }))
    const { clientId, projectId, ...timing } = block
    return {
      ...timing, title: task, summary: activity + '.',
      client: { id: clientId, name: client.name },
      project: project && projectId ? { id: projectId, name: project.name, clientId } : null,
      confidence: project ? choice.confidence : 'low' as const, suggestions,
    }
  })
}
