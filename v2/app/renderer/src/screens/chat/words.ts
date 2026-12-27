// What Chat says about a lookup, an agent session and an answer that didn't come.
import type { ChatHarness, ChatSource, Cli, Exchange, Harness, Lookup } from '../../../../shared/chat.ts'
import type { AgentStatus } from '../../../../shared/agents.ts'
import { addDays, clock, dateKey, dayMonth, parseKey, shortDay, weekStart } from '../../lib/format.ts'

export const NAME: Record<Harness, string> = { claude: 'Claude Code', codex: 'Codex', daylens: 'Daylens' }
export const INSTALL: Record<Cli, string> = { claude: 'https://code.claude.com/docs/en/setup', codex: 'https://learn.chatgpt.com/docs/codex/cli' }
export const harnessOf = (agent: string): Harness => (agent === 'Codex' ? 'codex' : 'claude')

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const text = (v: unknown) => (typeof v === 'string' ? v : '')

function day(date: string): string {
  const today = dateKey(new Date())
  if (date === today) return 'today'
  if (date === addDays(today, -1)) return 'yesterday'
  return date > addDays(today, -7) && date < today ? DAYS[parseKey(date).getDay()]! : dayMonth(date)
}

const days = (from: string, to: string) => (from === to || !to ? day(from) : `${day(from)} to ${day(to)}`)

/** Lookups as a person would say them, those of the same kind in a row as one; `live` is the one going on now. */
export function steps(lookups: readonly Lookup[], live: boolean): { icon: 'calendar' | 'search' | 'agents' | 'apps'; said: string; live: boolean }[] {
  const out: { icon: 'calendar' | 'search' | 'agents' | 'apps'; tool: string; args: Record<string, unknown>[] }[] = []
  for (const { tool: name, args } of lookups) {
    const tool = name === 'search_sessions' ? 'read_session' : name
    if (tool === 'get_status') continue
    const last = out.at(-1)
    if (last?.tool === tool && tool !== 'search') last.args.push(args)
    else out.push({ icon: tool === 'search' ? 'search' : tool === 'get_agent_work' || tool === 'read_session' ? 'agents' : tool === 'get_apps' || tool === 'make_page' ? 'apps' : 'calendar', tool, args: [args] })
  }
  return out.map(({ icon, tool, args }, i) => {
    const now = live && i === out.length - 1
    const verb = (doing: string, done: string) => (now ? doing : done)
    const dates = [...new Set(args.map((a) => text(a.date) || text(a.from)))].filter(Boolean).sort()
    const last = args.map((a) => text(a.to) || text(a.date)).filter(Boolean).sort().at(-1) ?? ''
    const when = dates.length ? days(dates[0]!, last) : ''
    if (tool === 'search') return { icon, live: now, said: `${verb('Searching for', 'Searched for')} “${text(args[0]!.query)}”` }
    if (tool === 'make_page') return { icon, live: now, said: verb('Drawing the page', 'Drew the page') }
    if (tool === 'read_session') return { icon, live: now, said: verb('Reading agent conversations', 'Read agent conversations') }
    if (tool === 'get_agent_work') return { icon, live: now, said: `${verb('Reading', 'Read')} agent sessions` }
    if (tool === 'get_apps') return { icon, live: now, said: `${verb('Adding up', 'Added up')} ${args[0]!.app ? `time in ${text(args[0]!.app)}` : 'time in each app'}` }
    if (tool === 'get_hour') return { icon, live: now, said: args.length === 1 && dates.length ? `${verb('Reading', 'Read')} ${hour(args[0]!)}` : `${verb('Reading', 'Read')} ${args.length} hours${dates.length === 1 ? ` of ${when}` : ''}` }
    return { icon, live: now, said: `${verb('Looking at', 'Looked at')} ${when || 'your days'}` }
  })
}

function hour(a: Record<string, unknown>): string {
  const h = Number(a.hour)
  return `${day(text(a.date))} at ${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`
}

/** Null for one that came at once: Daylens looks things up for every answer, so that alone is no work to tell of. */
export const workedFor = (ms: number | null) => (ms !== null && ms >= 3000 ? `Worked for ${seconds(ms)}` : null)

export const seconds = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`)

const thisWeek = (key: string) => weekStart(key) === weekStart(dateKey(new Date()))

/** "4 Feb", with its year when that isn't this one. */
function shortDate(key: string): string {
  const today = dateKey(new Date())
  const [d, month] = dayMonth(key).split(' ') as [string, string]
  return `${d} ${month.slice(0, 3)}${key.slice(0, 4) === today.slice(0, 4) ? '' : ` ${key.slice(0, 4)}`}`
}

/** "Fri 19, 3:12 PM" or "4 Feb, 3:12 PM", or the time alone today. */
export function when(ms: number): string {
  const key = dateKey(new Date(ms))
  return key === dateKey(new Date()) ? clock(ms) : `${thisWeek(key) ? shortDay(key) : shortDate(key)}, ${clock(ms)}`
}

/** The days a total covers: "Today", "Mon 15 – Fri 19" or "4 Feb – 19 Mar". */
export function dates(from: string, to: string): string {
  if (from === to && to === dateKey(new Date())) return 'Today'
  const say = thisWeek(from) && thisWeek(to) ? shortDay : shortDate
  return from === to ? say(to) : `${say(from)} – ${say(to)}`
}

/** How many of a list's rows wait behind its button: never just one, which would take no more room than the button. */
export const folded = (rows: number, most: number) => (rows > most + 1 ? rows - most : 0)

const TRUNKS = new Set(['main', 'master', 'develop', 'dev', 'trunk'])

/** A session named for what it is on: its branch as words, else its project. */
export function sessionTitle(s: { agent: string; project: string | null; branch: string | null }): string {
  const branch = s.branch && !TRUNKS.has(s.branch) ? s.branch.split('/').pop()!.replace(/[-_]+/g, ' ').trim() : ''
  return branch ? branch[0]!.toUpperCase() + branch.slice(1) : (s.project ?? s.agent)
}

const WORD_MS = 12
const MOST_MS = 900

/** How long a word that is here now waits to appear: ones arriving together come one after another, faster the more there are. */
export function inTurn(due: { at: number }, now: number): number {
  const wait = Math.max(0, due.at - now)
  due.at = now + wait + WORD_MS * (1 - wait / MOST_MS)
  return wait
}

export const needsYou = (status: AgentStatus) => status !== 'working' && status !== 'finished'

/** The number on Chat and on its Agents icon, which has room for one digit. */
export const upTo9 = (n: number) => (n > 9 ? '9+' : String(n))

export function standing(s: { status: AgentStatus; at_ms: number | null; resets_ms: number | null }): string {
  const at = s.at_ms === null ? '' : when(s.at_ms)
  if (s.status === 'usage_limit') return s.resets_ms === null ? `At its limit since ${at}` : `Limit ${s.resets_ms > Date.now() ? 'resets' : 'reset'} at ${when(s.resets_ms)}`
  if (s.status === 'stalled') return `Quiet since ${at}`
  if (s.status === 'waiting_on_you') return `Waiting since ${at}`
  if (s.status === 'working') return 'Active now'
  return `Finished at ${at}`
}

export const modelName = (name: string) => name.replace(/-(?=[A-Z][a-z])/g, ' ')

/** The AI's own first choice leads, so it is never below the edge of a long list. */
export const defaultFirst = <M extends { is_default: boolean }>(models: readonly M[]): M[] => [...models].sort((a, b) => Number(b.is_default) - Number(a.is_default))

/** The model that answered; null while its name isn't known yet, so what shows never changes under the person. */
export function answeredBy(x: Pick<Exchange, 'harness' | 'model'>, all: ChatHarness[] | null, pick: { model: string; name: string } | null): string | null {
  const listed = all?.find((h) => h.id === x.harness)?.models.find((m) => m.id === x.model)
  return listed ? modelName(listed.name) : pick?.model === x.model ? pick.name : all && NAME[x.harness]
}

export function sourceTitle(s: ChatSource): string {
  return s.kind === 'agent' ? sessionTitle(s) : (s.title ?? 'An hour')
}

/** What the one AI a firm picked needs before Chat can use it. */
export function needs(h: ChatHarness): string {
  if (h.state === 'signed_out') return `Sign in to ${NAME[h.id]} to use Chat`
  if (h.state === 'not_installed') return `Chat needs ${NAME[h.id]} on this computer`
  return h.state === 'not_isolated' ? `Daylens can’t use ${NAME[h.id]} with the settings it has here` : `${NAME[h.id]} couldn’t start`
}

/** Why there is no answer, and nothing more. */
export function problem(x: Exchange): string | null {
  const ai = NAME[x.harness]
  switch (x.state) {
    case 'limit':
      // A firm's cap is by the month, and is one person's or everyone's.
      if (x.harness === 'daylens') return x.resets_ms ? `This month’s Chat is used up. It starts again on ${dayMonth(dateKey(new Date(x.resets_ms)))}` : 'This month’s Chat is used up'
      return x.resets_ms ? `${ai} is at its limit until ${when(x.resets_ms)}` : `${ai} is at its limit`
    case 'unreachable':
      return x.harness === 'claude' ? 'Can’t reach Claude' : `Can’t reach ${ai}`
    case 'signed_out':
      if (x.harness === 'daylens') return 'Daylens couldn’t check your sign-in'
      return `${ai} is signed out`
    case 'not_installed':
      return `${ai} isn’t on this computer`
    case 'not_isolated':
      return `Daylens can’t use ${ai} with the settings it has here`
    case 'no_model':
      return 'This model isn’t available'
    case 'busy':
      return `${ai} is too busy right now`
    case 'off':
      return 'AI is off in Settings'
    case 'changed':
      return 'Your record changed while this was answered'
    case 'not_on':
      return 'Chat isn’t on for your firm'
    case 'too_long':
      return 'This chat is too long. Start a new one'
    case 'failed':
      return `${ai} couldn’t answer`
    default:
      return null
  }
}
