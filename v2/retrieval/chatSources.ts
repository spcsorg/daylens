// What a Chat answer may cite. Every item a lookup returns gets a short id, the answer cites ids, and code turns each
// into the thing it came from, so a link always comes from the record and never from what the AI or a page wrote.
import type { ChatSource } from '../app/shared/chat.ts'
import { agentName } from './agentStatus.ts'

const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
const time = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null)

function sourceOf(o: Record<string, unknown>): ChatSource | null {
  const title = text(o.title)
  const at_ms = time(o.last_seen)
  if (text(o.session_id)) {
    const agent = agentName(String(o.agent))
    return { kind: 'agent', title: text(o.branch) ?? agent, agent, session_id: String(o.session_id), at_ms: time(o.last_activity) }
  }
  if (text(o.url)) return { kind: 'page', title: title ?? String(o.url), url: String(o.url), at_ms }
  if (text(o.file)) return { kind: 'file', title: String(o.file), app: text(o.app), at_ms }
  if (at_ms !== null && title) return { kind: 'window', title, app: text(o.app), at_ms }
  const start = time(o.start)
  if (start !== null && 'hour_id' in o) return { kind: 'hour', title, hour_start_ms: start }
  return null
}

export class Sources {
  private readonly found = new Map<string, { id: string; source: ChatSource }>()
  private readonly byId = new Map<string, ChatSource>()

  /** The same result with an id in `cite` on everything in it that opens; the same thing keeps its id. */
  mark(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((v) => this.mark(v))
    if (typeof value !== 'object' || value === null) return value
    const o = value as Record<string, unknown>
    const source = sourceOf(o)
    const marked = Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'open').map(([k, v]) => [k, this.mark(v)]))
    if (!source) return marked
    const key = source.kind === 'page' ? source.url : source.kind === 'hour' ? `h${source.hour_start_ms}` : source.kind === 'agent' ? source.session_id : `${source.kind} ${source.app} ${source.title}`
    let entry = this.found.get(key)
    if (!entry) {
      this.found.set(key, (entry = { id: `s${this.found.size + 1}`, source }))
      this.byId.set(entry.id, source)
    }
    return { cite: entry.id, ...marked }
  }

  /**
   * The answer so far as the person sees it: ids numbered in the order first cited, unknown ones dropped. While more is
   * still to come, an ending that could be the start of a citation is held back, so each piece only ever adds to the last.
   */
  render(raw: string, whole: boolean): { text: string; cited: ChatSource[] } {
    const cited: string[] = []
    const ready = whole ? raw : raw.replace(/\s*(?:\[[s\d, ]*)?$/, '')
    const out = ready.replace(/\s*\[(s\d+(?:\s*,\s*s\d+)*)\]/g, (match, ids: string) => {
      const numbers = ids.split(',').map((id) => id.trim()).filter((id) => this.byId.has(id)).map((id) => {
        if (!cited.includes(id)) cited.push(id)
        return `[${cited.indexOf(id) + 1}]`
      })
      return numbers.length ? match.slice(0, match.indexOf('[')) + numbers.join('') : ''
    })
    return { text: out, cited: cited.map((id) => this.byId.get(id)!) }
  }
}
