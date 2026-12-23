// A page Chat made, drawn. PageCard shows it in an answer, and pageDocument makes the same thing a file.
import { createElement, useId, useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import type { OwnNode, PageBlock, PageRow, PageUnit, PageView } from '../../../../shared/page.ts'
import { dayMonth, duration, hourLabel, longDay, shortDay } from '../../lib/format.ts'
import { AppIcon, SiteIcon } from '../../ui/records.tsx'
import { useOwnColor } from '../../ui/ownColor.ts'
import { axisMarks } from '../today/appTiles.ts'
import './page.css'

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const PLOT = 150

const RowIcon = ({ r, size = 20 }: { r: PageRow; size?: number }) => (r.site ? <SiteIcon site={r.site} size={size} /> : <AppIcon id={r.app_id} name={r.name} size={size} />)
const share = (ms: number, of: number) => `${Math.round((ms / of) * 100)}%`

export function Page({ page }: { page: PageView }) {
  return (
    <article className="pg">
      <header>
        <h1>{page.title}</h1>
        <p>
          {page.from === page.to ? longDay(page.from) : `${dayMonth(page.from)}${page.from.slice(0, 4) === page.to.slice(0, 4) ? '' : ` ${page.from.slice(0, 4)}`} – ${dayMonth(page.to)} ${page.to.slice(0, 4)}`}
          {page.without.length > 0 && ` · Without ${page.without.join(', ')}`}
        </p>
      </header>
      <Blocks blocks={page.blocks} />
    </article>
  )
}

type OpenAt = (unit: PageUnit, date: string) => void

/** `plot` is how tall its charts are. With `onOpen`, a bar shows its day and time, and opens it. */
export function Blocks({ blocks, plot = PLOT, onOpen }: { blocks: PageBlock[]; plot?: number; onOpen?: OpenAt }) {
  return blocks.map((b, i) => (
    <section key={i}>
      {'title' in b && b.title && <h2>{b.title}</h2>}
      <Block b={b} plot={plot} onOpen={onOpen} />
    </section>
  ))
}

function Block({ b, plot, onOpen }: { b: PageBlock; plot: number; onOpen?: OpenAt }) {
  if (b.show === 'text') return <p className="pg-text">{b.text}</p>
  if (b.show === 'total')
    return (
      <p className="pg-total">
        <strong>{duration(b.ms)}</strong>
        <span>{b.days === 1 ? 'in one day' : `over ${b.days} days, ${duration(b.ms / b.days)} a day`}</span>
      </p>
    )
  if (b.show === 'rows' && b.as === 'pie') {
    const slices = [...b.rows.map((r, i) => ({ ...r, color: i + 1 })), ...(b.rest ? [{ name: `${b.rest.count} more`, app_id: null, site: null, ms: b.rest.ms, color: 0 }] : [])]
    return (
      <Pie slices={slices}>
        {(r) => (
          <>
            {r.color > 0 && <RowIcon r={r} size={18} />}
            <span className="pg-name grow" title={r.name}>{r.name}</span>
          </>
        )}
      </Pie>
    )
  }
  if (b.show === 'rows')
    return (
      <div className="pg-rows">
        {b.rows.map((r, i) => (
          <div key={i} className="pg-row">
            <RowIcon r={r} />
            <span className="pg-name" title={r.name}>{r.name}</span>
            <span className="pg-track">
              <span style={{ width: `${(r.ms / b.rows[0]!.ms) * 100}%` }} />
            </span>
            <span className="pg-ms">{duration(r.ms)}</span>
          </div>
        ))}
        {b.rest && (
          <p className="pg-rest">
            {b.rest.count} more, {duration(b.rest.ms)}
          </p>
        )}
      </div>
    )
  if (b.show === 'groups') {
    const total = b.groups.reduce((n, g) => n + g.ms, 0)
    if (b.as === 'pie')
      return (
        <Pie slices={b.groups}>
          {(g) => (
            <>
              <span className="pg-name grow">{g.name}</span>
              <Icons rows={g.rows} />
            </>
          )}
        </Pie>
      )
    return (
      <>
        {b.over ? (
          <Stacked over={b.over} groups={b.groups} plot={plot} />
        ) : (
          <div className="pg-split" aria-hidden="true">
            {b.groups.map((g, i) => (
              <span key={i} data-color={g.color} style={{ flexGrow: g.ms }} />
            ))}
          </div>
        )}
        {b.groups.map((g, i) => (
          <div key={i} className="pg-group">
            <span className="pg-dot" data-color={g.color} />
            <span className="pg-name">{g.name}</span>
            <Icons rows={g.rows} />
            <span className="grow" />
            <span className="pg-share">{share(g.ms, total)}</span>
            <span className="pg-ms">{duration(g.ms)}</span>
          </div>
        ))}
      </>
    )
  }
  if (b.show === 'own') return <Own b={b} />
  return b.show === 'over_time' ? <OverTime b={b} plot={plot} onOpen={onOpen} /> : <Hours b={b} />
}

/** The AI's design. Its styles are read as a sheet and written back, so none can end early
 * and reach past it, and the box that holds them in is outside what they can style. */
function Own({ b }: { b: Extract<PageBlock, { show: 'own' }> }) {
  const id = useId()
  const css = useMemo(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(b.css)
    return `@scope (.pg-own > [data-own="${id}"]) {\n${[...sheet.cssRules].map((r) => r.cssText).join('\n')}\n}`
  }, [b.css, id])
  const draw = (n: OwnNode, i: number): ReactNode => {
    if (typeof n === 'string') return n
    if ('ms' in n) return duration(n.ms)
    if ('icon' in n) return <RowIcon key={i} r={{ ...n.icon, ms: 0 }} />
    return createElement(n.tag, { key: i, className: n.class || undefined, style: n.vars as CSSProperties }, ...(n.children.length ? n.children.map(draw) : []))
  }
  return (
    <div className="pg-own">
      <style>{css}</style>
      <div data-own={id}>{b.nodes.map(draw)}</div>
    </div>
  )
}

const Icons = ({ rows }: { rows: PageRow[] }) => (
  <span className="pg-icons" title={rows.map((r) => `${r.name}, ${duration(r.ms)}`).join('\n')}>
    {rows.map((r, i) => (
      <RowIcon key={i} r={r} size={18} />
    ))}
  </span>
)

/** A ring with its total in the middle, and what each part is beside it. */
function Pie<T extends { ms: number; color: number }>({ slices, children }: { slices: T[]; children: (s: T) => ReactNode }) {
  const total = slices.reduce((n, s) => n + s.ms, 0)
  let before = 0
  return (
    <div className="pg-pie">
      <div className="pg-ring">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          {slices.map((s, i) => {
            const part = (s.ms / total) * 100
            const from = before
            before += part
            // A sliver of space between two, but never so much that a small one goes.
            return <circle key={i} data-color={s.color} cx="50" cy="50" r="42" pathLength="100" strokeDasharray={`${slices.length > 1 ? Math.max(part - 0.8, part / 2) : 100} 100`} transform={`rotate(${from * 3.6} 50 50)`} />
          })}
        </svg>
        <strong>{duration(total)}</strong>
      </div>
      <div className="pg-parts">
        {slices.map((s, i) => (
          <div key={i} className="pg-group">
            <span className="pg-dot" data-color={s.color} />
            {children(s)}
            <span className="pg-share">{share(s.ms, total)}</span>
            <span className="pg-ms">{duration(s.ms)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

const columnLabel = (unit: PageUnit, from: string) => (unit === 'month' ? dayMonth(from).replace(/^\d+ /, '').slice(0, 3) : dayMonth(from).replace(/^(\d+ \p{L}{3}).*/u, '$1'))

const mostIn = (unit: PageUnit, from: string) => `${unit === 'day' ? 'on' : `in the ${unit} of`} ${dayMonth(from)}`

/** The marks behind a chart whose tallest column is `max`, and how high an amount stands in it. */
function scale(max: number, plot: number) {
  const marks = axisMarks(max)
  const top = Math.max(max, marks.at(-1)!)
  return { marks, height: (ms: number) => (ms / top) * plot }
}

const Marks = ({ marks, height }: ReturnType<typeof scale>) =>
  [0, ...marks].map((ms) => (
    <span key={ms} className="pg-mark" style={{ bottom: 24 + height(ms) }}>
      {ms > 0 && duration(ms)}
    </span>
  ))

function Stacked({ over, groups, plot }: { over: NonNullable<Extract<PageBlock, { show: 'groups' }>['over']>; groups: { name: string; color: number }[]; plot: number }) {
  const s = scale(Math.max(...over.columns.map((c) => c.ms.reduce((n, ms) => n + ms, 0))), plot)
  const every = Math.ceil(over.columns.length / 8)
  return (
    <div className="pg-plot pg-stacked" role="img" aria-label={groups.map((g, k) => { const c = over.columns.reduce((x, c) => (c.ms[k]! > x.ms[k]! ? c : x)); return `${g.name}: most ${mostIn(over.unit, c.from)}, ${duration(c.ms[k]!)}` }).join('. ')} style={{ height: plot + 24 }}>
      <Marks {...s} />
      <div className="pg-columns">
        {over.columns.map((c, i) => (
          <span key={c.from} className="pg-column" title={[columnLabel(over.unit, c.from), ...groups.flatMap((g, k) => (c.ms[k]! > 0 ? [`${g.name}, ${duration(c.ms[k]!)}`] : []))].join('\n')}>
            <span className="pg-bar">
              {groups.map((g, k) => c.ms[k]! > 0 && <span key={k} data-color={g.color} style={{ height: s.height(c.ms[k]!) }} />)}
            </span>
            {i % every === 0 && <span className="pg-date">{columnLabel(over.unit, c.from)}</span>}
          </span>
        ))}
      </div>
    </div>
  )
}

const columnName = (unit: PageUnit, from: string) => (unit === 'day' ? `${shortDay(from).slice(0, 3)} ${columnLabel(unit, from)}` : unit === 'week' ? `Week of ${dayMonth(from)}` : dayMonth(from).replace(/^\d+ /, ''))

function OverTime({ b, plot, onOpen }: { b: Extract<PageBlock, { show: 'over_time' }>; plot: number; onOpen?: OpenAt }) {
  const [at, setAt] = useState<number | null>(null)
  // A page keeps the app's own ink, in Chat and in its file.
  const color = useOwnColor(onOpen ? b.of : null)
  const over = at === null ? undefined : b.columns[at]
  const s = scale(Math.max(...b.columns.map((c) => (b.as === 'line' ? (c.part ?? c.ms) : c.ms))), plot)
  // As many dates as fit without touching.
  const every = Math.ceil(b.columns.length / 8)
  const label = (from: string) => columnLabel(b.unit, from)
  const amount = (c: (typeof b.columns)[number]) => c.part ?? c.ms
  // One stop for Tab, and the arrows move between the bars.
  const stop = over && amount(over) > 0 ? at : b.columns.findLastIndex((c) => amount(c) > 0)
  const onArrow = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    let to = e.currentTarget as Element | null
    do to = e.key === 'ArrowLeft' ? to!.previousElementSibling : to!.nextElementSibling
    while (to instanceof HTMLButtonElement && to.disabled)
    if (to instanceof HTMLButtonElement) to.focus()
  }
  const line = b.columns.map((c, i) => `${i + 0.5},${plot - s.height(c.part ?? c.ms)}`)
  const most = b.columns.reduce((x, c) => ((c.part ?? c.ms) > (x.part ?? x.ms) ? c : x))
  return (
    <div className="pg-plot" role={onOpen ? 'group' : 'img'} aria-label={`Most ${mostIn(b.unit, most.from)}, ${duration(most.part ?? most.ms)}`} style={{ height: plot + 24, '--bar': color } as CSSProperties}>
      <Marks {...s} />
      {b.as === 'line' && (
        <svg className="pg-line" viewBox={`0 0 ${b.columns.length} ${plot}`} preserveAspectRatio="none" style={{ height: plot }}>
          <polygon points={`0.5,${plot} ${line.join(' ')} ${b.columns.length - 0.5},${plot}`} />
          <polyline points={line.join(' ')} />
        </svg>
      )}
      <div className="pg-columns">
        {b.columns.map((c, i) => {
          const column = (
            <>
              {b.as === 'columns' && (
                <span className="pg-bar" data-quiet={c.part !== null || undefined} style={{ height: s.height(c.ms) }}>
                  {c.part !== null && c.ms > 0 && <span style={{ height: `${(c.part / c.ms) * 100}%` }} />}
                </span>
              )}
              {i % every === 0 && <span className="pg-date">{label(c.from)}</span>}
            </>
          )
          const said = `${columnName(b.unit, c.from)}, ${duration(c.part ?? c.ms)}`
          return onOpen ? (
            <button key={c.from} type="button" className="pg-column" tabIndex={i === stop ? 0 : -1} aria-label={said} disabled={amount(c) === 0} onClick={() => onOpen(b.unit, c.from)} onKeyDown={onArrow} onPointerEnter={() => setAt(i)} onPointerLeave={() => setAt(null)} onFocus={() => setAt(i)} onBlur={() => setAt(null)}>
              {column}
            </button>
          ) : (
            <span key={c.from} className="pg-column" title={said}>
              {column}
            </span>
          )
        })}
        {over && amount(over) > 0 && (
          <span className="pg-tip" aria-hidden="true" style={{ bottom: 30 + s.height(over.ms), left: `clamp(64px, ${((at! + 0.5) / b.columns.length) * 100}%, 100% - 64px)` }}>
            {columnName(b.unit, over.from)} <strong>{duration(over.part ?? over.ms)}</strong>
          </span>
        )}
      </div>
    </div>
  )
}

function Hours({ b }: { b: Extract<PageBlock, { show: 'hours' }> }) {
  const max = Math.max(...b.week.flat())
  const hour = (h: number) => hourLabel(new Date(2026, 0, 1, h).getTime())
  const [day, at] = b.week.flatMap((hours, d) => hours.map((ms, h) => [d, h, ms] as const)).reduce((x, c) => (c[2] > x[2] ? c : x))
  return (
    <div className="pg-hours" role="img" aria-label={`Most on ${WEEK[day]} at ${hour(at)}`}>
      {b.week.map((hours, d) => (
        <div key={d} className="pg-day">
          <span>{WEEK[d]}</span>
          {hours.map((ms, h) => (
            <span key={h} className="pg-cell" title={ms > 0 ? `${WEEK[d]} ${hour(h)}, ${duration(ms)}` : undefined} style={ms > 0 ? { background: `color-mix(in srgb, var(--work-1) ${Math.round(18 + 82 * (ms / max))}%, var(--bg-raised))` } : undefined} />
          ))}
        </div>
      ))}
      <div className="pg-day pg-clock" aria-hidden="true">
        <span />
        {[0, 6, 12, 18].map((h) => (
          <span key={h}>{hour(h)}</span>
        ))}
      </div>
    </div>
  )
}
