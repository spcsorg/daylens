import type { DayView } from './types.ts'

// Only the first line of a saved summary can explicitly assign work.
export function readAssignment(summary: string): { client?: string; project?: string } | null {
  const first = summary.split(/\r?\n/, 1)[0]!
  const match = /^(?:Client: ([^·]+?)(?: · Project: ([^·]+))?|Project: ([^·]+))$/.exec(first)
  if (!match || match.slice(1).some(name => name && (name.trim() !== name || /(?:Client|Project):/.test(name)))) return null
  return match[3] ? { project: match[3] } : match[2] ? { client: match[1]!, project: match[2] } : { client: match[1]! }
}

export interface WorkEdit {
  start_ms: number
  title: string
  before: string
  summary: string
}

export function isWorkEdit(question: string) {
  return /^(?:please )?(?:assign|move|add(?! up\b))\b/i.test(question) && /\b(?:call|meeting|block|hour|client|project)\b|\d:\d/i.test(question)
}

const clarify = 'Which hour should I edit? Try “Add Aline to the 10:00 call” or “Move the 10:00 block to client Nyungwe”.'

export function proposeWorkEdit(question: string, day: DayView): WorkEdit | string {
  const text = question.trim().replace(/^please /i, '').replace(/[.!]$/, '')
  const clocks = [...text.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/gi)].filter(m => m[2] || m[3])
  const clock = clocks[0]
  if (!clock || clocks.length !== 1 || (clock[2] && clock[2] !== '00') || /\b(?:yesterday|tomorrow|today|or)\b|@/i.test(text)) return clarify
  let at = Number(clock[1])
  if (clock[3]) {
    if (at < 1 || at > 12) return clarify
    at = at % 12 + (clock[3].toLowerCase() === 'pm' ? 12 : 0)
  }
  if (at > 23) return clarify
  const command = text.replace(clock[0].trimEnd(), '@').replace(/\s+/g, ' ')
  const add = /^add (.+?) to (?:the )?@ (?:call|meeting)$/i.exec(command)
  const move = /^(?:assign|move) (?:the )?@ (block|hour|call|meeting) to (.+)$/i.exec(command)
  if (!add && !move) return clarify

  const matches = day.hours.filter(h => {
    const d = new Date(h.start_ms)
    return d.getHours() === at && d.getMinutes() === 0
  })
  if (matches.length > 1) return 'That hour occurs twice. Open the exact block in Today to edit it.'
  const h = matches[0]
  if (!h || h.gap || h.from_history || !h.facts.apps.some(a => a.ms > 0)) return 'I couldn’t find a recorded block at that time on this day.'
  const title = h.title ?? h.facts.apps.slice(0, 3).map(a => a.name).join(' · ')
  const before = h.summary ?? ''
  if (add || /call|meeting/i.test(move![1]!)) {
    const evidence = [title, before, ...h.facts.titles, ...h.facts.apps.map(a => a.name)]
    if (!evidence.some(s => /\b(?:call|meeting|standup|zoom|google meet|facetime)\b/i.test(s))) {
      return 'I couldn’t identify a call in that hour. Open the block in Today to check it.'
    }
  }

  let summary: string
  if (add) {
    const person = add[1]!
    if (/\b(?:to the|and then)\b|:/i.test(person)) return clarify
    const note = person + ' joined the call.'
    if (before.includes(note)) return 'That detail is already in the summary.'
    summary = (!h.edited && readAssignment(before) ? [note, before] : [before, note]).filter(Boolean).join('\n')
  } else {
    const target = move![2]!
    const project = /^project (.+)$/i.exec(target)
    const [client, job, extra] = target.replace(/^client /i, '').split(/(?: and project |, project | ?\/ ?(?:project )?)/i)
    if (extra !== undefined || job === '' || !client || (project && job) || /[:·]|\b(?:and then|to client|and client)\b/i.test(target) || /^(?:client|project)$/i.test(target)) return clarify
    const line = project ? 'Project: ' + project[1] : 'Client: ' + client + (job ? ' · Project: ' + job : '')
    if (!readAssignment(line)) return clarify
    const rest = h.edited && readAssignment(before) ? before.split('\n').slice(1).join('\n') : before
    summary = [line, rest].filter(Boolean).join('\n')
  }
  if (summary === before) return 'That detail is already in the summary.'
  if (!title.trim() || title.length > 200 || summary.length > 512) return 'Open the block in Today to check its title and shorten the summary.'
  return { start_ms: h.start_ms, title, before, summary }
}
