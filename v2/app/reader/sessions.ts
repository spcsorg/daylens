// Sessions: a day's record cut where the person stopped or turned to other work, not at the clock's hours.
import { OTHER_PAGES, siteKey, siteName } from '../shared/sites.ts'
import type { Place, ProjectName, SessionDay, SessionDetail, SessionItem, SessionsQuery, SessionView, TimeCorrection, WeekSessions, Work } from '../shared/sessions.ts'
import type { Source } from '../shared/types.ts'
import { HOUR_MS, dateOf, startOf, type Handlers, type Reader, type Span } from './queries.ts'
import { outside, summaryFor, titleFor } from './sessionWords.ts'
import { isBrowser, KINDS, kindOfWork, projectTitle, Projects, type Kind } from './work.ts'

const MIN = 60_000
// Nothing in front for this long ends a session; the same work picked up again within twice as long carries it on.
const BREAK_MS = 15 * MIN
// Work on something else shorter than this stays inside the session around it, twice as long when it was on no project
// and the same work goes on after it.
const TURN_MS = 15 * MIN
// Time in passing: too short to be a session of its own, though it still counts in the day's total.
const PASSING_MS = 2 * MIN
const VISITS_APART_MS = 30 * MIN
const VISITED_MS = 5 * MIN

/** A span with the work it belongs to: `p:` a project, `k:` a kind of work. */
interface Piece extends Span {
  kind: Kind
  project: string | null
}

interface Stretch {
  project: string | null
  pieces: Piece[]
  ms: number
}

interface Hour {
  title: string | null
  summary: string | null
  detail: string | null
  edited: boolean
  // The title, and the summary, are the person's own.
  named: boolean
  noted: boolean
}

const active = (xs: readonly Span[]) => xs.reduce((n, x) => n + x.e - x.s, 0)
const stretch = (project: string | null, pieces: Piece[]): Stretch => ({ project, pieces, ms: active(pieces) })
function add(s: Stretch, pieces: readonly Piece[]): void {
  s.pieces.push(...pieces)
  s.ms += active(pieces)
}
const startsAt = (s: Stretch) => s.pieces[0]!.s
const endsAt = (s: Stretch) => s.pieces.reduce((e, x) => Math.max(e, x.e), 0)

const STAND_ALONE = new Set<Kind>(['messages', 'media', 'meetings', 'other'])
// Where a prompt to a coding agent is typed, so the time around it is that project's.
const PROMPTED = new Set<Kind>(['ai', 'code', 'other'])

function pieces(spans: readonly Span[], projects: Projects, hours: ReadonlyMap<number, Hour | null>): Piece[] {
  const byHour = new Map([...hours].map(([h, w]) => [h, w ? projects.named(`${w.title ?? ''}. ${w.summary ?? ''}`) : null]))
  return [...spans]
    .sort((a, b) => a.s - b.s)
    .map((x) => {
      const kind = kindOfWork(x)
      const said = projects.of(x) ?? (PROMPTED.has(kind) ? projects.prompted(x.s, x.e, 10 * MIN) : null)
      const h = new Date(x.s).setMinutes(0, 0, 0)
      return { ...x, kind, project: said ?? (STAND_ALONE.has(kind) ? null : (byHour.get(h) ?? null)) }
    })
}

function runs(all: readonly Piece[]): Piece[][] {
  const out: Piece[][] = []
  let end = Number.NEGATIVE_INFINITY
  for (const x of all) {
    if (x.s - end >= BREAK_MS) out.push([])
    out.at(-1)!.push(x)
    end = Math.max(end, x.e)
  }
  return out
}

/** A run cut where its project changes for a while; anything shorter belongs to the work around it. */
function stretches(run: readonly Piece[]): Stretch[] {
  const out: Stretch[] = []
  for (const x of run) {
    const last = out.at(-1)
    if (last && last.project === x.project) add(last, [x])
    else out.push(stretch(x.project, [x]))
  }
  for (;;) {
    let i = -1
    const short = (s: Stretch, j: number) => s.ms < TURN_MS || (s.project === null && s.ms < 2 * TURN_MS && j > 0 && out[j - 1]!.project === out[j + 1]?.project)
    for (let j = 0; j < out.length; j++) if ((i < 0 || out[j]!.ms < out[i]!.ms) && short(out[j]!, j)) i = j
    if (i < 0 || out.length === 1) return out
    const [before, after] = [out[i - 1], out[i + 1]]
    // Into its longer neighbour, but time with a project goes to other time with one first.
    const into = !before ? after! : !after ? before : (before.project !== null) !== (after.project !== null) ? (before.project !== null ? before : after) : before.ms >= after.ms ? before : after
    if (into.project === null && out[i]!.project !== null && out[i]!.ms > into.ms) into.project = out[i]!.project
    if (into === before) add(into, out[i]!.pieces)
    else {
      into.pieces.unshift(...out[i]!.pieces)
      into.ms += out[i]!.ms
    }
    out.splice(i, 1)
    // It may now stand beside more of its own project, on either side.
    const at = into === before ? i - 1 : i
    for (const j of [at + 1, at]) {
      if (!out[j - 1] || out[j - 1]!.project !== out[j]?.project) continue
      add(out[j - 1]!, out[j]!.pieces)
      out.splice(j, 1)
    }
  }
}

const thing = (x: Span) => x.site ?? x.app_id

function shares(xs: readonly Piece[]): Map<string, number> {
  const total = active(xs)
  const out = new Map<string, number>()
  for (const x of xs) out.set(thing(x), (out.get(thing(x)) ?? 0) + (x.e - x.s) / total)
  return out
}

/** Time no project explains, cut near an hour's edge when what was open before it and after it hardly overlap. */
function byTopic(s: Stretch): Stretch[] {
  if (s.project !== null || s.ms < 2 * TURN_MS) return [s]
  const from = new Date(startsAt(s)).setMinutes(0, 0, 0)
  const cuts: number[] = []
  for (let edge = from + HOUR_MS; edge < endsAt(s); edge += HOUR_MS) {
    const lo = cuts.at(-1) ?? startsAt(s)
    const before = s.pieces.filter((x) => x.s >= Math.max(lo, edge - HOUR_MS) && x.s < edge)
    const after = s.pieces.filter((x) => x.s >= edge && x.s < edge + HOUR_MS)
    if (active(before) < TURN_MS || active(after) < TURN_MS) continue
    const [a, b] = [shares(before), shares(after)]
    let common = 0
    for (const [k, v] of a) common += Math.min(v, b.get(k) ?? 0)
    if (common >= 0.3) continue
    // The moment the first work gives way to the second, which is rarely on the hour.
    let [best, at, sum] = [Number.NEGATIVE_INFINITY, edge, 0]
    for (const x of s.pieces) {
      if (x.s < Math.max(lo + TURN_MS, edge - 30 * MIN) || x.s > edge + 30 * MIN) continue
      if (sum > best) [best, at] = [sum, x.s]
      sum += ((a.get(thing(x)) ?? 0) - (b.get(thing(x)) ?? 0)) * (x.e - x.s)
    }
    cuts.push(at)
  }
  const ends = [...cuts, Number.POSITIVE_INFINITY]
  return ends.map((end, i) => stretch(null, s.pieces.filter((x) => x.s < end && x.s >= (ends[i - 1] ?? 0)))).filter((t) => t.pieces.length > 0)
}

const isNow = (s: Stretch, now: number) => now - endsAt(s) < 5 * MIN

function cut(all: readonly Piece[]): Stretch[] {
  const out: Stretch[] = []
  for (const run of runs(all)) {
    for (const s of stretches(run).flatMap(byTopic)) {
      const last = out.at(-1)
      const gap = last ? startsAt(s) - endsAt(last) : 0
      // Back at the same project after a short break, or a moment's use beside a longer session.
      if (last && ((gap < 2 * BREAK_MS && s.project !== null && s.project === last.project) || (gap < BREAK_MS && Math.min(s.ms, last.ms) < TURN_MS / 3))) {
        if (s.ms > last.ms) last.project = s.project
        add(last, s.pieces)
      } else out.push(s)
    }
  }
  return out
}

/** The sessions a day shows: not the passing ones, unless they are all there is, as in the first minutes of someone's first day. */
function shown(all: Stretch[], now: number): Stretch[] {
  const long = all.filter((s) => s.ms >= PASSING_MS || isNow(s, now))
  return long.length > 0 ? long : all
}

/** When the session going on at a moment ends that day, however short it is. */
export function sessionEnd(r: Reader, at: number): number {
  const date = dateOf(at)
  const projects = new Projects(r, startOf(date), startOf(date, 1))
  const { all } = buildDays(r, date, 1, projects, r.now())[0]!
  return Math.max(at, ...all.filter((s) => startsAt(s) < at).map(endsAt).filter((end) => end > at))
}

/** What each of a session's pieces was for. Reading and looking things up belong to the project around them. */
function belongs(s: Stretch, x: Piece): { key: string; project: string | null; kind: Kind } {
  const project = x.project ?? (STAND_ALONE.has(x.kind) ? null : s.project)
  return project !== null ? { key: `p:${project}`, project, kind: x.kind } : { key: `k:${x.kind}`, project: null, kind: x.kind }
}

type Group = Omit<Work, 'color'> & { project: string | null; kind: Kind }

function groupsOf(s: Stretch): Group[] {
  const by = new Map<string, Group>()
  for (const x of s.pieces) {
    const { key, project, kind } = belongs(s, x)
    const g = by.get(key)
    if (g) g.ms += x.e - x.s
    else by.set(key, { key, name: project !== null ? projectTitle(project) : KINDS[kind].name, ms: x.e - x.s, project, kind })
  }
  return [...by.values()].sort((a, b) => b.ms - a.ms)
}

/** Work in its own colour, the same on every screen. There are six, so two pieces of work can share one. */
const painter = (projects: Projects) => ({ key, name, ms, project, kind }: Group): Work => ({ key, name, ms, color: project !== null ? projects.color(project) : KINDS[kind].color })

const SITE_BRANDS = /^google (docs|sheets|slides|drive|search|calendar)$|^notion$|^figma$|^github$|^gmail$|^youtube$/i

/** A window or page title without the app's or site's own name on the end, or the unread count at the front. */
export function label(x: { title: string | null; site: string | null; app_name: string; url?: string | null }): string {
  // A page with no title of its own comes with its address in place of one.
  let title = (x.title === x.site ? '' : (x.title ?? '')).replace(/^\(\d+\+?\)\s*/, '').trim()
  const host = x.site?.split('.').at(-2)?.toLowerCase()
  for (let i = 0; i < 2; i++) {
    const m = /^(.+\S)\s+[–—|·/-]\s+([^–—|·/]+)$/.exec(title)
    if (!m) break
    const tail = m[2]!.trim()
    if (tail.toLowerCase() !== x.app_name.toLowerCase() && !SITE_BRANDS.test(tail) && tail.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') !== host) break
    title = m[1]!
  }
  return title || (x.site ? siteName(x.site, x.url) : x.app_name)
}

const unknownPage = (x: Pick<Span, 'app_id' | 'app_name' | 'site' | 'title'>) => x.site === null && isBrowser(x) && (!x.title || x.title === x.app_name)

// What a title says only for now: how much is unread, a mark for unsaved changes, and whether the file is saved.
const UNREAD = /\s*[([]\d[\d,]*\+?[)\]]/g
const FOR_NOW = [/(?<=\b(inbox|unread|messages|chats?|notifications|activity))\s*[([]\d[\d,]*\+?[)\]]/gi, /\b\d[\d,]*\+? (new|unread)( (messages?|emails?|notifications?))?\b/gi, /\s+[-–—]\s+(auto)?(sav(ed|ing)|edited|unsaved|read-only|protected view|compatibility mode)\b[^-–—]*/gi, /^[^\p{L}\p{N}]+/u]

/** What a window or page is known by all day, so that one kept private stays so while its title counts messages or is saved. */
export function itemKey(x: Pick<Span, 'app_id' | 'app_name' | 'site' | 'title' | 'url'>): string {
  const name = unknownPage(x) ? OTHER_PAGES : label(x)
  return `${siteKey(x) ?? x.app_id}\u0000${[...(kindOfWork(x) === 'messages' ? [UNREAD] : []), ...FOR_NOW].reduce((t, words) => t.replace(words, ''), name).replace(/\s+/g, ' ').trim() || name}`
}

// A page every site has, whose title says nothing without the site's name.
const ANY_SITE = /^(home|inbox|feed|dashboard|overview|new tab|sign in|log in)$/i

/** What to call a session none of whose hours has words yet: the page or window it was mostly spent in. */
function plainTitle(s: Stretch, groups: readonly Group[]): string {
  const by = new Map<string, number>()
  for (const x of s.pieces) {
    if (!x.title || x.kind === 'code' || x.kind === 'other' || x.title === x.app_name) continue
    const page = label(x)
    const name = x.site && (x.kind === 'messages' || ANY_SITE.test(page)) ? siteName(x.site, x.url) : page
    by.set(name, (by.get(name) ?? 0) + x.e - x.s)
  }
  const top = [...by].sort((a, b) => b[1] - a[1]).find(([name, ms]) => ms >= s.ms / 4 && !outside(name, startsAt(s), endsAt(s)))
  if (top) return top[0]
  if (groups[0]!.project !== null) return groups[0]!.name
  return [...new Set(placesOf(s).map((p) => (p.site ? siteName(p.site) : p.app.name)))].slice(0, 2).join(' and ') || groups[0]!.name
}

/** Time in a browser with nothing saying on which page. */
const unnamed = (x: Piece) => x.site === null && isBrowser(x)

/** The sites and apps a session was spent in. A browser is only where the pages were, so it is none of them. */
function placesOf(s: Stretch): Place[] {
  const by = new Map<string, { place: Place; ms: number }>()
  for (const x of s.pieces) {
    if (unnamed(x)) continue
    const p = by.get(thing(x))
    if (p) p.ms += x.e - x.s
    else by.set(thing(x), { place: { app: { id: x.app_id, name: x.app_name }, site: x.site }, ms: x.e - x.s })
  }
  return [...by.values()]
    .sort((a, b) => b.ms - a.ms)
    .filter((p, i) => i === 0 || p.ms >= MIN)
    .slice(0, 4)
    .map((p) => p.place)
}

const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c))
const inHour = (s: Stretch, h: number) => s.pieces.reduce((n, x) => n + overlap(x.s, x.e, h, h + HOUR_MS), 0)

interface Built {
  date: string
  total_ms: number
  spans: readonly Span[]
  // When the person wrote to a coding agent.
  inputs: readonly number[]
  // Every session; `stretches` are the ones the day shows.
  all: Stretch[]
  stretches: Stretch[]
  hours: ReadonlyMap<number, Hour | null>
  // Pages opened while Daylens wasn't recording: no time, only when.
  history: Stretch[]
}

interface DayFacts {
  spans: Span[]
  visits: ReturnType<Reader['visits']>
  hours: Map<number, Hour | null>
  inputs: number[]
}

// Keep at most one calendar page of raw facts per reader. Project attribution and "current"
// status depend on the requested period and clock, so calculate both afresh on every view.
const past = new WeakMap<Reader, { revision: string; days: Map<number, DayFacts> }>()

function buildDays(r: Reader, start: string, count: number, projects: Projects, now: number): Built[] {
  const bounds = Array.from({ length: count + 1 }, (_, i) => startOf(start, i))
  const revision = r.revision()
  const prev = past.get(r)
  const days = prev?.revision === revision ? prev.days : new Map<number, DayFacts>()
  const cutoff = r.cutoff() ?? -Infinity
  const complete = (i: number) => bounds[i]! >= cutoff && bounds[i + 1]! <= now
  const facts = bounds.slice(0, count).map((from, i) => complete(i) ? days.get(from) : undefined)
  const missing = facts.flatMap((f, i) => !f && bounds[i]! < now ? [i] : [])
  if (missing.length) {
    const first = missing[0]!, last = missing.at(-1)!
    const from = bounds[first]!, to = Math.min(bounds[last + 1]!, now)
    const spans = r.spans(from, to)
    const visits = r.visits(from, to)
    const inputs = r.agentInputs(from, to)
    const hours = r.writtenHours(from, to, spans, visits, false, inputs)
    // Local midnights can be 23 or 25 hours apart. Clip a crossing span on both sides.
    const byDate = new Map<string, DayFacts>()
    for (let i = first; i <= last; i++) {
      const day: DayFacts = { spans: [], visits: [], inputs: [], hours: new Map() }
      facts[i] = day
      byDate.set(dateOf(bounds[i]!), day)
    }
    let i = first
    for (const x of spans) {
      while (i < last && bounds[i + 1]! <= x.s) i++
      for (let j = i; j <= last && bounds[j]! < x.e; j++) {
        const s = Math.max(x.s, bounds[j]!), e = Math.min(x.e, bounds[j + 1]!)
        if (e > s) facts[j]!.spans.push(s === x.s && e === x.e ? x : { ...x, s, e })
      }
    }
    for (const v of visits) byDate.get(dateOf(v.t))!.visits.push(v)
    for (const t of inputs) byDate.get(dateOf(t))!.inputs.push(t)
    for (const [t, hour] of hours) byDate.get(dateOf(t))!.hours.set(t, hour)
  }
  if (count > 1) {
    const saved = new Map<number, DayFacts>()
    facts.forEach((day, i) => { if (day && complete(i)) saved.set(bounds[i]!, day) })
    past.set(r, { revision, days: saved })
  }
  return facts.map((day, i) => build(bounds[i]!, day ?? { spans: [], visits: [], inputs: [], hours: new Map() }, projects, now))
}

function build(from: number, { spans, visits, hours, inputs }: DayFacts, projects: Projects, now: number): Built {
  const all = cut(pieces(spans, projects, hours))
  const found = shown(all, now)
  const opened: Stretch[] = []
  for (const x of pieces(visits.map((v) => ({ ...v, s: v.t, e: v.t })), projects, hours)) {
    if (found.some((s) => x.s >= startsAt(s) - BREAK_MS && x.s <= endsAt(s) + BREAK_MS)) continue
    const last = opened.at(-1)
    if (last && x.s - endsAt(last) < VISITS_APART_MS && !found.some((s) => startsAt(s) > endsAt(last) && startsAt(s) < x.s)) add(last, [x])
    else opened.push(stretch(null, [x]))
  }
  // A lone page is not a session, unless it is all the day has.
  const long = opened.filter((s) => endsAt(s) - startsAt(s) >= VISITED_MS)
  return { date: dateOf(from), total_ms: active(spans), spans, inputs, all, stretches: found, hours, history: found.length + long.length > 0 ? long : opened }
}

/** Whether next to nothing happened in the hour outside the session, so words about the one are about the other. */
function holds(s: Stretch, h: number, b: Built): boolean {
  const [from, to] = [startsAt(s), endsAt(s)]
  const apart = (t: number) => t >= h && t < h + HOUR_MS && (t < from || t > to)
  const all = b.spans.reduce((n, x) => n + overlap(x.s, x.e, h, h + HOUR_MS), 0)
  return inHour(s, h) >= 0.9 * all && !b.inputs.some(apart) && !b.history.some((o) => o.pieces.some((x) => apart(x.s)))
}

/** The words for a session: the person's own first, then what holds for it of the words of the hours it filled, the
 *  one it filled most leading. With none, an edit goes to that hour. */
function wordsFor(s: Stretch, b: Built): { hour_ms: number | null; title: string | null; summary: string | null; edited: boolean } {
  const [from, to] = [startsAt(s), endsAt(s)]
  const browser = (title: string | null) => title !== null && s.pieces.some((x) => isBrowser(x) && x.app_name.endsWith(title))
  const most: { h: number; ms: number }[] = []
  for (let h = new Date(from).setMinutes(0, 0, 0); h < to; h += HOUR_MS) {
    const ms = inHour(s, h)
    if (ms > 0 && !b.stretches.some((o) => o !== s && inHour(o, h) > ms)) most.push({ h, ms })
  }
  most.sort((x, y) => y.ms - x.ms)
  const own = most.flatMap(({ h, ms }) => {
    const w = b.hours.get(h)
    if (!w) return []
    const held = holds(s, h, b)
    const title = w.named ? w.title : held && !browser(w.title) ? titleFor(w.title, from, to) : null
    const summary = w.noted ? w.summary : held ? summaryFor(w.summary, from, to) : null
    return title || summary ? [{ h, ms, title, summary, edited: w.edited, noted: w.noted }] : []
  })
  const lead = own.sort((x, y) => Number(y.edited) - Number(x.edited) || Number(!!y.title) - Number(!!x.title) || y.ms - x.ms)[0]
  if (!lead) return { hour_ms: most[0]?.h ?? null, title: null, summary: null, edited: false }
  const told = lead.noted ? [lead] : [lead, ...own.slice(1).filter((x) => x.summary && x.title !== lead.title).slice(0, 1)].sort((x, y) => x.h - y.h)
  return { hour_ms: lead.h, title: lead.title, summary: told.map((x) => x.summary).filter(Boolean).join(' ') || null, edited: lead.edited }
}

/** What most of the pages opened were for. */
function visited(s: Stretch): Group {
  const by = new Map<string, { g: Group; n: number }>()
  for (const x of s.pieces) {
    const { key, project, kind } = belongs(s, x)
    const seen = by.get(key)
    if (seen) seen.n++
    else by.set(key, { g: { key, name: project !== null ? projectTitle(project) : KINDS[kind].name, ms: 0, project, kind }, n: 1 })
  }
  return [...by.values()].sort((a, b) => b.n - a.n)[0]!.g
}

function ranked<T>(xs: readonly T[], key: (x: T) => string): [string, T[]][] {
  const by = new Map<string, T[]>()
  for (const x of xs) {
    const k = key(x)
    const same = by.get(k)
    if (same) same.push(x)
    else by.set(k, [x])
  }
  return [...by].sort((a, b) => b[1].length - a[1].length)
}

const COUNT = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']

/** What most of the pages opened were: one page, a video and how many more, a site, or the two sites opened most. */
function openedTitle(s: Stretch): string {
  const named = (x: Piece) => (x.site ? siteName(x.site, x.url) : isBrowser(x) ? KINDS.web.name : x.app_name)
  const places = ranked(s.pieces, named)
  const [place, mine] = places[0]!
  if (mine.length < s.pieces.length / 2) return places.slice(0, 2).map(([name]) => name).join(' and ')
  if (mine[0]!.kind === 'messages') return place
  const pages = ranked(mine, label).filter(([name]) => name !== place)
  const watched = place === 'YouTube' ? pages.filter(([, xs]) => xs.some((x) => /\/watch|\/shorts\//.test(x.url ?? ''))) : []
  const videos = watched.length
  const [title, seen] = (videos > 1 ? watched : pages).find(([name]) => !outside(name, startsAt(s), endsAt(s))) ?? [place, []]
  if (videos > 1 && seen.length === 0) return `${COUNT[videos - 2] ?? videos} YouTube videos`
  if (videos > 1) return `${title} and ${videos === 2 ? 'another video' : `${String(COUNT[videos - 3] ?? videos - 1).toLowerCase()} more videos`}`
  if (seen.length >= s.pieces.length / 2 || (videos === 1 && seen.length > 0)) return title
  // Many pages of one site, none most of them: how many, so a long block says more than a site's name.
  return pages.length > 1 ? `${COUNT[pages.length - 2] ?? pages.length} pages on ${place}` : place
}

/** "Three more YouTube videos" for the next stretch of the same, right after, so it doesn't just repeat the one before. */
const again = (title: string) => (new RegExp(`^(${COUNT.join('|')}|\\d+) (YouTube videos|pages on .+)$`).test(title) ? title.replace(/^(\S+) /, '$1 more ') : title)

function historyView(s: Stretch, b: Built, paint: (g: Group) => Work): SessionView {
  const [start_ms, end_ms] = [startsAt(s), endsAt(s)]
  const opened = (h: number) => s.pieces.filter((x) => x.s >= h && x.s < h + HOUR_MS).length
  // The words of an hour with recorded time in it are a session's.
  const hours = [...b.hours].filter(([h, w]) => w?.title && opened(h) > 0 && !b.stretches.some((o) => inHour(o, h) > 0)).sort((x, y) => Number(y[1]!.edited) - Number(x[1]!.edited) || opened(y[0]) - opened(x[0]))
  const [h, w] = hours[0] ?? [null, null]
  // An hour's words name the pages only when most of them were opened in it.
  const held = h !== null && opened(h) >= s.pieces.length / 2 && holds(s, h, b)
  return {
    start_ms,
    end_ms,
    ms: null,
    current: false,
    title: (w?.named ? w.title : held ? titleFor(w!.title, start_ms, end_ms) : null) ?? openedTitle(s),
    summary: w?.noted ? w.summary : held ? summaryFor(w!.summary, start_ms, end_ms) : null,
    hour_ms: h,
    edited: w?.edited ?? false,
    work: [paint(visited(s))],
    places: ranked(s.pieces.filter((x) => x.site !== null), thing).slice(0, 4).map(([, [x]]) => ({ app: { id: x!.app_id, name: x!.app_name }, site: x!.site })),
  }
}

function view(b: Built, now: number, paint: (g: Group) => Work): SessionDay {
  const sessions = b.stretches.map((s): SessionView => {
    const groups = groupsOf(s)
    const { title, ...words } = wordsFor(s, b)
    const { ms } = s
    // The session's own project leads even when a stretch of it was spent on mail or a call.
    const lead = groups.find((g) => g.project !== null && g.project === s.project)
    const ordered = lead ? [lead, ...groups.filter((g) => g !== lead)] : groups
    return {
      start_ms: startsAt(s),
      end_ms: endsAt(s),
      ms,
      current: isNow(s, now),
      title: title ?? plainTitle(s, ordered),
      ...words,
      work: ordered.filter((g, i) => i === 0 || g.ms >= Math.min(10 * MIN, ms / 10)).map(paint),
      places: placesOf(s),
    }
  })
  const all = [...sessions, ...b.history.map((s) => historyView(s, b, paint))].sort((x, y) => x.start_ms - y.start_ms)
  return { date: b.date, total_ms: b.total_ms, sessions: all.map((s, i) => (i > 0 && s.ms === null && all[i - 1]!.ms === null && all[i - 1]!.title === s.title && !s.edited ? { ...s, title: again(s.title) } : s)) }
}

function painted(r: Reader, start: string, count: number): { built: Built[]; paint: (g: Group) => Work; work: Work[]; now: number } {
  const now = r.now()
  const projects = new Projects(r, startOf(start), startOf(start, count))
  const built = buildDays(r, start, count, projects, now)
  const groups = built.flatMap((b) => b.stretches.flatMap(groupsOf))
  const paint = painter(projects)
  const work = new Map<string, Work>()
  for (const g of groups) {
    const w = work.get(g.key)
    if (w) w.ms += g.ms
    else work.set(g.key, paint(g))
  }
  return { built, paint, work: [...work.values()].sort((a, b) => b.ms - a.ms), now }
}

function days(r: Reader, start: string, count: number): { days: SessionDay[]; work: Work[] } {
  const { built, paint, work, now } = painted(r, start, count)
  return { days: built.map((b) => view(b, now, paint)), work }
}

/** Those days with all their recorded time, and the work each part of a session was for. */
export function timedDays(r: Reader, start: string, count: number): { days: (SessionDay & { spans: readonly Span[]; parts: { x: Span; key: string; color: number }[] })[]; work: Work[] } {
  const { built, paint, work, now } = painted(r, start, count)
  const parts = (s: Stretch) => s.pieces.map((x) => {
    const { key, color } = paint({ ...belongs(s, x), name: '', ms: 0 })
    return { x, key, color }
  })
  return { days: built.map((b) => ({ ...view(b, now, paint), spans: b.spans, parts: b.stretches.flatMap(parts) })), work }
}

export function applyTimes(r: Reader, rows: SessionDay[], times: TimeCorrection[] = []) {
  if (!times.length) return
  const byDate = new Map(rows.map(d => [d.date, d]))
  const sources = new Map(byDate)
  const moves = new Map(times.map(t => [t.recorded.start_ms, t]))
  for (const t of times) {
    const src = dateOf(t.recorded.start_ms)
    if (byDate.has(dateOf(t.start_ms)) && !sources.has(src)) sources.set(src, days(r, src, 1).days[0]!)
  }
  const placed = new Map(rows.map(d => [d.date, [] as SessionView[]]))
  for (const d of sources.values()) {
    for (const s of d.sessions) {
      const t = moves.get(s.start_ms)
      if (!t || t.recorded.end_ms !== s.end_ms || s.current || s.ms === null) placed.get(d.date)?.push(s)
      else placed.get(dateOf(t.start_ms))?.push({ ...s, ...t })
    }
  }
  for (const d of rows) d.sessions = placed.get(d.date)!.sort((a, b) => a.start_ms - b.start_ms)
}

export function sessionsWeek(r: Reader, start: string, times?: TimeCorrection[]): WeekSessions {
  const week = days(r, start, 7)
  applyTimes(r, week.days, times)
  return { start, today: dateOf(r.now()), ...week }
}

const DETAIL_ITEMS = 12

/** What an open session holds, each window and page under the work it was for. */
function detail(r: Reader, startMs: number, endMs: number): SessionDetail {
  const date = dateOf(startMs)
  const from = startOf(date)
  const projects = new Projects(r, from, startOf(date, 1))
  const b = buildDays(r, date, 1, projects, r.now())[0]!
  const s = b.stretches.find((x) => overlap(startsAt(x), endsAt(x), startMs, endMs) > 0)
  const longest = (xs: Iterable<SessionItem>) => [...xs].sort((x, y) => y.ms - x.ms)
  // A site's pages stand together under its name.
  const bySite = (xs: Iterable<SessionItem>): SessionItem[] =>
    longest(
      [...Map.groupBy(xs, (x) => siteKey(x) ?? x)].map(([site, pages]) => {
        if (typeof site !== 'string' || pages.length < 2) return pages[0]!
        const name = siteName(pages[0]!.site!, pages[0]!.url)
        const [first_ms, last_ms] = [Math.min(...pages.map((p) => p.first_ms)), Math.max(...pages.map((p) => p.last_ms))]
        return { ...pages[0]!, title: name, label: name, where: `${pages.length} pages`, url: new URL(pages[0]!.url!).origin, ms: pages.reduce((n, p) => n + p.ms, 0), first_ms, last_ms, keys: [...pages.flatMap((p) => p.keys), `${site}\u0000`], pages: longest(pages).map((p) => ({ ...p, where: null })) }
      }),
    )
  const items = (sources: Source[]): SessionItem[] => {
    const by = new Map<string, SessionItem>()
    for (const x of sources) {
      const at = { app_id: x.app.id, app_name: x.app.name, title: x.title, site: x.site, url: x.url }
      const unknown = unknownPage(at)
      const name = unknown ? OTHER_PAGES : label(at)
      const own = itemKey(at)
      const key = unknown ? OTHER_PAGES : `${x.site ?? x.app.id}\u0000${name}`
      const same = by.get(key)
      if (same) Object.assign(same, { ms: same.ms + x.ms, first_ms: Math.min(same.first_ms, x.first_ms), last_ms: Math.max(same.last_ms, x.last_ms), keys: [...new Set([...same.keys, own])] })
      else by.set(key, { ...x, label: name, where: x.site && siteName(x.site, x.url) !== name && kindOfWork({ app_id: x.app.id, app_name: x.app.name, site: x.site }) === 'web' ? siteName(x.site, x.url) : null, keys: [own], pages: [] })
    }
    const other = by.get(OTHER_PAGES)
    by.delete(OTHER_PAGES)
    const shown = bySite(by.values())
    const rest = [...shown.splice(DETAIL_ITEMS).filter((x) => x.site !== null && x.ms > 0), ...(other ? [other] : [])]
    return rest.length ? [...shown, { ...rest[0]!, label: OTHER_PAGES, where: null, pages: [], keys: rest.flatMap((x) => x.keys.filter((key) => !key.endsWith('\u0000'))), ms: rest.reduce((n, x) => n + x.ms, 0) }] : shown
  }
  const paint = painter(projects)
  const named = (ids: string[]): ProjectName[] => ids.map((id) => ({ name: projectTitle(id), folders: projects.folders(id) }))
  const project = ({ project: id }: Group) => (id === null ? null : { folders: projects.folders(id), others: named(projects.others(id)), merged: named(projects.merged(id)), joined: projects.joined(id).map((x) => ({ name: projectTitle(x), folders: [x] })) })
  if (!s) {
    const h = b.history.find((x) => startsAt(x) <= endMs && endsAt(x) >= startMs)
    if (!h) return { start_ms: startMs, groups: [], edit_id: null }
    const v = historyView(h, b, paint)
    return { start_ms: startMs, groups: [{ ...v.work[0]!, project: project(visited(h)), items: items(r.visitSources(r.visits(startsAt(h), endsAt(h) + 1))) }], edit_id: v.hour_ms === null ? null : r.editOf(v.hour_ms) }
  }
  const { hour_ms } = wordsFor(s, b)
  // Opened, history says, while nothing said which page was in front: it may have been a private window, so they get no time.
  const opened = r.visits(startsAt(s), endsAt(s) + 1).filter((v) => !s.pieces.some((x) => x.url !== null && x.s <= v.t && v.t <= x.e))
  const away = (x: Piece, t: number) => Math.max(x.s - t, t - x.e, 0)
  const beside = Map.groupBy(opened, (v) => s.pieces.filter((x) => unnamed(x) && x.app_id === v.app_id).sort((x, y) => away(x, v.t) - away(y, v.t))[0])
  return {
    start_ms: startMs,
    groups: groupsOf(s).map((g) => {
      const mine = s.pieces.filter((x) => belongs(s, x).key === g.key)
      return { ...paint(g), project: project(g), items: items([...r.sources(mine, mine), ...r.visitSources(mine.flatMap((x) => beside.get(x) ?? []))]) }
    }),
    edit_id: hour_ms === null ? null : r.editOf(hour_ms),
  }
}

export const sessions: Handlers<SessionsQuery> = {
  sessions: ({ record }, q) => {
    const rows = days(record, q.date, 1).days
    applyTimes(record, rows, q.times)
    const day = rows[0]!
    const today = dateOf(record.now())
    const empty = !day.sessions.length && !day.total_ms
    const downtime = day.date === today ? record.downtime() : empty ? record.downtime(day.date) : null
    return { today, ...day, downtime }
  },
  sessions_week: ({ record }, q) => sessionsWeek(record, q.start, q.times),
  session: ({ record }, q) => {
    const result = detail(record, q.start_ms, q.end_ms)
    if (q.apps) {
      result.previous = record.db.prepare(`SELECT id, title, body FROM previous_records INDEXED BY previous_edits
        WHERE kind='Edit' AND start_ms >= ? AND start_ms < ? AND end_ms > ? AND (apps='[]' OR EXISTS (
          SELECT 1 FROM json_each(apps) a JOIN json_each(?) b ON a.value=b.value))
        ORDER BY start_ms`).all(record.cutoff() ?? Number.MIN_SAFE_INTEGER, q.end_ms, q.start_ms, JSON.stringify(q.apps)) as SessionDetail['previous']
    }
    return result
  },
}
