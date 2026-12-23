// The month's time by app and site, each in the colour of what it was mostly for: a tile each, every day's time and a list.
// Choosing one opens it in the same place.
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import type { MonthPlace, MonthView } from '../../../../shared/today.ts'
import { useQuery } from '../../lib/api.ts'
import { duration, longDay, shortDay } from '../../lib/format.ts'
import { IconButton } from '../../ui/controls.tsx'
import { Fade } from '../../ui/Fade.tsx'
import { AppIcon, OtherIcon, SiteIcon } from '../../ui/records.tsx'
import { axisMarks, splitTiles } from './appTiles.ts'
import './time-by-app.css'

// The last tile's id: what is too small for its own.
const REST = ''
// The highest mark or bar in the chart, whichever is taller, and the room under the bars for the dates.
const PLOT = 199
const FOOT = 40

const named = (a: MonthPlace) => `${a.name}, ${duration(a.ms)}`

function PlaceIcon({ place, size }: { place: MonthPlace; size?: number }) {
  if (place.app_id) return <AppIcon id={place.app_id} name={place.name} size={size} />
  return place.site ? <SiteIcon site={place.site} size={size} /> : <OtherIcon size={size} />
}

export function TimeByApp({ view, onDay }: { view: MonthView; onDay: (date: string) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [width, setWidth] = useState(0)
  const root = useRef<HTMLElement>(null)
  const tiles = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = tiles.current!
    const measure = () => setWidth(el.clientWidth)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const { own, rest } = splitTiles(view.apps, width)
  const all: MonthPlace[] = rest.length > 0 ? [...own, { id: REST, name: `${rest.length} more`, app_id: null, site: null, ms: rest.reduce((n, a) => n + a.ms, 0), color: 0 }] : own
  const find = (id: string | null) => all.find((a) => a.id === id) ?? rest.find((a) => a.id === id) ?? null
  const app = find(open)
  const lit = app ?? find(over)
  const tileOf = (id: string) => (rest.some((a) => a.id === id) ? REST : id)

  const { data, error } = useQuery(app && app.id !== REST ? { q: 'month_app', month: view.month, id: app.id } : null, { live: true })
  const places = data && data.month === view.month && data.id === app?.id ? data.places : null

  const choose = (id: string | null) => {
    // What was pressed may be about to go; its tile stays.
    const at = all.findIndex((a) => a.id === tileOf((id ?? open)!))
    if (root.current?.contains(document.activeElement)) (tiles.current!.children[at] as HTMLElement | undefined)?.focus({ preventScroll: true })
    setOver(null)
    setOpen(id)
  }
  useEffect(() => {
    if (!app) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target instanceof Element && e.target.closest('[aria-modal="true"]'))) return
      choose(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const pointing = (id: string) => ({
    onPointerEnter: () => setOver(id),
    onPointerLeave: () => setOver(null),
    onFocus: (e: FocusEvent) => e.target.matches(':focus-visible') && setOver(id),
    onBlur: () => setOver(null),
  })
  const rows = (apps: MonthPlace[]) =>
    apps.map((a) => (
      <button key={a.id} type="button" className="tba-row" data-project={a.color} data-lit={lit?.id === a.id || undefined} aria-label={named(a)} onClick={() => choose(a.id)} {...pointing(a.id)}>
        <PlaceIcon place={a} />
        <Row name={a.name} ms={a.ms} top={apps[0]!.ms} />
      </button>
    ))
  // Its pages or windows are read when it opens; until they come the list stays as it was.
  const list =
    app === null
      ? rows(view.apps.slice(0, 10))
      : app.id === REST
        ? rows(rest)
        : (places?.map((p) => (
            <div key={p.name} className="tba-row" data-project={app.color} title={p.name}>
              <Row name={p.name} ms={p.ms} top={places[0]!.ms} />
            </div>
          )) ?? (error ? <p className="tba-row">This couldn’t be loaded.</p> : null))

  return (
    <section className="time-by-app" ref={root} data-open={app ? true : undefined}>
      <div className="tba-head">
        <h2>Time by app</h2>
        <span>{duration(view.total_ms)}</span>
      </div>
      <div className="tba-tiles" ref={tiles}>
        {all.map((a) => (
          <button
            key={a.id}
            type="button"
            className="tba-tile"
            style={{ flexGrow: a.ms }}
            data-project={a.color}
            data-lit={(over !== null && tileOf(over) === a.id) || undefined}
            aria-label={named(a)}
            aria-pressed={app !== null && tileOf(app.id) === a.id}
            onClick={() => choose(open === a.id ? null : a.id)}
            {...pointing(a.id)}
          >
            {a.id === REST ? (
              <span className="tba-more">+{rest.length}</span>
            ) : (
              <>
                <PlaceIcon place={a} size={24} />
                <span className="tba-label">
                  <Fade>{a.name}</Fade>
                  <span>{duration(a.ms)}</span>
                </span>
              </>
            )}
          </button>
        ))}
      </div>
      <div className="tba-detail">
        <div>
          <Swap id={app ? app.id : null} className="tba-title">
            {app ? (
              <>
                {app.id !== REST && <PlaceIcon place={app} />}
                <Fade as="h3">{app.name}</Fade>
                <span className="grow">{duration(app.ms)}</span>
                <IconButton icon="x" label="Close" onClick={() => choose(null)} />
              </>
            ) : (
              <h3>Every day</h3>
            )}
          </Swap>
          <Days view={view} ids={new Set(lit?.id === REST ? rest.map((a) => a.id) : lit ? [lit.id] : [])} color={lit?.color ?? null} open={app !== null} onDay={onDay} />
        </div>
        <Swap id={app?.id ?? null} className="tba-list">
          {list}
        </Swap>
      </div>
    </section>
  )
}

function Row({ name, ms, top }: { name: string; ms: number; top: number }) {
  return (
    <>
      <Fade className="tba-name">{name}</Fade>
      <span className="grow">
        <span className="tba-length" style={{ width: `${(ms / top) * 100}%` }} />
      </span>
      <span className="tba-ms">{duration(ms)}</span>
    </>
  )
}

/** A bar for each day of the month in the colours of its work, or in one `color` up to the time spent in `ids`. */
function Days({ view, ids, color, open, onDay }: { view: MonthView; ids: ReadonlySet<string>; color: number | null; open: boolean; onDay: (date: string) => void }) {
  const [at, setAt] = useState<number | null>(null)
  const max = Math.max(...view.days.map((d) => d.total_ms))
  const marks = axisMarks(max)
  const height = (ms: number) => (ms / Math.max(max, marks.at(-1)!)) * PLOT
  const days = view.days.map((d) => ({ ...d, share: d.apps.reduce((n, a) => n + (ids.has(a.id) ? a.ms : 0), 0) }))
  const figure = (d: (typeof days)[number]) => duration(open ? d.share : d.total_ms)
  const on = at === null ? undefined : days[at]
  return (
    <div className="tba-days" role="group" aria-label="Every day" data-project={color ?? 0} data-share={color !== null || undefined}>
      {[0, ...marks].map((ms) => (
        <span key={ms} className="tba-mark" style={{ bottom: FOOT + height(ms) }}>
          {ms > 0 && duration(ms)}
        </span>
      ))}
      <div className="tba-bars">
        {days.map((d, i) => (
          <button key={d.date} type="button" className="tba-day" disabled={d.total_ms === 0} aria-label={d.total_ms > 0 ? `${longDay(d.date)}, ${figure(d)}` : longDay(d.date)} onClick={() => onDay(d.date)} onPointerEnter={() => setAt(i)} onPointerLeave={() => setAt(null)} onFocus={() => setAt(i)} onBlur={() => setAt(null)}>
            <span className="tba-bar" style={{ height: height(d.total_ms) }}>
              {d.work.map((w) => (
                <i key={w.color} data-project={w.color} style={{ flexGrow: w.ms }} />
              ))}
              <span className="tba-share" style={{ transform: `scaleY(${d.total_ms ? d.share / d.total_ms : 0})` }} />
            </span>
            {i % 7 === 0 && <span className="tba-date">{i + 1}</span>}
          </button>
        ))}
        {on && on.total_ms > 0 && (
          <span className="tba-tip" aria-hidden="true" style={{ bottom: FOOT + height(on.total_ms) + 6, left: `min(${((at! + 0.5) / days.length) * 100}%, 100% - 68px)` }}>
            {shortDay(on.date)} <strong>{figure(on)}</strong>
          </span>
        )}
      </div>
    </div>
  )
}

/** Crossfades in place when `id` changes. While there are no children yet, what was there stays. */
function Swap({ id, className, children }: { id: string | null; className: string; children: ReactNode }) {
  const [layers, setLayers] = useState([{ id, children }])
  const top = layers.at(-1)!
  if (children !== null && children !== top.children) setLayers([...(id === top.id ? layers.slice(0, -1) : [top]), { id, children }])
  return (
    <div className="tba-swap">
      {layers.map((l) => (
        <div key={l.id} className={className} data-swap={layers.length === 1 ? undefined : l === top ? 'in' : 'out'} inert={l !== top} onAnimationEnd={() => l !== top && setLayers([top])}>
          {l.children}
        </div>
      ))}
    </div>
  )
}
