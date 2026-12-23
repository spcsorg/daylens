// A page Chat made, drawn. PageCard shows it in an answer, and pageDocument makes the same thing a file.
import type { PageBlock, PageRow, PageView } from '../../../../shared/page.ts'
import { dayMonth, duration, hourLabel, longDay } from '../../lib/format.ts'
import { AppIcon, SiteIcon } from '../../ui/records.tsx'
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
        <p>{page.from === page.to ? longDay(page.from) : `${dayMonth(page.from)}${page.from.slice(0, 4) === page.to.slice(0, 4) ? '' : ` ${page.from.slice(0, 4)}`} – ${dayMonth(page.to)} ${page.to.slice(0, 4)}`}</p>
      </header>
      <Blocks blocks={page.blocks} />
    </article>
  )
}

export function Blocks({ blocks }: { blocks: PageBlock[] }) {
  return blocks.map((b, i) => (
    <section key={i}>
      {'title' in b && b.title && <h2>{b.title}</h2>}
      <Block b={b} />
    </section>
  ))
}

function Block({ b }: { b: PageBlock }) {
  if (b.show === 'text') return <p className="pg-text">{b.text}</p>
  if (b.show === 'total')
    return (
      <p className="pg-total">
        <strong>{duration(b.ms)}</strong>
        <span>{b.days === 1 ? 'in one day' : `over ${b.days} days, ${duration(b.ms / b.days)} a day`}</span>
      </p>
    )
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
    return (
      <>
        <div className="pg-split" aria-hidden="true">
          {b.groups.map((g, i) => (
            <span key={i} data-color={g.color} style={{ flexGrow: g.ms }} />
          ))}
        </div>
        {b.groups.map((g, i) => (
          <div key={i} className="pg-group">
            <span className="pg-dot" data-color={g.color} />
            <span className="pg-name">{g.name}</span>
            <span className="pg-icons" title={g.rows.map((r) => `${r.name}, ${duration(r.ms)}`).join('\n')}>
              {g.rows.map((r, k) => (
                <RowIcon key={k} r={r} size={18} />
              ))}
            </span>
            <span className="pg-share">{share(g.ms, total)}</span>
            <span className="pg-ms">{duration(g.ms)}</span>
          </div>
        ))}
      </>
    )
  }
  return b.show === 'over_time' ? <OverTime b={b} /> : <Hours b={b} />
}

function OverTime({ b }: { b: Extract<PageBlock, { show: 'over_time' }> }) {
  const max = Math.max(...b.columns.map((c) => c.ms))
  const marks = axisMarks(max)
  const top = Math.max(max, marks.at(-1)!)
  // As many dates as fit without touching.
  const every = Math.ceil(b.columns.length / 8)
  const label = (from: string) => (b.unit === 'month' ? dayMonth(from).replace(/^\d+ /, '').slice(0, 3) : dayMonth(from).replace(/^(\d+ \p{L}{3}).*/u, '$1'))
  const most = b.columns.reduce((x, c) => ((c.part ?? c.ms) > (x.part ?? x.ms) ? c : x))
  return (
    <div className="pg-plot" role="img" aria-label={`Most ${b.unit === 'day' ? 'on' : `in the ${b.unit} of`} ${dayMonth(most.from)}, ${duration(most.part ?? most.ms)}`} style={{ height: PLOT + 24 }}>
      {[0, ...marks].map((ms) => (
        <span key={ms} className="pg-mark" style={{ bottom: 24 + (ms / top) * PLOT }}>
          {ms > 0 && duration(ms)}
        </span>
      ))}
      <div className="pg-columns">
        {b.columns.map((c, i) => (
          <span key={c.from} className="pg-column" title={`${label(c.from)}, ${duration(c.part ?? c.ms)}`}>
            <span className="pg-bar" data-quiet={c.part !== null || undefined} style={{ height: (c.ms / top) * PLOT }}>
              {c.part !== null && c.ms > 0 && <span style={{ height: `${(c.part / c.ms) * 100}%` }} />}
            </span>
            {i % every === 0 && <span className="pg-date">{label(c.from)}</span>}
          </span>
        ))}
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
