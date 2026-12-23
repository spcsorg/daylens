// The lookups any answer to a question would start with, made before it is sent, so the AI can answer at once instead of
// first asking for them. They are the same logged reads it would have made itself.
import { daysIn, searchWords } from './ask.ts'
import { localIso } from './assistantTools.ts'

export interface Opening {
  tool: string
  args: Record<string, unknown>
}

const AGENTS = /\b(agents?|claude|codex|sessions?|stuck|blocked|stalled|waiting|limit|coding|code|branch(es)?|repos?)\b/i
export const SHIPPED = /\b(ship(s|ped|ping)?|merged?|commit(s|ted)?|released?|deployed?|pushed|launched)\b/i
const DETAIL = /\b(detail(s|ed)?|(walk|talk|take) me through|tell me more|in depth|break(down| (it|that|this) down)|everything|hour by hour|step by step|(whole|entire|full) day)\b/i
// Asked for as a thing to make: a report someone worked on is only a word in their day.
const PAGE = /\bvisuali[sz]\w*|^\W*(chart|graph|plot)\b|\b(make|create|build|generate|draw|design|put together|write|show|give|want|need)\b.{0,40}\b(page|document|report|html|charts?|graphs?|dashboard|infographic)\b/i
const ABOUT_THE_PAST = /^\W*(when|where|what|which|who|did|have|had|was|were|how (long|much|many|often))\b/i
const LAST = /\b(last|latest|most recently|when did|find|where (is|was|did))\b/i

const day = (ms: number) => localIso(ms).slice(0, 10)
function shift(ms: number, days: number): number {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime()
}

/** The days a question is about, first and last, when it says. */
export function spanOf(question: string, now: number): [number, number] | null {
  const named = daysIn(question, now)
  if (named.length) return [named[0]![0], named.at(-1)![0]]
  const today = shift(now, 0)
  const monday = shift(now, -((new Date(now).getDay() + 6) % 7))
  if (/\blast week\b/i.test(question)) return [shift(monday, -7), shift(monday, -1)]
  if (/\b(this|the|my) week\b|\bweekly\b/i.test(question)) return [monday, today]
  if (/\b(this|the) month\b/i.test(question)) return [new Date(new Date(now).getFullYear(), new Date(now).getMonth()).getTime(), today]
  return null
}

/** `before`: what the question before it in the conversation started with, which a follow-up is most likely about. */
export function openings(question: string, now: number, before: Opening[] = []): Opening[] {
  const span = spanOf(question, now)
  // Its numbers are counted for it; what it needs is what there is to show.
  if (PAGE.test(question) && !ABOUT_THE_PAST.test(question)) return [{ tool: 'get_apps', args: span ? { from: day(span[0]), to: day(span[1]) } : {} }]
  const agents = AGENTS.test(question) || SHIPPED.test(question)
  const detail = DETAIL.test(question)
  const out: Opening[] = []
  if (span) {
    const [from, to] = [day(span[0]), day(span[1])]
    out.push(from === to ? { tool: 'get_day', args: { date: from, ...(detail && { full: true }) } } : { tool: 'list_days', args: { from, to } })
    if (agents || (detail && from === to)) out.push({ tool: 'get_agent_work', args: { from, to } })
    return out
  }
  if (agents) return [{ tool: 'get_agent_work', args: { from: day(shift(now, -6)), to: day(now) } }]
  // Anything vaguer is the AI's to work out, so a chat is never tied to history it had no need of.
  const words = searchWords(question)
  const again = before.map((o) => (o.tool === 'get_day' ? { ...o, args: { date: o.args.date, ...(detail && { full: true }) } } : o))
  return LAST.test(question) && words ? [{ tool: 'search', args: { query: words } }, ...again.filter((o) => o.tool !== 'search')] : again
}
