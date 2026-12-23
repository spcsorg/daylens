// A page's own design, written by the AI in a few plain tags. It is read here into a tree the app draws itself, so
// nothing the AI wrote ever reaches a browser as HTML, and every amount in it is counted here.
import type { OwnNode, PageBlock } from '../app/shared/page.ts'
import { siteTitle } from '../app/shared/sites.ts'
import { dateOf, hourStarts, startOf, type Span } from '../app/reader/queries.ts'
import { ToolInputError } from './assistantTools.ts'
import { AMOUNT, byWhere, bySite, columns, isApp, onSite, plainApp, plainSite, sum, time } from './chatPage.ts'

const TAGS = new Set(['div', 'section', 'header', 'footer', 'h2', 'h3', 'p', 'span', 'b', 'strong', 'i', 'em', 'small', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'br', 'hr'])
const ALONE = new Set(['br', 'hr'])
// What a browser would move or close by itself when it reads the saved page, so it would differ from the one in Chat.
const INSIDE: Record<string, string[]> = { li: ['ul', 'ol'], thead: ['table'], tbody: ['table'], tr: ['thead', 'tbody'], th: ['tr'], td: ['tr'] }
const ONLY: Record<string, string[]> = { ul: ['li'], ol: ['li'], table: ['thead', 'tbody'], thead: ['tr'], tbody: ['tr'], tr: ['th', 'td'] }
const INLINE = new Set(['span', 'b', 'strong', 'i', 'em', 'small', 'br'])
const EACH = ['day', 'week', 'month', 'weekday', 'hour', 'app', 'site', 'thing'] as const
const SHOW = ['time', 'share', 'name', 'number', 'weekday', 'days', 'icon'] as const
const ATTRIBUTES = new Set(['class', 'data-each', 'data-top', 'data-app', 'data-site', 'data-show'])
const MOST_CHARS = 12_000
const MOST_NODES = 6_000
const MOST_EACH = 20
const PIECE = /<!--[^]*?-->|<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z-]+="[^"<>]*")*)\s*\/?>|[^<]+/y
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '’', nbsp: '\u00a0', middot: '·', ndash: '–', mdash: '—', hellip: '…', rarr: '→', larr: '←', times: '×', bull: '•' }
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

interface Tag {
  tag: string
  at: Record<string, string>
  children: (Tag | string)[]
}

const refuse = (why: string): never => {
  throw new ToolInputError(why)
}

function parse(html: string): Tag {
  const root: Tag = { tag: '', at: {}, children: [] }
  const open = [root]
  const said: string[] = []
  let repeats = 0
  PIECE.lastIndex = 0
  while (PIECE.lastIndex < html.length) {
    const from = PIECE.lastIndex
    const m = PIECE.exec(html) ?? refuse(`html can’t be read from “${html.slice(from, from + 40)}”: only plain tags with class and data- attributes in double quotes`)
    const [piece, closing, tag, attributes] = m
    if (piece.startsWith('<!--')) continue
    const within = open.at(-1)!
    if (tag === undefined) {
      const text = piece.replace(/&(?:#(\d{1,6})|([a-z]+));/g, (all, code?: string, name?: string) => (code ? String.fromCodePoint(Number(code)) : (NAMED[name!] ?? all))).replace(/[ \t\r\n]+/g, ' ')
      if (text.trim()) said.push(text.trim())
      if (ONLY[within.tag]) {
        if (text.trim()) refuse(`<${within.tag}> holds only ${ONLY[within.tag]!.join(' or ')} in html`)
        continue
      }
      if (text !== ' ' || !piece.includes('\n')) within.children.push(text)
      continue
    }
    if (!TAGS.has(tag)) refuse(`<${tag}> can’t be in html; use ${[...TAGS].join(', ')}`)
    if (closing) {
      if (open.length === 1 || within.tag !== tag) refuse(`</${tag}> closes nothing in html`)
      open.pop()
      continue
    }
    const at = Object.fromEntries([...attributes!.matchAll(/([a-z-]+)="([^"]*)"/g)].map(([, name, value]) => (ATTRIBUTES.has(name!) ? [name, value] : refuse(`${name} can’t be in html; use class with css, or ${[...ATTRIBUTES].slice(1).join(', ')}`))))
    if (!(INSIDE[tag] ?? [within.tag]).includes(within.tag) || !(ONLY[within.tag] ?? [tag]).includes(tag)) refuse(`<${tag}> can’t be in <${within.tag || 'the page'}> in html; a table is table, tbody, tr, td, and li is in ul or ol`)
    if (!INLINE.has(tag) && open.some((o) => o.tag === 'p' || o.tag === 'h2' || o.tag === 'h3')) refuse(`<${tag}> can’t be inside a p or a heading in html; use div`)
    if (ALONE.has(tag) && at['data-show'] !== undefined) refuse(`<${tag}> can’t show anything; use span`)
    if (at['data-each'] !== undefined && ++repeats > MOST_EACH) refuse(`html can repeat at most ${MOST_EACH} elements with data-each`)
    const made: Tag = { tag, at, children: [] }
    within.children.push(made)
    if (!ALONE.has(tag)) open.push(made)
  }
  if (open.length > 1) refuse(`<${open.at(-1)!.tag}> is never closed in html`)
  const amount = said.map((x, i) => AMOUNT.exec(x) ?? (/^\d+([.,]\d+)*$/.test(x) ? withUnit(x, said[i + 1] ?? '') : null)).find(Boolean)
  if (amount) refuse(`“${amount[0]}” is an amount; use data-show, since Daylens fills in every number`)
  return root
}

/** A number on its own is an amount with the unit after it, as in a big 3 over a small “hours”. A year isn’t, before a heading such as “Hours by day” or the M of Monday. */
const withUnit = (n: string, next: string) => (/^(19|20)\d\d$/.test(n) && (next === 'M' || next.includes(' ')) ? null : AMOUNT.exec(`${n} ${next}`))

/** What part of the page an element is about. */
interface Scope {
  spans: readonly Span[]
  name: string
  // The day, week or month it begins, when it is one.
  start: number | null
  // The time it is within: a day repeated in a week is one of that week's.
  within: [number, number]
  row: { name: string; app_id: string | null; site: string | null } | null
  // A page, file or window: only how long it took is known here, not when.
  whole?: true
}

/** The stretches in each of the times that begin at `starts`, cut where one ends. */
export function cut(spans: readonly Span[], starts: readonly number[]): Span[][] {
  const out = starts.map((): Span[] => [])
  let i = 0
  for (const x of spans) {
    while (i + 1 < starts.length && starts[i + 1]! <= x.s) i++
    for (let k = i; k < starts.length && starts[k]! < x.e; k++) out[k]!.push({ ...x, s: Math.max(x.s, starts[k]!), e: Math.min(x.e, starts[k + 1] ?? x.e) })
  }
  return out
}

const hourOf = (h: number) => new Date(2026, 0, 1, h).toLocaleTimeString('en-US', { hour: 'numeric' })
const weekday = (at: number) => (new Date(at).getDay() + 6) % 7

export function ownPage(b: { html?: unknown; css?: unknown }, all: readonly Span[], from: string, { end, last }: { end: number; last: number }, things: (spans: readonly Span[]) => { title: string; app_id: string; site: string | null; ms: number }[], missing: Set<string>): PageBlock & { show: 'own' } {
  const css = b.css === undefined ? '' : b.css
  if (typeof b.html !== 'string' || typeof css !== 'string' || b.html.length > MOST_CHARS || css.length > MOST_CHARS) return refuse(`html and css must be text of at most ${MOST_CHARS} characters`)
  if (/[<\\]|@import|url\s*\(|image-set/i.test(css)) refuse('css can’t load anything or hold < or \\')
  // Words and numbers go in html, where they are checked, and any other rule with an @ would reach the whole app.
  if (/["']|counters?\s*\(|attr\s*\(/i.test(css.replace(/""|''/g, ''))) refuse('css can’t hold words, quotes, counters or attr; put words in html')
  if (/@(?!(media|supports|container)\b)/i.test(css)) refuse('css can use only @media, @supports and @container')
  // A colour of its own would be right in only one of light and dark.
  if (/#[\da-f]{3,8}\b|\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch|color|light-dark)a?\(|(?<![\w.-])(?:white|black)(?![\w-])/i.test(css)) refuse('css can’t hold colours of its own; use the var() ones, mixed with color-mix() for a shade')
  const total = time(all)
  let made = 0

  const each = (kind: string, top: string | undefined, { spans, within }: Scope): Scope[] => {
    if (kind === 'day' || kind === 'week' || kind === 'month') {
      const every = columns(from, last, kind).starts
      const starts = every.filter((at, i) => (every[i + 1] ?? last) > within[0] && at < within[1])
      const parts = cut(spans, starts)
      const said = (at: number) => new Date(at).toLocaleDateString('en-GB', kind === 'month' ? { month: 'long', year: 'numeric' } : { day: 'numeric', month: 'long' })
      return starts.map((start, i) => ({ spans: parts[i]!, name: said(start), start, within: [Math.max(start, within[0]), Math.min(starts[i + 1] ?? within[1], within[1])], row: null }))
    }
    if (kind === 'weekday' || kind === 'hour') {
      const hours = spans.flatMap((x) => cut([x], hourStarts(x.s, x.e)).flat())
      const of = kind === 'hour' ? (x: Span) => new Date(x.s).getHours() : (x: Span) => weekday(x.s)
      return Array.from({ length: kind === 'hour' ? 24 : 7 }, (_, n) => ({ spans: hours.filter((x) => of(x) === n), name: kind === 'hour' ? hourOf(n) : DAYS[n]!, start: null, within, row: null }))
    }
    const most = Math.min(Math.max(Number(top) || 10, 1), 50)
    if (kind === 'thing')
      return things(spans)
        .filter((t) => t.ms >= 60_000)
        .slice(0, most)
        .map((t) => ({ spans: [{ ...spans[0]!, s: 0, e: t.ms }], name: t.title, start: null, within, row: { name: t.title, app_id: t.site ? null : t.app_id, site: t.site }, whole: true }))
    if (kind !== 'app' && kind !== 'site') return refuse(`data-each must be one of ${EACH.join(', ')}`)
    const rows = sum(spans, kind === 'app' ? byWhere : bySite).filter((r) => r.ms >= 60_000)
    return rows.slice(0, most).map((row) => ({ spans: spans.filter((x) => (row.site ? x.site !== null && siteTitle(x.site, x.url) === row.name : x.app_id === row.app_id && x.site === null)), name: row.name, start: null, within, row }))
  }

  // Worked out once for each name: what it is in may be repeated for every day of the record.
  const known = new Map<string, (x: Span) => boolean>()
  const lookUp = (key: string, name: string, make: () => (x: Span) => boolean) => {
    if (!known.has(key)) {
      const is = make()
      if (!all.some(is)) missing.add(name)
      known.set(key, is)
    }
    return known.get(key)!
  }
  const names = (v: string | undefined) => (v ?? '').split(',').map((n) => n.trim()).filter(Boolean)
  const narrow = (at: Tag['at'], s: Scope): Scope => {
    const [apps, sites] = [names(at['data-app']), names(at['data-site'])]
    if (apps.length + sites.length === 0) return s
    if (s.whole) return refuse('data-app and data-site go outside a thing')
    const about = [...apps.map((a) => lookUp(`app ${a}`, a, () => (x) => isApp(x, plainApp(a)))), ...sites.map((n) => lookUp(`site ${n}`, n, () => onSite(all, plainSite(n))))]
    const spans = s.spans.filter((x) => about.some((is) => is(x)))
    return { ...s, spans, name: [...apps, ...sites.map((n) => siteTitle(plainSite(n)))].join(', ') }
  }

  const shown = (what: string, s: Scope): OwnNode => {
    const ms = time(s.spans)
    if (s.within[0] >= end && (what === 'time' || what === 'share' || what === 'days')) return ''
    if (what === 'time') return { ms }
    if (what === 'share') return `${total ? Math.round((ms / total) * 100) : 0}%`
    if (what === 'name') return s.name
    if (what === 'number') return s.start === null ? '' : String(new Date(s.start).getDate())
    if (what === 'weekday') return s.start === null ? s.name : DAYS[weekday(s.start)]!.slice(0, 3)
    if (what === 'days' && !s.whole) return String(new Set(s.spans.flatMap((x) => [dateOf(x.s), dateOf(x.e - 1)])).size)
    if (what === 'icon') return s.row ? { icon: s.row } : ''
    return refuse(s.whole ? 'a thing shows its time, share, name or icon' : `data-show must be one of ${SHOW.join(', ')}`)
  }

  const draw = (t: Tag, s: Scope, vars?: Record<string, number>): OwnNode => {
    if (++made > MOST_NODES) refuse('html makes too many elements; repeat over weeks or months, or show fewer')
    const what = t.at['data-show']
    if (what !== undefined && t.children.length > 0) refuse('an element with data-show must be empty')
    return { tag: t.tag, class: t.at.class ?? '', ...(vars && { vars }), children: what === undefined ? fill(t, s) : [shown(what, s)] }
  }

  const fill = (t: Tag, s: Scope): OwnNode[] =>
    t.children.flatMap((c): OwnNode[] => {
      if (typeof c === 'string') return [c]
      const about = narrow(c.at, s)
      const kind = c.at['data-each']
      if (kind === undefined) return [draw(c, about)]
      if (s.whole) return refuse('nothing can be repeated inside a thing')
      const copies = each(kind, c.at['data-top'], about)
      const longest = Math.max(1, ...copies.map((x) => time(x.spans)))
      return copies.map((x) => draw(c, x, { '--part': time(x.spans) / longest, ...(x.start !== null && { '--weekday': weekday(x.start) + 1 }) }))
    })

  return { show: 'own', css, nodes: fill(parse(b.html), { spans: all, name: '', start: startOf(from), within: [startOf(from), last], row: null }) }
}

/** The page as words, so what the AI says of it is what it shows. */
export const wordsOf = (nodes: readonly OwnNode[], hm: (ms: number) => string): string =>
  nodes.map((n) => (typeof n === 'string' ? n : 'ms' in n ? hm(n.ms) : 'icon' in n ? '' : `${wordsOf(n.children, hm)} `)).join('')
