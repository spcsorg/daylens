// Turns the record into the firm's blocks and a week's timesheet draft. Pure, so the matching and the drafting are
// tested without a server, a database or Electron.
import type { DraftLine, OrgProject, OrgSpan, OrgSpans, Stretch, WeekEdit } from '../../shared/org.ts'

/** A person's own choice of project for a stretch of time; it wins over any guess. */
export interface Pick {
  from: number
  to: number
  project: string
}

/** Window titles a person put on a project, so the same title goes there next time. */
export type Learned = Record<string, string>

export interface Draft {
  start: number
  end: number
  label: string
  summary: string | null
  app: string | null
  title: string | null
  site: string | null
  project: string | null
  confidence: number
  evidence: string[]
  // Best guesses, most likely first, for a draft with no project.
  candidates: string[]
}

// Gaps up to this long inside one stretch of work stay in it; longer ones end it.
const GAP_MS = 5 * 60_000
// A moment in an unrecognised app inside a stretch for a project counts for that project.
const SHORT_MS = 5 * 60_000
// How sure a guess must be, and how far ahead of the next one, to put time on a project.
const SURE = 0.6
const MARGIN = 0.15
// Shorter stretches without a project go on the timesheet's "Needs a project" row without asking.
const ASK_MS = 10 * 60_000

export const learnedKey = (appId: string, title: string) => `${appId}\n${title}`

interface Term {
  project: string
  test: (title: string, site: string | null) => boolean
  weight: number
  evidence: string
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Letters and digits on neither side, so "LKB" matches "LKB-AUD-26" and "VAT" doesn't match "private".
const word = (s: string, flags = 'iu') => new RegExp(`(?<![\\p{L}\\p{N}])${escape(s)}(?![\\p{L}\\p{N}])`, flags)
const onSite = (site: string | null, d: string) => site !== null && (site === d || site.endsWith(`.${d}`))

function terms(projects: readonly OrgProject[]): Term[] {
  const out: Term[] = []
  const add = (project: string, weight: number, evidence: string, test: Term['test']) => out.push({ project, weight, evidence, test })
  for (const p of projects) {
    const c = p.client
    if (p.code.trim()) {
      const re = word(p.code.trim())
      add(p.id, 0.9, `code:${p.code}`, (t) => re.test(t))
    }
    for (const k of p.keywords.filter((k) => k.trim())) {
      const re = word(k.trim())
      add(p.id, 0.7, `keyword:${k}`, (t) => re.test(t))
    }
    for (const [names, weight] of [[[c.name], 0.7], [c.aliases, 0.6]] as const) {
      for (const n of names.filter((n) => n.trim())) {
        const re = word(n.trim())
        add(p.id, weight, `client:${n}`, (t) => re.test(t))
      }
    }
    // Short client codes are written in capitals; matched without case they'd be ordinary words.
    if (c.code.trim().length >= 2) {
      const re = word(c.code.trim(), 'u')
      add(p.id, 0.5, `client:${c.code}`, (t) => re.test(t))
    }
    for (const d of c.domains.map((d) => d.trim().toLowerCase()).filter(Boolean)) {
      const re = word(d)
      add(p.id, 0.85, `domain:${d}`, (t, site) => onSite(site, d) || re.test(t))
    }
    for (const d of c.emailDomains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)) {
      const re = word(d)
      add(p.id, 0.8, `email:${d}`, (t, site) => onSite(site, d) || re.test(t))
    }
  }
  return out
}

interface Match {
  project: string | null
  confidence: number
  evidence: string[]
  scores: Map<string, number>
}

export function matcher(projects: readonly OrgProject[], learned: Learned): (x: OrgSpan) => Match {
  const all = terms(projects)
  const known = new Set(projects.map((p) => p.id))
  return (x) => {
    const taught = x.title ? learned[learnedKey(x.app_id, x.title)] : undefined
    if (taught && known.has(taught)) return { project: taught, confidence: 0.95, evidence: ['learned'], scores: new Map([[taught, 0.95]]) }
    const text = x.title ?? ''
    const miss = new Map<string, number>()
    const why = new Map<string, string[]>()
    for (const t of all) {
      if (!t.test(text, x.site)) continue
      miss.set(t.project, (miss.get(t.project) ?? 1) * (1 - t.weight))
      why.set(t.project, [...(why.get(t.project) ?? []), t.evidence])
    }
    const scores = new Map([...miss].map(([p, m]) => [p, 1 - m]))
    const ranked = [...scores].sort((a, b) => b[1] - a[1])
    const [best, next] = ranked
    if (!best) return { project: null, confidence: 0, evidence: [], scores }
    const sure = best[1] >= SURE && (!next || best[1] - next[1] >= MARGIN)
    return { project: sure ? best[0] : null, confidence: Math.round(best[1] * 100) / 100, evidence: sure ? why.get(best[0])! : [], scores }
  }
}

// --- time zones ---------------------------------------------------------------------------------------------------

const formats = new Map<string, Intl.DateTimeFormat>()
function partsIn(tz: string, t: number): { y: number; m: number; d: number; h: number; min: number; s: number } {
  let f = formats.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    formats.set(tz, f)
  }
  const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, Number(x.value)])) as Record<string, number>
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour!, min: p.minute!, s: p.second! }
}

/** The date a moment falls on in a time zone. */
export function dateIn(tz: string, t: number): string {
  const p = partsIn(tz, t)
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
}

/** When a date starts in a time zone. */
export function midnightIn(tz: string, date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const wall = Date.UTC(y, m - 1, d)
  let t = wall
  // Twice: the offset at the first guess can differ from the one at midnight when the clocks change between them.
  for (let i = 0; i < 2; i++) {
    const p = partsIn(tz, t)
    t += wall - Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s)
  }
  return t
}

export function addDate(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const x = new Date(Date.UTC(y, m - 1, d + n))
  return x.toISOString().slice(0, 10)
}

/** The local hour starts and the firm's midnights in [from, to): no block crosses one. */
export function boundaries(from: number, to: number, tz: string): number[] {
  const out = new Set<number>()
  const d = new Date(from)
  for (let h = 0; ; h++) {
    const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + h).getTime()
    if (t >= to) break
    out.add(Math.max(t, from))
  }
  for (let date = dateIn(tz, from); ; date = addDate(date, 1)) {
    const t = midnightIn(tz, date)
    if (t >= to) break
    out.add(Math.max(t, from))
  }
  return [...out].sort((a, b) => a - b)
}

// --- drafting -----------------------------------------------------------------------------------------------------

interface Piece extends OrgSpan, Match {
  seg: number
  picked: boolean
}

function hourOf(t: number): number {
  const d = new Date(t)
  d.setMinutes(0, 0, 0)
  return d.getTime()
}

function top<K>(m: Map<K, number>): K | null {
  let best: K | null = null
  let ms = -1
  for (const [k, v] of m) if (v > ms) [best, ms] = [k, v]
  return best
}

/**
 * Every stretch of work in the record, by segment (a local hour, split at the firm's midnight). Picks win; then a title
 * the person taught; then the projects' codes, keywords, client names, sites and email domains.
 */
export function draftBlocks(input: OrgSpans, opts: { projects: readonly OrgProject[]; picks: readonly Pick[]; learned: Learned; timeZone: string; titles: 'full' | 'minimised'; from: number; to: number }): Map<number, Draft[]> {
  const match = matcher(opts.projects, opts.learned)
  const known = new Set(opts.projects.map((p) => p.id))
  const picks = opts.picks.filter((p) => known.has(p.project))
  const segs = boundaries(opts.from, opts.to, opts.timeZone)
  const cuts = [...new Set([...segs, ...picks.flatMap((p) => [p.from, p.to])])].sort((a, b) => a - b)
  const pieces: Piece[] = []
  for (const x of [...input.spans].sort((a, b) => a.s - b.s)) {
    let s = Math.max(x.s, opts.from)
    const end = Math.min(x.e, opts.to)
    while (s < end) {
      const next = cuts.find((c) => c > s && c < end) ?? end
      const part = { ...x, s, e: next }
      const seg = segs.findLast((b) => b <= s) ?? opts.from
      const pick = picks.findLast((p) => p.from <= s && s < p.to)
      const m = pick ? { project: pick.project, confidence: 1, evidence: ['picked'], scores: new Map([[pick.project, 1]]) } : match(part)
      pieces.push({ ...part, ...m, seg, picked: Boolean(pick) })
      s = next
    }
  }
  const written = new Map(input.hours.map((h) => [h.start_ms, h]))
  const out = new Map<number, Draft[]>()
  let run: Piece[] = []
  const flush = () => {
    if (run.length === 0) return
    const seg = run[0]!.seg
    const list = out.get(seg) ?? []
    list.push(toDraft(run, written, opts.titles, opts.projects))
    out.set(seg, list)
    run = []
  }
  for (const p of pieces) {
    const last = run.at(-1)
    const project = run.find((r) => r.project !== null)?.project ?? null
    const fits = last !== undefined && last.seg === p.seg && p.s - last.e <= GAP_MS
    const absorbed = fits && p.project === null && !p.picked && project !== null && p.e - p.s < SHORT_MS
    if (fits && (p.project === project || absorbed)) run.push(absorbed ? { ...p, project } : p)
    else {
      flush()
      run = [p]
    }
  }
  flush()
  for (const list of out.values()) {
    const hourly = new Map<number, Draft>()
    for (const d of list) {
      const h = hourOf(d.start)
      const cur = hourly.get(h)
      if (!cur || d.end - d.start > cur.end - cur.start) hourly.set(h, d)
    }
    for (const d of list) d.summary = hourly.get(hourOf(d.start)) === d ? (written.get(hourOf(d.start))?.summary ?? null) : null
  }
  return out
}

function toDraft(run: Piece[], written: Map<number, OrgSpans['hours'][number]>, titles: 'full' | 'minimised', projects: readonly OrgProject[]): Draft {
  const apps = new Map<string, number>()
  const names = new Map<string, string>()
  const wins = new Map<string, number>()
  const sites = new Map<string, number>()
  const guesses = new Map<string, number>()
  const project = run[0]!.project
  let confidence = 0
  const evidence = new Set<string>()
  for (const p of run) {
    const ms = p.e - p.s
    apps.set(p.app_id, (apps.get(p.app_id) ?? 0) + ms)
    names.set(p.app_id, p.app)
    if (p.title) wins.set(p.title, (wins.get(p.title) ?? 0) + ms)
    if (p.site) sites.set(p.site, (sites.get(p.site) ?? 0) + ms)
    for (const [id, score] of p.scores) guesses.set(id, (guesses.get(id) ?? 0) + score * ms)
    if (p.project === project && project !== null && p.confidence > confidence) confidence = p.confidence
    if (p.project === project) for (const e of p.evidence) evidence.add(e)
  }
  if (project === null) confidence = Math.max(0, ...run.map((p) => p.confidence))
  const start = run[0]!.s
  const end = run.at(-1)!.e
  const appList = [...apps].sort((a, b) => b[1] - a[1]).map(([id]) => names.get(id)!)
  const order = new Map(projects.map((p, i) => [p.id, i]))
  return {
    start,
    end,
    label: written.get(hourOf(start))?.title ?? appList.slice(0, 3).join(' · '),
    summary: null,
    app: appList[0] ?? null,
    title: titles === 'full' ? top(wins) : null,
    site: top(sites),
    project,
    confidence,
    evidence: [...evidence].slice(0, 6),
    candidates: project === null ? [...guesses].sort((a, b) => b[1] - a[1] || order.get(a[0])! - order.get(b[0])!).map(([id]) => id) : [],
  }
}

// --- the week's timesheet -----------------------------------------------------------------------------------------

const quarter = (ms: number) => Math.round(ms / 900_000) / 4

function sentence(parts: string[], joiner: string): string {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')}${joiner}${parts.at(-1)}`
}

/** Labels with most time first, each once. */
function mostTime(drafts: readonly Draft[], n: number): string[] {
  const by = new Map<string, number>()
  for (const d of drafts) by.set(d.label, (by.get(d.label) ?? 0) + d.end - d.start)
  return [...by].sort((a, b) => b[1] - a[1]).slice(0, n).map(([l]) => l)
}

/** A week drafted from its blocks: hours by project and day in quarter hours, and the stretches with no project. */
export function draftWeek(drafts: readonly Draft[], opts: { timeZone: string; projects: readonly OrgProject[] }): { lines: DraftLine[]; needs: Record<string, number>; stretches: Stretch[] } {
  const ms = new Map<string, Map<string, number>>()
  const needsMs = new Map<string, number>()
  const byProject = new Map<string, Draft[]>()
  for (const d of drafts) {
    const date = dateIn(opts.timeZone, d.start)
    if (d.project === null) {
      needsMs.set(date, (needsMs.get(date) ?? 0) + d.end - d.start)
      continue
    }
    const days = ms.get(d.project) ?? new Map<string, number>()
    days.set(date, (days.get(date) ?? 0) + d.end - d.start)
    ms.set(d.project, days)
    byProject.set(d.project, [...(byProject.get(d.project) ?? []), d])
  }
  const order = new Map(opts.projects.map((p, i) => [p.id, i]))
  const lines: DraftLine[] = []
  for (const [projectId, days] of ms) {
    const hours: Record<string, number> = {}
    for (const [date, v] of days) if (quarter(v) > 0) hours[date] = quarter(v)
    if (Object.keys(hours).length === 0) continue
    lines.push({ projectId, description: sentence(mostTime(byProject.get(projectId)!, 3), ' and '), hours })
  }
  lines.sort((a, b) => (order.get(a.projectId) ?? 0) - (order.get(b.projectId) ?? 0))
  const needs: Record<string, number> = {}
  for (const [date, v] of needsMs) if (quarter(v) > 0) needs[date] = quarter(v)
  return { lines, needs, stretches: stretchesOf(drafts, opts.timeZone) }
}

function stretchesOf(drafts: readonly Draft[], tz: string): Stretch[] {
  const out: Stretch[] = []
  let run: Draft[] = []
  const flush = () => {
    if (run.length === 0) return
    const from = run[0]!.start
    const to = run.at(-1)!.end
    const ms = run.reduce((n, d) => n + d.end - d.start, 0)
    const guesses = new Map<string, number>()
    run.forEach((d) => d.candidates.forEach((c, i) => guesses.set(c, (guesses.get(c) ?? 0) + (d.end - d.start) / (i + 1))))
    if (ms >= ASK_MS) out.push({ from_ms: from, to_ms: to, ms, date: dateIn(tz, from), what: sentence(mostTime(run, 2), ', then '), suggested: [...guesses].sort((a, b) => b[1] - a[1]).map(([id]) => id) })
    run = []
  }
  for (const d of [...drafts].sort((a, b) => a.start - b.start)) {
    const last = run.at(-1)
    if (d.project !== null) {
      flush()
      continue
    }
    if (last && (d.start - last.end > GAP_MS || dateIn(tz, d.start) !== dateIn(tz, last.start))) flush()
    run.push(d)
  }
  flush()
  return out
}

/** A person's changes to a week's draft, kept on this computer and sent with the timesheet. */
export interface WeekEdits {
  cells: Record<string, number>
  descriptions: Record<string, string>
  added: string[]
  removed: string[]
}

export const noEdits = (): WeekEdits => ({ cells: {}, descriptions: {}, added: [], removed: [] })

export function applyEdit(e: WeekEdits, edit: WeekEdit): WeekEdits {
  const next: WeekEdits = { cells: { ...e.cells }, descriptions: { ...e.descriptions }, added: [...e.added], removed: [...e.removed] }
  const p = edit.projectId
  if (edit.kind === 'cell') next.cells[`${p}|${edit.date}`] = Math.round(edit.hours * 4) / 4
  else if (edit.kind === 'description') next.descriptions[p] = edit.text
  else if (edit.kind === 'add') {
    next.removed = next.removed.filter((x) => x !== p)
    if (!next.added.includes(p)) next.added.push(p)
  } else {
    next.added = next.added.filter((x) => x !== p)
    if (!next.removed.includes(p)) next.removed.push(p)
    for (const k of Object.keys(next.cells)) if (k.startsWith(`${p}|`)) delete next.cells[k]
    delete next.descriptions[p]
  }
  return next
}

/** The drafted lines with the person's changes on top: their hours, descriptions and projects win. */
export function withEdits(lines: readonly DraftLine[], e: WeekEdits): DraftLine[] {
  const out = new Map(lines.map((l) => [l.projectId, { ...l, hours: { ...l.hours } }]))
  const line = (p: string) => out.get(p) ?? out.set(p, { projectId: p, description: '', hours: {} }).get(p)!
  for (const p of e.added) line(p)
  for (const [k, h] of Object.entries(e.cells)) {
    const [p, date] = k.split('|') as [string, string]
    if (h > 0) line(p).hours[date] = h
    else delete line(p).hours[date]
  }
  for (const [p, text] of Object.entries(e.descriptions)) if (out.has(p)) out.get(p)!.description = text
  for (const p of e.removed) out.delete(p)
  return [...out.values()]
}
