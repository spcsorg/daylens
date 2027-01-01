export type CandidateClient = {
  id: string
  name: string
  aliases: string[]
  projects: { id: string, name: string, signals: string[], assigned: boolean }[]
}

export type ProjectCorrection = { clientId: string, projectId: string, signal: string }

export type Choice = {
  clientId: string | null
  projectId: string | null
  confidence: 'high' | 'medium' | 'low'
  suggestions: { clientId: string, projectId: string }[]
}

const ordinary = new Set((
  'account accounts admin agenda annual audit balance bank billing board budget business call calendar chat ' +
  'client company contract daily data design document documents draft email excel file final finance general ' +
  'group home hours inbox internal invoice invoices legal mail meeting monthly new notes office online open ' +
  'operations payroll plan planning presentation project projects proposal quarterly report reports review ' +
  'sales services sheet sheets spreadsheet status support sync task tasks team teams update weekly word work ' +
  'action analysis bookkeeping browser check close dashboard delivery development docs export ' +
  'feedback files follow help history income launch management marketing message ' +
  'outlook payments personal pricing product research results schedule search strategy summary time training ' +
  'monday tuesday wednesday thursday friday saturday sunday january february march april june july august ' +
  'september october november december'
).split(' '))

const commonNames = new Set((
  'agency apple blue books bridge cloud consulting digital east first global green house light market media ' +
  'north orange people point river south spring standard star studio systems today tomorrow trust west'
).split(' '))

const words = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
const bounded = (term: string) => ' ' + term + ' '

function distinctive(term: string) {
  return term.length >= 4 && !commonNames.has(term) && term.split(' ').some(word => /\p{L}/u.test(word) && !ordinary.has(word))
}

export function chooseProject(title: string, clients: readonly CandidateClient[], corrections: readonly ProjectCorrection[]): Choice {
  const none: Choice = { clientId: null, projectId: null, confidence: 'low', suggestions: [] }
  const parts = title.normalize('NFKC').split(/\s+/).map(part => /@|:\/\/|www\./i.test(part) ? '|' : words(part))
  const text = bounded(parts.filter(Boolean).join(' '))
  let owner: CandidateClient | undefined
  let identities: string[] = []
  for (const client of clients) {
    const hits = [client.name, ...client.aliases].map(words).filter(term => text.includes(bounded(term)) && distinctive(term))
    if (!hits.length) continue
    if (owner || !client.id.trim()) return none
    owner = client
    identities = hits
  }
  if (!owner) return none

  const clientId = owner.id
  const identityWords = new Set(identities.flatMap(term => term.split(' ')))
  const remaining = text.split(' ').map(word => identityWords.has(word) ? '|' : word).join(' ')
  const matches = (term: string) => term.length > 0 && remaining.includes(bounded(term))
  const learned = new Set<string>()
  for (const correction of corrections) {
    if (correction.clientId === clientId && matches(words(correction.signal))) learned.add(correction.projectId)
  }
  const ranked = []
  for (const project of owner.projects) {
    if (!project.id.trim()) continue
    const name = words(project.name)
    if (name && text.includes(bounded(name)) && identities.every(term => bounded(name).includes(bounded(term)))) return none
    const terms = new Set([name, ...project.signals.map(words)].filter(matches))
    terms.delete('client work')
    const corrected = learned.has(project.id)
    if (!corrected && !terms.size) continue
    const score = corrected ? Infinity : terms.size * 2 + Number(project.assigned)
    ranked.push({ projectId: project.id, score, assigned: project.assigned })
  }
  ranked.sort((a, b) => a.score === b.score ? a.projectId.localeCompare(b.projectId) : b.score - a.score)
  const best = ranked[0]
  if (!best) return identities.some(term => term.includes(' ')) ? { ...none, clientId, confidence: 'medium' } : none
  if (best.score === ranked[1]?.score) {
    return { ...none, suggestions: ranked.slice(0, 2).map(({ projectId }) => ({ clientId, projectId })) }
  }
  const confidence = best.assigned || learned.has(best.projectId) ? 'high' : 'medium'
  return { clientId, projectId: best.projectId, confidence, suggestions: [] }
}
