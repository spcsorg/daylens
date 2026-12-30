// Works out a page the AI asked for. It names what to show and writes the words; every amount on it is counted here,
// from the same stretches of time as the Apps screen, so none can be the AI's.
import type { PageBlock, PageRow, PageUnit, PageView } from '../app/shared/page.ts'
import { siteTitle } from '../app/shared/sites.ts'
import { dateOf, hourStarts, spread, startOf, type Reader as ScreenReader, type Span } from '../app/reader/queries.ts'
import { byKind, KINDS, type Kind } from '../app/reader/work.ts'
import { cut, ownPage, wordsOf } from './ownPage.ts'
import { localDate, screens, Shown, things, ToolInputError, type ReadTool } from './assistantTools.ts'

const MINUTE = 60_000
const MOST_BLOCKS = 10
const MOST_GROUPS = 6
const TOP = 10
// As many as there are colours to tell apart.
const MOST_SLICES = 6
// The number page.css gives the colour each has on Today, where the last three are one grey.
const KIND_COLOR: Record<Kind, number> = { meetings: 1, code: 2, documents: 3, ai: 4, design: 5, web: 6, messages: 0, media: 7, other: 8 }
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const NAMES = { type: 'array', items: { type: 'string' } }
const SHOWS = ['text', 'total', 'groups', 'apps', 'sites', 'things', 'over_time', 'hours_of_day', 'own'] as const

export const PAGE_TOOL: ReadTool = {
  name: 'make_page',
  title: 'Make a page',
  description: [
    'Makes a page of charts and words from the person’s record, shown under your answer, where they can open it in a browser or save it as an HTML file. You choose what it shows and in what order; Daylens counts and draws it.',
    'from and to are local dates; leave them out for the whole record. Each block is one of these.',
    'total: all the time, and the days it is spread over. groups: how the time splits between kinds of work. Leave its groups out for Daylens’s own kinds, such as Documents, Code and Meetings, the ones they know from Today; name two to six of your own, each a list of apps and sites, only when they ask for particular ones, and then every moment counts once, a site before the app it was open in, and the rest is shown as Other; as is bar, pie or columns (how the split changed over time). apps: the longest apps, with a browser’s time under the sites it went to, or only the apps when sites is on the page too; sites: the longest sites; things: the longest pages, files and windows; for these three, as is bars or pie. over_time: the time on each day, week or month, as columns or a line. hours_of_day: when in the week it happens. text: a short paragraph of yours.',
    'own: your own design, when none of these can show what they asked for, such as a wall calendar, a timetable or a poster; give it html and css. html takes only plain tags (div, section, header, footer, h2, h3, p, span, b, i, small, ul, ol, li, table, tr, th, td) with class and these: data-each repeats an element for each day, week, month, weekday, hour, app, site or thing (page, file or window), one inside another if you like, with data-top for how many of the longest; data-app and data-site narrow it to some, separated by commas; data-show fills an empty element with its time, share (of all the time on the page), name, number (day of the month), weekday, days (how many) or icon. A day of from to to that is still to come is there too, with its time blank, so ask for the whole month and never write days in yourself. Each copy has --part in css, from 0 to 1 of the longest beside it, for a height, width or shade, and a day has --weekday, 1 for Monday, for its grid-column. A table is table, tbody, tr, td. css styles only your html: it loads nothing and holds no words or quotes, and @media is fine but no keyframes or fonts. It is about 640px wide, in light and dark, so no colour of your own is taken, only var(--text), var(--text-2), var(--line), var(--track), var(--bg-raised), var(--btn-primary) and var(--project-1) to var(--project-6); shade with color-mix() of one of them into var(--bg-raised), by --part times 60% so words on it can be read.',
    'app or site narrows total, apps, sites, things, over_time and hours_of_day to one of them. without leaves apps and sites out of the whole page. title is a block’s heading: say what it is about in a few words.',
    'Make one page for an answer, with everything on it. Never write an amount of time or a share in any text: Daylens fills in every number. Design it for the question: where time goes is Daylens’s own kinds, then what is behind them; a change is groups as columns; a habit is hours_of_day and over_time; one app or site is its total, over_time and things. Two to five blocks are plenty, with a sentence of text only where it adds something, never to explain how to read the page or what is left out of it.',
    'It gives back the numbers it shows, and any app or site it could not find.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 80 },
      from: DATE,
      to: DATE,
      without: { type: 'object', properties: { apps: NAMES, sites: NAMES }, additionalProperties: false },
      blocks: {
        type: 'array',
        minItems: 1,
        maxItems: MOST_BLOCKS,
        items: {
          type: 'object',
          properties: {
            show: { type: 'string', enum: [...SHOWS] },
            title: { type: 'string', maxLength: 80 },
            text: { type: 'string', maxLength: 600 },
            html: { type: 'string', maxLength: 12000 },
            css: { type: 'string', maxLength: 12000 },
            app: { type: 'string' },
            site: { type: 'string' },
            as: { type: 'string', enum: ['bar', 'bars', 'pie', 'columns', 'line'] },
            top: { type: 'integer', minimum: 1, maximum: 30 },
            groups: { type: 'array', minItems: 2, maxItems: MOST_GROUPS, items: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 40 }, apps: NAMES, sites: NAMES }, required: ['name'], additionalProperties: false } },
          },
          required: ['show'],
          additionalProperties: false,
        },
      },
    },
    required: ['title', 'blocks'],
    additionalProperties: false,
  },
  run(args, ctx, mark) {
    const sr = screens(ctx)
    const made = sr.read(() => pageOf(args, sr, sr.now()))
    const shown = new Shown()
    // Everything counted, named on the page or not: deleting any of it takes the answer that used it too.
    for (const x of made.counted) {
      shown.app(x.app_id)
      shown.site(x.site)
    }
    shown.logged(ctx, mark, 'make_page', startOf(made.page.from), startOf(made.page.to, 1))
    return told(made)
  },
}

export const AMOUNT = /\d[\d.,]*\s*(%|percent|h(ou)?rs?\b|h\b|m\b|min(ute)?s?\b)/i

function words(v: unknown, what: string, most: number): string {
  const text = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  if (!text) throw new ToolInputError(`${what} must be text`)
  if (AMOUNT.test(text)) throw new ToolInputError(`${what} has an amount in it; leave it out, since Daylens fills in every number`)
  return text.slice(0, most)
}

export const isSite = (x: Span, asked: string) => x.site !== null && (x.site === asked || x.site.endsWith(`.${asked}`) || siteTitle(x.site, x.url).toLowerCase() === asked)
export const isApp = (x: Span, asked: string) => x.app_id.toLowerCase() === asked || x.app_name.toLowerCase() === asked
// On Windows and Linux an app's id is its path, so only a site loses what follows a slash.
export const plainApp = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '')
export const plainSite = (v: unknown) => plainApp(v).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')

/** Whether a site is part of another. YouTube has all its addresses, but Gmail and Docs are not Google: people know them as things of their own. */
export const within = (site: string, root: string) => siteTitle(site) === siteTitle(root) || (site.endsWith(`.${root}`) && siteTitle(site) === site)

/** Whether a stretch is on a site: the one that goes by that address or name when there is one, else its parts. */
export function onSite(spans: readonly Span[], asked: string): (x: Span) => boolean {
  const name = siteTitle(asked).toLowerCase()
  const same = (x: Span) => x.site !== null && siteTitle(x.site, x.url).toLowerCase() === name
  return spans.some(same) ? same : (x) => isSite(x, asked)
}

/** What is left without some apps and sites, and what they are called. */
function leaveOut(spans: readonly Span[], v: { apps?: unknown; sites?: unknown } | undefined, missing: Set<string>): { spans: readonly Span[]; without: string[]; out: ReadonlySet<Span> } {
  const out = new Set<Span>()
  const without = new Set<string>()
  const drop = (names: unknown, plain: (n: unknown) => string, find: (asked: string) => Span[], called: (x: Span) => string) => {
    for (const asked of (Array.isArray(names) ? names : []).map(plain).filter(Boolean)) {
      const found = find(asked)
      if (found.length === 0) missing.add(asked)
      for (const x of found) (out.add(x), without.add(called(x)))
    }
  }
  drop(v?.sites, plainSite, (s) => {
    const exact = spans.some((x) => x.site === s)
    return spans.filter((x) => isSite(x, s) && (!exact || within(x.site!, s)))
  }, (x) => siteTitle(x.site!, x.url))
  drop(v?.apps, plainApp, (a) => spans.filter((x) => isApp(x, a)), (x) => x.app_name)
  return { spans: spans.filter((x) => !out.has(x)), without: [...without], out }
}

export function sum(spans: readonly Span[], of: (x: Span) => Omit<PageRow, 'ms'> | null): PageRow[] {
  const all = new Map<string, PageRow>()
  for (const x of spans) {
    const row = of(x)
    if (!row) continue
    // A site's addresses go by its one name.
    const key = row.site ? `\u0000${row.name}` : row.app_id!
    const had = all.get(key)
    if (had) had.ms += x.e - x.s
    else all.set(key, { ...row, ms: x.e - x.s })
  }
  return [...all.values()].sort((a, b) => b.ms - a.ms)
}

const byApp = (x: Span) => ({ name: x.app_name, app_id: x.app_id, site: null })
export const bySite = (x: Span) => (x.site ? { name: siteTitle(x.site, x.url), app_id: null, site: x.site } : null)
// A browser is only where something was open: its time belongs to the site.
export const byWhere = (x: Span) => bySite(x) ?? byApp(x)
export const time = (spans: readonly Span[]) => spans.reduce((n, x) => n + x.e - x.s, 0)

/** The columns [from, to) falls into: days for up to two months, weeks for about a year, else months. */
export function columns(from: string, to: number, as?: PageUnit): { unit: PageUnit; starts: number[] } {
  const days = Math.round((to - startOf(from)) / 86_400_000)
  const unit = as ?? (days <= 62 ? 'day' : days <= 400 ? 'week' : 'month')
  const starts: number[] = []
  for (let at = startOf(from); at < to; ) {
    starts.push(at)
    const d = new Date(at)
    at = unit === 'day' ? startOf(dateOf(at), 1) : unit === 'week' ? startOf(dateOf(at), 7 - ((d.getDay() + 6) % 7)) : new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()
  }
  return { unit, starts }
}

export const totalOf = (spans: readonly Span[], from: string, end: number): PageBlock & { show: 'total' } => ({ show: 'total', ms: time(spans), days: spread(spans, columns(from, end, 'day').starts).filter((ms) => ms > 0).length })

/** All the time in each column, and how much of it was `about`, when it is about something. */
export function overTime(spans: readonly Span[] | ((starts: number[]) => number[]), about: { spans: readonly Span[]; of: Omit<PageRow, 'ms'> } | null, from: string, end: number, title: string | ((unit: PageUnit) => string), as?: unknown): PageBlock & { show: 'over_time' } {
  const { unit, starts } = columns(from, end)
  const all = typeof spans === 'function' ? spans(starts) : spread(spans, starts)
  const part = about && spread(about.spans, starts)
  return { show: 'over_time', title: typeof title === 'string' ? title : title(unit), as: as === 'line' && starts.length > 2 ? 'line' : 'columns', unit, of: about?.of ?? null, columns: starts.map((s, i) => ({ from: dateOf(s), ms: all[i]!, part: part ? part[i]! : null })) }
}

/** The page these arguments ask for, as the record stands now but no later than `until`, and the names that match nothing in it. */
export function pageOf(args: Record<string, unknown>, sr: ScreenReader, until: number): { page: PageView; missing: string[]; counted: ReadonlySet<Span> } {
  const title = words(args.title, 'title', 80)
  const first = sr.firstDay()
  const from = args.from === undefined ? (first ?? dateOf(until)) : dateOf(Math.max(localDate(args.from, 'from'), first ? startOf(first) : 0))
  const to = args.to === undefined ? dateOf(until) : dateOf(Math.min(localDate(args.to, 'to'), until))
  if (from > to) throw new ToolInputError('to must not be before from, and from must not be in the future')
  const end = Math.min(startOf(to, 1), until)
  const all = sr.spans(startOf(from), end)
  if (all.length === 0) throw new ToolInputError('nothing was recorded in that time, so there is nothing to show')
  const missing = new Set<string>()
  const { spans, without, out } = leaveOut(all, args.without as { apps?: unknown; sites?: unknown } | undefined, missing)
  if (spans.length === 0) throw new ToolInputError('nothing is left once those are left out')
  if (!Array.isArray(args.blocks) || args.blocks.length === 0 || args.blocks.length > MOST_BLOCKS) throw new ToolInputError(`blocks must be a list of 1 to ${MOST_BLOCKS}`)

  const counted = new Set(out)
  const block = (b: Record<string, unknown>): PageBlock => {
    const show = SHOWS.find((s) => s === b?.show)
    if (!show) throw new ToolInputError(`show must be one of ${SHOWS.join(', ')}`)
    const heading = b.title === undefined ? null : words(b.title, 'a block’s title', 80)
    if (show === 'text') return { show, title: heading, text: words(b.text, 'text', 600) }
    if (show === 'own') {
      for (const x of spans) counted.add(x)
      // A calendar has its days to come, blank, up to a year of them.
      const last = args.to === undefined ? end : Math.max(end, Math.min(startOf(dateOf(localDate(args.to, 'to')), 1), startOf(dateOf(until), 366)))
      return ownPage(b, spans, from, { end, last }, (s) => things(sr, s), missing)
    }
    if (show === 'groups') {
      for (const x of spans) counted.add(x)
      return grouped(b.groups, b.as, heading ?? 'Where the time went')
    }
    const app = plainApp(b.app)
    const site = plainSite(b.site)
    const about = (site ? spans.filter(onSite(spans, site)) : spans).filter((x) => !app || isApp(x, app))
    if (about.length === 0) throw new ToolInputError(`nothing was recorded for ${String(b.site ?? b.app)} in that time`)
    for (const x of about) counted.add(x)
    if (show === 'total') return totalOf(about, from, end)
    const called = siteTitle(about[0]!.site ?? '', about[0]!.url)
    const named = site ? (called.toLowerCase() === site || about[0]!.site === site ? called : siteTitle(site)) : app ? about[0]!.app_name : null
    if (show === 'over_time') {
      return overTime(spans, named ? { spans: about, of: { name: named, app_id: site ? null : about[0]!.app_id, site: site ? about[0]!.site : null } } : null, from, end, heading ?? ((unit) => `${named ?? 'All your time'}, by ${unit}`), b.as)
    }
    if (show === 'hours_of_day') {
      const week = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
      for (const x of about.flatMap((x) => cut([x], hourStarts(x.s, x.e)).flat())) {
        const d = new Date(x.s)
        week[(d.getDay() + 6) % 7]![d.getHours()]! += x.e - x.s
      }
      return { show: 'hours', title: heading ?? 'When it happens', week }
    }
    const as = b.as === 'pie' ? 'pie' : 'bars'
    const most = Math.min(Number.isInteger(b.top) ? Math.max(b.top as number, 1) : TOP, as === 'pie' ? MOST_SLICES : 30)
    // Beside a list of the same time's sites, the apps are on their own, so no site shows twice.
    const besideSites = show === 'apps' && (args.blocks as Record<string, unknown>[]).some((x) => x?.show === 'sites' && plainApp(x.app) === app && plainSite(x.site) === site)
    const apps = besideSites ? about.filter((x) => !x.site) : []
    const all = (show === 'apps' ? sum(apps.length > 0 ? apps : about, byWhere) : show === 'sites' ? sum(about, bySite) : things(sr, about).map((t) => ({ name: t.title, app_id: t.site ? null : t.app_id, site: t.site, ms: t.ms })))
    const shown = all.filter((r) => r.ms >= MINUTE).slice(0, most)
    if (shown.length === 0) throw new ToolInputError(`there are no ${show} to show in that time`)
    // What was too short for a row still counts, so a pie adds up to the time it is of.
    const left = all.slice(shown.length)
    const kind = { apps: apps.length > 0 ? 'Apps' : 'Apps and sites', sites: 'Sites', things: 'Pages, files and windows' }[show]
    return { show: 'rows', title: heading ?? (named ? `${kind} in ${named}` : kind), as, rows: shown, rest: left.length > 0 ? { count: left.length, ms: left.reduce((n, r) => n + r.ms, 0) } : null }
  }

  const grouped = (v: unknown, as: unknown, heading: string): PageBlock => {
    const shares = v === undefined ? byKind(spans).filter((k) => k.ms >= MINUTE).map((k) => ({ name: k.name, spans: k.spans, color: KIND_COLOR[k.kind] })) : named(v)
    const rows = (g: { spans: Span[] }) => sum(g.spans, byWhere).filter((r) => r.ms >= MINUTE).slice(0, 4)
    const { unit, starts } = columns(from, end)
    const each = as === 'columns' && starts.length > 1 ? shares.map((g) => spread(g.spans, starts)) : null
    return {
      show: 'groups',
      title: heading,
      as: each ? 'columns' : as === 'pie' ? 'pie' : 'bar',
      groups: shares.map((g) => ({ name: g.name, ms: time(g.spans), color: g.color, rows: rows(g) })),
      over: each && { unit, columns: starts.map((at, i) => ({ from: dateOf(at), ms: each.map((ms) => ms[i]!) })) },
    }
  }

  const named = (v: unknown): { name: string; spans: Span[]; color: number }[] => {
    if (!Array.isArray(v) || v.length < 2 || v.length > MOST_GROUPS) throw new ToolInputError(`groups must be a list of 2 to ${MOST_GROUPS}`)
    const groups = v.map((g: Record<string, unknown>) => ({ name: words(g?.name, 'a group’s name', 40), apps: (Array.isArray(g.apps) ? g.apps : []).map(plainApp).filter(Boolean), sites: (Array.isArray(g.sites) ? g.sites : []).map(plainSite).filter(Boolean), spans: [] as Span[] }))
    for (const g of groups) {
      for (const a of g.apps) if (!all.some((x) => isApp(x, a))) missing.add(a)
      for (const s of g.sites) if (!all.some((x) => isSite(x, s))) missing.add(s)
    }
    const rest: Span[] = []
    // The narrowest name wins: a site's own address, then what it is part of, then the browser it was open in.
    for (const x of spans) (groups.find((g) => g.sites.some((s) => x.site === s)) ?? groups.find((g) => g.sites.some((s) => isSite(x, s))) ?? groups.find((g) => g.apps.some((a) => isApp(x, a))))?.spans.push(x) ?? rest.push(x)
    const kept = groups.filter((g) => g.spans.length > 0).sort((a, b) => time(b.spans) - time(a.spans))
    if (kept.length === 0) throw new ToolInputError('none of the apps or sites in the groups was used in that time')
    return [...kept.map((g, i) => ({ name: g.name, spans: g.spans, color: i + 1 })), ...(time(rest) >= MINUTE ? [{ name: KINDS.other.name, spans: rest, color: 0 }] : [])]
  }

  return { page: { title, from, to, without, blocks: (args.blocks as Record<string, unknown>[]).map(block) }, missing: [...missing], counted }
}

const hm = (ms: number) => {
  const m = Math.round(ms / MINUTE)
  return m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`
}

/** What the page shows, as the AI is told it, so what it says and what the person sees are the same numbers. */
function told({ page, missing }: { page: PageView; missing: string[] }): object {
  const all = page.blocks.map((b) => {
    if (b.show === 'own') return { shows: wordsOf(b.nodes, hm).replace(/\s+/g, ' ').trim().slice(0, 3000) }
    if (b.show === 'total') return { show: b.show, time: hm(b.ms), days: b.days }
    if (b.show === 'rows') return { title: b.title, rows: b.rows.map((r) => [r.name, hm(r.ms)]), ...(b.rest && { others: b.rest.count, others_time: hm(b.rest.ms) }) }
    if (b.show === 'groups') {
      const total = b.groups.reduce((n, g) => n + g.ms, 0)
      const { over } = b
      const most = (i: number) => over!.columns.reduce((x, c) => (c.ms[i]! > x.ms[i]! ? c : x))
      return { title: b.title, as: b.as, groups: b.groups.map((g, i) => [g.name, hm(g.ms), `${Math.round((g.ms / total) * 100)}%`, ...(over ? [`most in the ${over.unit} of ${most(i).from}, ${hm(most(i).ms[i]!)}`] : [])]) }
    }
    if (b.show === 'over_time') {
      const most = b.columns.reduce((x, c) => ((c.part ?? c.ms) > (x.part ?? x.ms) ? c : x))
      return { title: b.title, as: b.as, each: b.unit, most: [most.from, hm(most.part ?? most.ms)] }
    }
    return { title: b.title }
  })
  return { made: true, title: page.title, from: page.from, to: page.to, ...(page.without.length > 0 && { without: page.without }), shows: all, ...(missing.length > 0 && { not_found: missing }), note: 'The page is under your answer. Say what stands out in a sentence or two, with these numbers only.' }
}
