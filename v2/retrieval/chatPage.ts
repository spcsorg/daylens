// Works out a page the AI asked for. It names what to show and writes the words; every amount on it is counted here,
// from the same stretches of time as the Apps screen, so none can be the AI's.
import type { PageBlock, PageRow, PageView } from '../app/shared/page.ts'
import { siteTitle } from '../app/shared/siteTitle.ts'
import { dateOf, hourStarts, spread, startOf, type Reader as ScreenReader, type Span } from '../app/reader/queries.ts'
import { localDate, screens, Shown, things, ToolInputError, type ReadTool } from './assistantTools.ts'

const MINUTE = 60_000
const MOST_BLOCKS = 10
const MOST_GROUPS = 6
const TOP = 10
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const NAMES = { type: 'array', items: { type: 'string' } }
const SHOWS = ['text', 'total', 'groups', 'apps', 'sites', 'things', 'over_time', 'hours_of_day'] as const

export const PAGE_TOOL: ReadTool = {
  name: 'make_page',
  title: 'Make a page',
  description: [
    'Makes a page of charts and words from the person’s record, shown under your answer, where they can open it in a browser or save it as an HTML file. You choose what it shows and in what order; Daylens counts and draws it.',
    'from and to are local dates; leave them out for the whole record. Each block is one of these.',
    'total: all the time, and the days it is spread over. groups: how the time splits between two to six groups you name, each a list of apps and sites; every moment counts once, a site before the app it was open in, and the rest is shown as everything else. apps, sites or things: the longest ones, as bars; things are pages, files and windows. over_time: the time on each day, week or month. hours_of_day: when in the week it happens. text: a short paragraph of yours.',
    'app or site narrows apps, sites, things, over_time and hours_of_day to one of them. title is a block’s heading: say what it is about in a few words.',
    'Make one page for an answer, with everything on it. Never write an amount of time or a share in any text: Daylens fills in every number. A good page about where time goes is total, groups, over_time, apps, sites, in that order, with a sentence of text only where it adds something.',
    'It gives back the numbers it shows, and any app or site it could not find.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 80 },
      from: DATE,
      to: DATE,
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
            app: { type: 'string' },
            site: { type: 'string' },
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

const AMOUNT = /\d[\d.,]*\s*(%|percent|h(ou)?rs?\b|h\b|m\b|min(ute)?s?\b)/i

function words(v: unknown, what: string, most: number): string {
  const text = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  if (!text) throw new ToolInputError(`${what} must be text`)
  if (AMOUNT.test(text)) throw new ToolInputError(`${what} has an amount in it; leave it out, since Daylens fills in every number`)
  return text.slice(0, most)
}

const isSite = (x: Span, asked: string) => x.site !== null && (x.site === asked || x.site.endsWith(`.${asked}`) || siteTitle(x.site).toLowerCase() === asked)
const isApp = (x: Span, asked: string) => x.app_id.toLowerCase() === asked || x.app_name.toLowerCase() === asked
// On Windows and Linux an app's id is its path, so only a site loses what follows a slash.
const plainApp = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '')
const plainSite = (v: unknown) => plainApp(v).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')

/** The stretches on a site: its own address when there is one, else its parts and what people call it. */
const onSite = (spans: readonly Span[], asked: string) => (spans.some((x) => x.site === asked) ? spans.filter((x) => x.site === asked) : spans.filter((x) => isSite(x, asked)))

function sum(spans: readonly Span[], of: (x: Span) => Omit<PageRow, 'ms'> | null): PageRow[] {
  const all = new Map<string, PageRow>()
  for (const x of spans) {
    const row = of(x)
    if (!row) continue
    const key = `${row.site ?? ''}\u0000${row.site ? '' : row.app_id}`
    const had = all.get(key)
    if (had) had.ms += x.e - x.s
    else all.set(key, { ...row, ms: x.e - x.s })
  }
  return [...all.values()].sort((a, b) => b.ms - a.ms)
}

const byApp = (x: Span) => ({ name: x.app_name, app_id: x.app_id, site: null })
const bySite = (x: Span) => (x.site ? { name: siteTitle(x.site), app_id: null, site: x.site } : null)
const time = (spans: readonly Span[]) => spans.reduce((n, x) => n + x.e - x.s, 0)

/** The columns [from, to) falls into: days for up to two months, weeks for about a year, else months. */
function columns(from: string, to: number, as?: 'day'): { unit: 'day' | 'week' | 'month'; starts: number[] } {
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

/** The page these arguments ask for, as the record stands now but no later than `until`, and the names that match nothing in it. */
export function pageOf(args: Record<string, unknown>, sr: ScreenReader, until: number): { page: PageView; missing: string[]; counted: ReadonlySet<Span> } {
  const title = words(args.title, 'title', 80)
  const first = sr.firstDay()
  const from = args.from === undefined ? (first ?? dateOf(until)) : dateOf(Math.max(localDate(args.from, 'from'), first ? startOf(first) : 0))
  const to = args.to === undefined ? dateOf(until) : dateOf(Math.min(localDate(args.to, 'to'), until))
  if (from > to) throw new ToolInputError('to must not be before from, and from must not be in the future')
  const end = Math.min(startOf(to, 1), until)
  const spans = sr.spans(startOf(from), end)
  if (spans.length === 0) throw new ToolInputError('nothing was recorded in that time, so there is nothing to show')
  if (!Array.isArray(args.blocks) || args.blocks.length === 0 || args.blocks.length > MOST_BLOCKS) throw new ToolInputError(`blocks must be a list of 1 to ${MOST_BLOCKS}`)

  const missing = new Set<string>()
  const counted = new Set<Span>()
  const block = (b: Record<string, unknown>): PageBlock => {
    const show = SHOWS.find((s) => s === b?.show)
    if (!show) throw new ToolInputError(`show must be one of ${SHOWS.join(', ')}`)
    const heading = b.title === undefined ? null : words(b.title, 'a block’s title', 80)
    if (show === 'text') return { show, title: heading, text: words(b.text, 'text', 600) }
    if (show === 'total' || show === 'groups') for (const x of spans) counted.add(x)
    if (show === 'total') return { show, ms: time(spans), days: spread(spans, columns(from, end, 'day').starts).filter((ms) => ms > 0).length }
    if (show === 'groups') return grouped(b.groups, heading ?? 'Where the time went')
    const app = plainApp(b.app)
    const site = plainSite(b.site)
    const about = (site ? onSite(spans, site) : spans).filter((x) => !app || isApp(x, app))
    if (about.length === 0) throw new ToolInputError(`nothing was recorded for ${String(b.site ?? b.app)} in that time`)
    for (const x of about) counted.add(x)
    const called = siteTitle(about[0]!.site ?? '')
    const named = site ? (called.toLowerCase() === site ? called : siteTitle(site)) : app ? about[0]!.app_name : null
    if (show === 'over_time') {
      const { unit, starts } = columns(from, end)
      const [all, part] = [spread(spans, starts), named ? spread(about, starts) : null]
      return { show, title: heading ?? `${named ?? 'All your time'}, by ${unit}`, unit, columns: starts.map((s, i) => ({ from: dateOf(s), ms: all[i]!, part: part ? part[i]! : null })) }
    }
    if (show === 'hours_of_day') {
      const week = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
      for (const x of about)
        for (const h of hourStarts(x.s, x.e)) {
          const d = new Date(h)
          week[(d.getDay() + 6) % 7]![d.getHours()]! += Math.max(0, Math.min(x.e, h + 3_600_000) - Math.max(x.s, h))
        }
      return { show: 'hours', title: heading ?? 'When it happens', week }
    }
    const most = Number.isInteger(b.top) ? Math.min(Math.max(b.top as number, 1), 30) : TOP
    const all = (show === 'apps' ? sum(about, byApp) : show === 'sites' ? sum(about, bySite) : things(sr, about).map((t) => ({ name: t.title, app_id: t.site ? null : t.app_id, site: t.site, ms: t.ms }))).filter((r) => r.ms >= MINUTE)
    if (all.length === 0) throw new ToolInputError(`there are no ${show} to show in that time`)
    const left = all.slice(most)
    const kind = { apps: 'Apps', sites: 'Sites', things: 'Pages, files and windows' }[show]
    return { show: 'rows', title: heading ?? (named ? `${kind} in ${named}` : kind), rows: all.slice(0, most), rest: left.length > 0 ? { count: left.length, ms: left.reduce((n, r) => n + r.ms, 0) } : null }
  }

  const grouped = (v: unknown, heading: string): PageBlock => {
    if (!Array.isArray(v) || v.length < 2 || v.length > MOST_GROUPS) throw new ToolInputError(`groups must be a list of 2 to ${MOST_GROUPS}`)
    const groups = v.map((g: Record<string, unknown>) => ({ name: words(g?.name, 'a group’s name', 40), apps: (Array.isArray(g.apps) ? g.apps : []).map(plainApp).filter(Boolean), sites: (Array.isArray(g.sites) ? g.sites : []).map(plainSite).filter(Boolean), spans: [] as Span[] }))
    for (const g of groups) {
      for (const a of g.apps) if (!spans.some((x) => isApp(x, a))) missing.add(a)
      for (const s of g.sites) if (!spans.some((x) => isSite(x, s))) missing.add(s)
    }
    const rest: Span[] = []
    // The narrowest name wins: a site's own address, then what it is part of, then the browser it was open in.
    for (const x of spans) (groups.find((g) => g.sites.some((s) => x.site === s)) ?? groups.find((g) => g.sites.some((s) => isSite(x, s))) ?? groups.find((g) => g.apps.some((a) => isApp(x, a))))?.spans.push(x) ?? rest.push(x)
    const kept = groups.filter((g) => g.spans.length > 0).sort((a, b) => time(b.spans) - time(a.spans))
    if (kept.length === 0) throw new ToolInputError('none of the apps or sites in the groups was used in that time')
    const rows = (g: { sites: string[]; spans: Span[] }) => sum(g.spans, (x) => (g.sites.some((s) => isSite(x, s)) ? bySite(x) : byApp(x))).filter((r) => r.ms >= MINUTE).slice(0, 4)
    return {
      show: 'groups',
      title: heading,
      groups: [
        ...kept.map((g, i) => ({ name: g.name, ms: time(g.spans), color: i + 1, rows: rows(g) })),
        ...(time(rest) >= MINUTE ? [{ name: 'Everything else', ms: time(rest), color: 0, rows: rows({ sites: [], spans: rest }) }] : []),
      ],
    }
  }

  return { page: { title, from, to, blocks: (args.blocks as Record<string, unknown>[]).map(block) }, missing: [...missing], counted }
}

const hm = (ms: number) => {
  const m = Math.round(ms / MINUTE)
  return m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`
}

/** What the page shows, as the AI is told it, so what it says and what the person sees are the same numbers. */
function told({ page, missing }: { page: PageView; missing: string[] }): object {
  const all = page.blocks.map((b) => {
    if (b.show === 'total') return { show: b.show, time: hm(b.ms), days: b.days }
    if (b.show === 'rows') return { title: b.title, rows: b.rows.map((r) => [r.name, hm(r.ms)]), ...(b.rest && { others: b.rest.count, others_time: hm(b.rest.ms) }) }
    if (b.show === 'groups') {
      const total = b.groups.reduce((n, g) => n + g.ms, 0)
      return { title: b.title, groups: b.groups.map((g) => [g.name, hm(g.ms), `${Math.round((g.ms / total) * 100)}%`]) }
    }
    if (b.show === 'over_time') {
      const most = b.columns.reduce((x, c) => ((c.part ?? c.ms) > (x.part ?? x.ms) ? c : x))
      return { title: b.title, each: b.unit, most: [most.from, hm(most.part ?? most.ms)] }
    }
    return { title: b.title }
  })
  return { made: true, title: page.title, from: page.from, to: page.to, shows: all, ...(missing.length > 0 && { not_found: missing }), note: 'The page is under your answer. Say what stands out in a sentence or two, with these numbers only.' }
}
