// What a Chat answer may cite. Every item a lookup returns gets a short id, the answer cites ids, and code turns each
// into the thing it came from, so a link always comes from the record and never from what the AI or a page wrote.
import type { ChatSource } from '../app/shared/chat.ts'
import { label } from '../app/reader/sessions.ts'
import { siteTitle } from '../app/shared/siteTitle.ts'
import { projectName } from '../capture/agents/project.ts'
import type { AgentStatus } from './agentStatus.ts'

const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
const time = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null)

// A citation as the person sees it. One in what the AI writes was copied from an earlier answer and points at nothing.
export const NUMBERS = /\s*\[\d+(?:\s*,\s*\d+)*\]/g

type AppId = (name: string) => string | null

type Dates = { from: string; to: string }

function sourceOf(o: Record<string, unknown>, appId: AppId, dates: Dates | null): ChatSource | null {
  const site = text(o.url) && URL.parse(String(o.url))?.hostname.replace(/^www\./, '')
  // A page as the screens show it, without its site's name on the end. A window keeps its whole title, which its file is found by.
  const title = text(o.title) && (site ? label({ title: String(o.title), site: site || null, app_name: text(o.app) ?? '' }) : String(o.title))
  // When it was opened, if that was in the hour it was last open in.
  const [first, last] = [time(o.first_seen), time(o.last_seen)]
  const at_ms = first !== null && last !== null && new Date(first).setMinutes(0, 0, 0) === new Date(last).setMinutes(0, 0, 0) ? first : last
  if (text(o.session_id)) {
    const dir = text(o.project_dir)
    return {
      kind: 'agent', agent: String(o.agent), session_id: String(o.session_id), project: dir && projectName(dir), branch: o.branch === 'HEAD' ? null : text(o.branch),
      status: o.status as AgentStatus, resets_ms: time(o.resets_at), at_ms: time(o.stopped_at) ?? time(o.last_activity),
    }
  }
  if (text(o.url)) return { kind: 'page', title: title ?? String(o.url), url: String(o.url), at_ms }
  // An app's or a site's row in a count of the time over some days.
  if (dates && 'minutes' in o && (text(o.app_id) || text(o.site))) {
    const site = text(o.site)
    return { kind: 'time', title: site ? siteTitle(site) : String(o.name), app_id: text(o.app_id), site, ...dates }
  }
  const app = text(o.app)
  const seen = { app, app_id: app && appId(app), at_ms }
  const file = text(o.file) ?? (o.kind === 'file' ? title : null)
  if (file) return { kind: 'file', title: file, ...seen }
  if (at_ms !== null && title) return { kind: 'window', title, ...seen }
  const start = time(o.start)
  // An hour with no title goes by its apps, and one known only from browser history by its first page.
  if (start !== null && 'hour_id' in o) {
    const apps = (o.apps as { name: string }[] | undefined)?.slice(0, 3).map((a) => a.name).join(' · ')
    return { kind: 'hour', title: title ?? text(apps) ?? text((o.longest as { title: string | null }[] | undefined)?.[0]?.title), hour_start_ms: start }
  }
  return null
}

export class Sources {
  private readonly found = new Map<string, { id: string; source: ChatSource }>()
  private readonly byId = new Map<string, ChatSource>()
  private readonly appId: AppId

  constructor(appId: AppId) {
    this.appId = appId
  }

  /** The same result with an id in `cite` on everything in it that opens; the same thing keeps its id. */
  mark(value: unknown, dates: Dates | null = null): unknown {
    if (Array.isArray(value)) return value.map((v) => this.mark(v, dates))
    if (typeof value !== 'object' || value === null) return value
    const o = value as Record<string, unknown>
    if (typeof o.from === 'string' && typeof o.to === 'string') dates = { from: o.from, to: o.to }
    const source = sourceOf(o, this.appId, dates)
    const marked = Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'open').map(([k, v]) => [k, this.mark(v, dates)]))
    if (!source) return marked
    const key = source.kind === 'page' ? source.url : source.kind === 'hour' ? `h${source.hour_start_ms}` : source.kind === 'agent' ? source.session_id : source.kind === 'time' ? `t${source.site ?? source.app_id} ${source.from} ${source.to}` : `${source.kind} ${source.app} ${source.title}`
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
    const out = ready.replace(NUMBERS, '').replace(/\s*\[(s\d+(?:\s*,\s*s\d+)*)\]/g, (match, ids: string) => {
      const numbers = ids.split(',').map((id) => id.trim()).filter((id) => this.byId.has(id)).map((id) => {
        if (!cited.includes(id)) cited.push(id)
        return `[${cited.indexOf(id) + 1}]`
      })
      return numbers.length ? match.slice(0, match.indexOf('[')) + numbers.join('') : ''
    })
    return { text: out, cited: cited.map((id) => this.byId.get(id)!) }
  }
}
